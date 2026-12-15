#!/usr/bin/env bash
set -euo pipefail
cd "${PROJ:-$(pwd)}"
[ -d .git ] || echo "warning: not a git repo, git 步骤会失败"

# 1) server/ 归档
mkdir -p archive
[ -d server ] && { git mv server archive/server 2>/dev/null || mv server archive/server; }

# 2) 删 handoff
rm -rf supabase/functions/handoff

# 3) PRO 文案
sed -i 's/DewSecure PRO - Threat Blocked/DewSecure - Threat Blocked/g' \
  extensions/chrome/warning.js 2>/dev/null || true
find extensions -path '*/popup/locales/*.json' -print0 2>/dev/null \
  | xargs -0 -r sed -i \
      -e 's/DewSecure Real-time Threat Intel PRO/DewSecure Real-time Threat Intel/g' \
      -e 's/DewSecure PRO/DewSecure/g'
find extensions -name 'popup.css' -exec \
  sed -i 's|/\* PRO 徽章 \*/|/* 状态徽章 */|' {} + 2>/dev/null || true

# 4) 删 BYOK 目录与测试
rm -rf extensions/firefox/src/background/byok \
       extensions/opera/src/background/byok \
       extensions/chrome/tests/byok

# 5) 删 BYOK_SET_CONSENT 策略行（case 分支见 step2）
for f in extensions/chrome/src/background/messaging.js \
         extensions/firefox/src/background/messaging.js \
         extensions/opera/src/background/messaging.js; do
  [ -f "$f" ] && sed -i "/'BYOK_SET_CONSENT'/d" "$f"
done

# 6) 根目录垃圾
rm -f reports.json verify_result.json local_repro.mjs test_features.mjs test_model.mjs

# 7) _metadata 进 .gitignore
grep -q 'extensions/chrome/_metadata' .gitignore 2>/dev/null \
  || echo 'extensions/chrome/_metadata/' >> .gitignore
git rm -r --cached extensions/chrome/_metadata 2>/dev/null || true

# 8) package.json
python3 - <<'PY'
import json, pathlib
p = pathlib.Path('package.json')
m = json.loads(p.read_text())
m['license'] = 'GPL-3.0'
m.pop('main', None)
sc = m.get('scripts')
if isinstance(sc, dict) and sc.get('test','').startswith('echo'):
    sc.pop('test'); 
    if not sc: m.pop('scripts')
p.write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n")
PY

# 9) background.js 死代码
python3 - <<'PY'
import pathlib
p = pathlib.Path('extensions/chrome/src/background.js')
s = p.read_text()
def strip_field(src, marker):
    i = src.find(marker)
    if i < 0: return src
    j = src.find('{', i)
    if j < 0: return src
    depth, k = 0, j
    while k < len(src):
        if src[k] == '{': depth += 1
        elif src[k] == '}':
            depth -= 1
            if depth == 0: break
        k += 1
    if k >= len(src): return src
    end = k + 1
    if end < len(src) and src[end] == ';': end += 1
    start = i
    while start > 0 and src[start-1] in ' \t': start -= 1
    if start > 0 and src[start-1] == '\n': start -= 1
    return src[:start] + src[end:]
s = strip_field(s, 'self.testModelUpdate')
s = strip_field(s, 'self.testPhishModelUpdate')
p.write_text(s)
PY

# 10) BUILD.md 去混淆声明
python3 - <<'PY'
import pathlib, re
p = pathlib.Path('BUILD.md')
s = p.read_text()
s = s.replace(', and apply code obfuscation', '')
s = re.sub(
  r'We use javascript-obfuscator during the build process\.[^\n]*\n(?:[^\n]*\n)*?[^\n]*formats\.\n?',
  '', s)
p.write_text(s)
PY

# 11) manifest.json 删 externally_connectable
python3 - <<'PY'
import json, pathlib
p = pathlib.Path('extensions/chrome/manifest.json')
m = json.loads(p.read_text())
if m.pop('externally_connectable', None) is not None:
    p.write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n")
PY

echo "STEP1 OK"
