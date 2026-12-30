"""威胁情报发布前的受保护域名过滤。"""
import os
import sys

MAX_PROTECTED_HITS = 15  # 命中过多说明上游数据异常，直接拒绝发布


def load_protected():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "protected_domains.txt")
    with open(path, encoding="utf-8") as f:
        roots = {ln.strip().lower() for ln in f if ln.strip() and not ln.startswith("#")}
    return roots | {"www." + d for d in roots}


def drop_protected(domains):
    protected = load_protected()
    hits = sorted(d for d in domains if d.lower().rstrip(".") in protected)
    if hits:
        print(f"⚠️ 上游数据包含受保护域名 {len(hits)} 个: {hits[:20]}")
    if len(hits) > MAX_PROTECTED_HITS:
        sys.exit("❌ 受保护域名命中过多，疑似上游投毒，拒绝构建")
    blocked = set(hits)
    return [d for d in domains if d not in blocked]
