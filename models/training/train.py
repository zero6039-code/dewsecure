import numpy as np
import pandas as pd
import os
import json
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import MaxAbsScaler
from sklearn.metrics import f1_score, classification_report
from sklearn.model_selection import train_test_split
from tqdm import tqdm
from scipy.sparse import csr_matrix
from features import extract_features, FEATURE_DIM

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(SCRIPT_DIR, "..", "data")
WEIGHTS_DIR = os.path.join(SCRIPT_DIR, "..", "weights")

# 正则强度与类别权重（Tracker 在数据集里已做过一次过采样，但会在下面的去重中消掉）
C = 1.0
CLASS_WEIGHTS = {0: 1.0, 1: 1.0, 2: 1.5}

def prepare_dataset():
    print("📦 正在加载数据集...")
    train_df = pd.read_csv(os.path.join(DATA_DIR, "train.csv"))
    test_df = pd.read_csv(os.path.join(DATA_DIR, "test.csv"))

    dynamic_seed = 42 
    
    hard_rules_path = os.path.join(SCRIPT_DIR, 'hard_rules.json')
    force_train = pd.DataFrame()
    if os.path.exists(hard_rules_path):
        with open(hard_rules_path, 'r', encoding='utf-8') as f:
            rules = json.load(f)
            hard_domains = set(rules.get("hard_safe", []) + rules.get("hard_block", []))
            force_train = train_df[train_df["domain"].isin(hard_domains)]
    
    all_df = pd.concat([train_df, test_df]).drop_duplicates(subset=["domain"]).reset_index(drop=True)
    train_df, test_df = train_test_split(
        all_df, test_size=0.2, random_state=dynamic_seed, stratify=all_df["label"]
    )
    
    train_df = pd.concat([train_df, force_train]).drop_duplicates(subset=["domain"]).reset_index(drop=True)
    
    train_df = train_df.dropna(subset=["domain", "label"]).copy()
    train_df["label"] = pd.to_numeric(train_df["label"], errors='coerce').fillna(0).astype(int)
    
    test_df = test_df.dropna(subset=["domain", "label"]).copy()
    test_df["label"] = pd.to_numeric(test_df["label"], errors='coerce').fillna(0).astype(int)
    
    print(f"📊 最终分层训练集: {len(train_df)}, 测试集: {len(test_df)}")
    return train_df, test_df

def to_matrix(domains):
    """输入是裸域名：扩展端 (background/ai.js) 就是对裸域名做推理的，不能加 https:// 前缀。
    逐行存稀疏，避免 8 万 × 16418 的稠密矩阵。"""
    data, indices, indptr = [], [], [0]
    for d in tqdm(domains, desc="提取特征"):
        for i, v in enumerate(extract_features(str(d))):
            if v:
                indices.append(i)
                data.append(v)
        indptr.append(len(indices))
    return csr_matrix((data, indices, indptr), shape=(len(indptr) - 1, FEATURE_DIM), dtype=np.float32)


def train_model():
    train_df, test_df = prepare_dataset()

    classes = np.array([0, 1, 2])
    X_train = to_matrix(train_df["domain"])
    y_train = train_df["label"].values

    # 特征量纲差别很大（长度、熵、n-gram 计数），先按最大值缩放，优化器才能收敛
    scaler = MaxAbsScaler()
    X_scaled = scaler.fit_transform(X_train)

    # 多分类逻辑回归：目标函数是凸的，同样的数据得到同样的模型；
    # 输出是 softmax，和扩展里的推理方式一致
    print("🚀 正在训练多分类逻辑回归...")
    model = LogisticRegression(C=C, max_iter=2000, class_weight=CLASS_WEIGHTS)
    model.fit(X_scaled, y_train)
    print(f"  迭代次数: {int(model.n_iter_[0])}")

    # 把缩放系数并进权重：扩展端仍然直接用原始特征做点积
    coef = model.coef_ / scaler.scale_
    intercept = model.intercept_

    print("📈 正在评估模型...")
    # 用扩展端的方式打分（原始特征 · 合并后的权重）
    X_test = to_matrix(test_df["domain"])
    y_pred = classes[np.argmax(np.asarray(X_test @ coef.T) + intercept, axis=1)]

    y_test = test_df["label"].values
    target_names = ['Normal', 'Ad', 'Tracker']
    print(classification_report(y_test, y_pred, target_names=target_names, labels=classes, zero_division=0))

    macro_f1 = f1_score(y_test, y_pred, average='macro')
    
    os.makedirs(WEIGHTS_DIR, exist_ok=True)
    np.savez(os.path.join(WEIGHTS_DIR, "classifier_weights.npz"), coef=coef, intercept=intercept)
    
    label_dist = train_df["label"].value_counts().sort_index().to_dict()
    with open(os.path.join(WEIGHTS_DIR, "model_meta.json"), "w") as f:
        json.dump({
            "macroF1": float(macro_f1), 
            "trainedAt": pd.Timestamp.now().isoformat(),
            "nClasses": len(model.classes_),
            "nFeatures": 16418,
            "trainSize": len(train_df),
            "testSize": len(test_df),
            "labelDist": {str(k): int(v) for k, v in label_dist.items()},
            "featureSpecVersion": "v1.2.8-domain-aligned",
        }, f, indent=2)
        
    print(f"✅ 训练完成！Macro F1: {macro_f1:.4f}")

if __name__ == "__main__":
    train_model()
