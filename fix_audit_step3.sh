#!/usr/bin/env bash
set -euo pipefail
cd "${PROJ:-$(pwd)}"

# 1) data_prep.py：删除对不存在的 reports 表的 patch 段（仅删该函数体，不改其他）
python3 - <<'PY'
import pathlib, re
p = pathlib.Path('models/training/data_prep.py')
s = p.read_text()

# 删掉 f"{supabase_url}/rest/v1/reports?status=eq.pending 所在的 requests.patch 调用块
# 匹配从 `res = requests.patch(` 到 `print(f"❌ 标记状态失败: {e}")` 这一整个 try/except
pat = re.compile(
    r"\n?[ \t]*try:\s*\n"
    r"(?:(?![ \t]*except\b)[\s\S])*?"
    r"requests\.patch\(\s*\n?\s*f\"\{supabase_url\}/rest/v1/reports\?status=eq\.pending[\s\S]*?"
    r"print\(f\"❌ 标记状态失败: \{e\}\"\)\s*\n",
    re.M
)
s2, n = pat.subn("\n", s)
print(f"[data_prep] removed reports patch block(s): {n}")
p.write_text(s2)
PY

# 2) 模型 CDN 常量参数化（不改逻辑，仅抽常量 + TODO，等填真值）
python3 - <<'PY'
import pathlib, re

# modelManager.js
p = pathlib.Path('extensions/chrome/src/modelManager.js'); s = p.read_text()
if 'MODEL_CDN_BASE' not in s:
    s = s.replace(
        "const WORKER_API_URL = 'https://api.dewsecure.com/api'",
        "// TODO(audit): 待确认 R2 公网静态 CDN 域名后替换下面常量；审计要求改静态直链\n"
        "const MODEL_CDN_BASE = 'https://api.dewsecure.com/api' // placeholder"
    )
    s = s.replace("`${WORKER_API_URL}/download-model?format=json`",
                  "`${MODEL_CDN_BASE}/download-model?format=json`")
p.write_text(s)

# phishModelManager.js
p = pathlib.Path('extensions/chrome/src/background/phishModelManager.js'); s = p.read_text()
if 'PHISH_MODEL_CDN_URL' not in s:
    s = s.replace(
        "const WORKER_URL = 'https://api.dewsecure.com/api/download-model?type=phish'",
        "// TODO(audit): 待确认 R2 公网静态 CDN 域名后替换\n"
        "const PHISH_MODEL_CDN_URL = 'https://api.dewsecure.com/api/download-model?type=phish' // placeholder"
    )
    s = s.replace("const doFetch = () => fetch(WORKER_URL,",
                  "const doFetch = () => fetch(PHISH_MODEL_CDN_URL,")
p.write_text(s)
PY

echo "STEP3 OK"
