"""PhishScout 自动训练。

与旧版的区别：
  1. 正样本使用 Phishing.Database 的新地址；样本不足直接失败，不再用几条内置样本训练。
  2. 负样本包含带路径的正常深层链接，而不只是域名首页。
  3. 特征由扩展的 JS 提取器生成，与浏览器端完全一致。
  4. 按域名分组切分训练/测试集，指标不再因同域名泄漏而虚高。
"""
import io
import json
import os
import random
import re
import subprocess
import tempfile
import zipfile
from datetime import datetime, timezone
from urllib.parse import urlparse

import lightgbm as lgb
import numpy as np
import requests
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupShuffleSplit

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_PATH = os.path.join(HERE, "..", "..", "extensions", "chrome", "src", "phishscout_local.json")
MIN_PER_CLASS = 10_000

PHISH_PRIMARY = "https://phish.co.za/latest/phishing-links-ACTIVE.txt"
PHISH_PARTS = "https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-links-ACTIVE/"
# 人工维护的链接清单：大量正常的深层链接。正式使用时建议再加入自己收集的登录页、论坛帖、SaaS 租户页
BENIGN_LISTS = [
    "sindresorhus/awesome-nodejs/main/readme.md",
    "vinta/awesome-python/master/README.md",
    "avelino/awesome-go/main/README.md",
    "public-apis/public-apis/master/README.md",
    "EbookFoundation/free-programming-books/main/books/free-programming-books-langs.md",
    "enaqx/awesome-react/master/README.md",
    "awesome-selfhosted/awesome-selfhosted/master/README.md",
]


def get(url):
    r = requests.get(url, timeout=120, headers={"User-Agent": "DewSecure-trainer"})
    r.raise_for_status()
    return r


def valid_urls(lines):
    return [u.strip() for u in lines if re.match(r"^https?://[^\s/]+", u.strip())]


def phishing_urls():
    try:
        urls = valid_urls(get(PHISH_PRIMARY).text.splitlines())
        if len(urls) >= MIN_PER_CLASS:
            return urls
    except requests.RequestException as e:
        print(f"⚠️ 主下载源失败: {e}，改用 GitHub 分片")
    names = get(PHISH_PARTS + "phishing-links-ACTIVE.manifest.txt").text.split()
    names = [n for n in names if re.fullmatch(r"phishing-links-ACTIVE\d+\.txt", n)]
    return valid_urls("\n".join(get(PHISH_PARTS + n).text for n in names).splitlines())


def benign_deep_urls():
    urls = set()
    for path in BENIGN_LISTS:
        try:
            text = get("https://raw.githubusercontent.com/" + path).text
        except requests.RequestException as e:
            print(f"⚠️ 跳过 {path}: {e}")
            continue
        urls.update(re.findall(r"https?://[^\s\])>\"'`]+", text))
    return valid_urls(sorted(urls))


def benign_home_urls(n=8000):
    blob = get("https://tranco-list.eu/top-1m.csv.zip").content
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        lines = z.read(z.namelist()[0]).decode().splitlines()[:n]
    rng = random.Random(42)
    return [rng.choice(["https://{}/", "https://www.{}/", "http://{}/"]).format(ln.split(",")[1]) for ln in lines]


def group_of(url):
    host = urlparse(url).hostname or ""
    return ".".join(host.split(".")[-2:])


def features(urls):
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = os.path.join(tmp, "u.json"), os.path.join(tmp, "f.f32")
        with open(src, "w") as f:
            json.dump(urls, f)
        subprocess.run(["node", os.path.join(HERE, "extract_features.mjs"), src, dst], check=True)
        return np.fromfile(dst, dtype=np.float32).reshape(len(urls), 579)


def export(model, platt_a, platt_b, path):
    feat, thr, left, right, def_left, val, roots = [], [], [], [], [], [], []

    def walk(n):
        i = len(feat)
        feat.append(-1); thr.append(0.0); left.append(-1); right.append(-1); def_left.append(1); val.append(0.0)
        if "leaf_value" in n:
            val[i] = float(n["leaf_value"])
            return i
        feat[i] = int(n["split_feature"]); thr[i] = float(n["threshold"])
        def_left[i] = 1 if n.get("default_left", True) else 0
        left[i] = walk(n["left_child"]); right[i] = walk(n["right_child"])
        return i

    for tree in model.dump_model()["tree_info"]:
        roots.append(len(feat))
        walk(tree["tree_structure"])
    now = datetime.now(timezone.utc)
    with open(path, "w") as f:
        json.dump({"nFeatures": 579, "roots": roots, "feat": feat, "thr": thr, "left": left, "right": right,
                   "defLeft": def_left, "val": val, "platt": {"a": platt_a, "b": platt_b},
                   # 单调递增版本号，供签名和防回滚使用
                   "trainedAt": now.strftime("104.%Y%m%d.%H%M")}, f)


def train(pos, neg, out_path, rounds=600):
    rng = random.Random(42)
    n = min(len(pos), len(neg))
    pos, neg = rng.sample(pos, n), rng.sample(neg, n)
    urls, y = pos + neg, np.array([1] * n + [0] * n)
    X = features(urls)
    groups = [group_of(u) for u in urls]
    tr, rest = next(GroupShuffleSplit(1, test_size=0.3, random_state=42).split(X, y, groups))
    cal_i, te_i = next(GroupShuffleSplit(1, test_size=0.5, random_state=7).split(rest, groups=[groups[i] for i in rest]))
    cal, te = rest[cal_i], rest[te_i]
    model = lgb.train({"objective": "binary", "num_leaves": 63, "min_data_in_leaf": 40, "learning_rate": 0.05,
                       "feature_fraction": 0.8, "lambda_l2": 1.0, "verbose": -1, "seed": 42},
                      lgb.Dataset(X[tr], label=y[tr]), num_boost_round=rounds)
    # Platt 校准用独立的一份数据
    lr = LogisticRegression(C=1e6).fit(model.predict(X[cal], raw_score=True).reshape(-1, 1), y[cal])
    a, b = float(lr.coef_[0][0]), float(lr.intercept_[0])
    p = lr.predict_proba(model.predict(X[te], raw_score=True).reshape(-1, 1))[:, 1]
    print(f"📊 样本 {n}+{n}，域名隔离测试集 AUC {roc_auc_score(y[te], p):.4f}")
    for t in (0.85, 0.97, 0.99):
        print(f"   阈值 {t}: 召回 {np.mean(p[y[te] == 1] >= t):.1%}  误报 {np.mean(p[y[te] == 0] >= t):.2%}")
    export(model, a, b, out_path)


def main():
    pos = sorted(set(phishing_urls()))
    deep = benign_deep_urls()
    neg = sorted(set(deep + benign_home_urls()))
    print(f"📊 钓鱼 {len(pos)} 条，正常 {len(neg)} 条（其中清单链接 {len(deep)} 条）")
    if len(pos) < MIN_PER_CLASS or len(neg) < MIN_PER_CLASS or len(deep) < 5000:
        raise SystemExit("❌ 样本不足，拒绝训练")
    train(pos, neg, OUT_PATH)


if __name__ == "__main__":
    main()
