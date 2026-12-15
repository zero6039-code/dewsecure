#!/usr/bin/env bash
set -euo pipefail
cd "${PROJ:-$(pwd)}"

# 1) messaging.js 清 BYOK 残留 + 未使用常量
python3 - <<'PY'
import pathlib, re
p = pathlib.Path('extensions/chrome/src/background/messaging.js')
s = p.read_text()
s = re.sub(r"^\s*import\s*\{\s*handleByokMessage\s*\}\s*from\s*'\./byok/background\.js';\s*\n", "", s, flags=re.M)
# 删 BYOK case block（含前导缩进 + 尾随 return true）
s = re.sub(
    r"\n[ \t]*// --- BYOK 处理 ---\s*\n[ \t]*case 'BYOK_SAVE':[\s\S]*?return true;\s*\n",
    "\n", s)
# 删策略表里遗留的 'BYOK_SAVE' 行
s = re.sub(r"^\s*'BYOK_SAVE'[^\n]*\n", "", s, flags=re.M)
# 删未使用的 ALLOWED_EXTERNAL_ORIGINS 及其注释
s = re.sub(
    r"//\s*🔒[^\n]*\nconst ALLOWED_EXTERNAL_ORIGINS[\s\S]*?\);\s*\n+",
    "", s)
# 注释头去掉「onMessageExternal（外部）」
s = s.replace("onMessage（内部）+ onMessageExternal（外部）", "onMessage（内部）")
p.write_text(s)
PY

# 2) 删 settings.js / whitelist.js 未使用的 SB 常量
python3 - <<'PY'
import pathlib
for f in ('extensions/chrome/src/background/handlers/settings.js',
          'extensions/chrome/src/background/handlers/whitelist.js'):
    p = pathlib.Path(f)
    s = p.read_text()
    s = s.replace("const SB_URL = 'https://uvbaioqqjqseapcancvi.supabase.co';\n", "")
    s = s.replace("const SB_KEY = 'sb_publishable_xiiA-yt_jRKkzRdkYkoWJA_CVZjNjq8';\n", "")
    s = s.replace("\n\nconst SB_URL", "\nconst SB_URL")
    p.write_text(s)
PY

# 3) phishModelManager.js 死代码
python3 - <<'PY'
import pathlib, re
p = pathlib.Path('extensions/chrome/src/background/phishModelManager.js')
s = p.read_text()
s = re.sub(
    r"try\s*\{\s*const module = null;\s*return module\.default \|\| module;\s*\}\s*catch\s*\(e\)\s*\{[^\}]*\}",
    "return null;", s, count=1)
p.write_text(s)
PY

# 4) README 修正
python3 - <<'PY'
import pathlib, re

en = pathlib.Path('README.md'); s = en.read_text()
s = s.replace("INT8 model < 50KB, parameter count < 1M, inference latency < 5ms.",
              "On-device classifiers (logistic regression + LightGBM), inference latency < 5ms.")
s = s.replace("- 💰 **Affordable**: Premium tier at $11.99/year (less than $1/month).\n", "")
s = re.sub(r"\*\(Free = Clean browsing[^\n]*\n", "", s)
s = s.replace("**Commercial-Grade Security**: Supabase Auth integration, live Pro entitlements sync, Ed25519 signature verification, and instant OTA model hot-swapping.",
              "**Commercial-Grade Security**: Ed25519 signature verification and instant OTA model hot-swapping over static CDN.")
s = s.replace("INT8 quantization, Ed25519 signing, Golden Set validation, and deployment to Cloudflare R2 for client-side OTA updates.",
              "Ed25519 signing, Golden Set validation, and deployment to Cloudflare R2 (public static CDN) for client-side OTA updates.")
en.write_text(s)

zh = pathlib.Path('README_zh.md'); s = zh.read_text()
s = s.replace("基于设备端 AI 分类器 + 云端联邦学习的", "基于设备端 AI 分类器的")
s = s.replace("- **隐私绝对安全**：联邦学习架构确保原始浏览数据绝不上传。",
              "- **隐私绝对安全**：所有数据不出设备，原始浏览数据绝不上传。")
s = s.replace("- 🔒 **联邦学习架构**：在保护隐私的前提下，让模型越用越聪明。",
              "- 🔒 **设备端推理**：所有分类在本地完成，模型通过签名校验的静态 CDN 热更新。")
s = s.replace("- 🚀 **极致轻量**：INT8 模型 < 50KB，推理延迟 < 5ms，对设备零负担。",
              "- 🚀 **极致轻量**：设备端逻辑回归 + LightGBM，推理延迟 < 5ms。")
s = s.replace("- 💰 **超高性价比**：高级版仅需 $11.99/年（月均不到 $1）。\n", "")
s = s.replace("**商业级权限闭环**：Supabase Auth 接入，实时拉取 Pro 权限，Ed25519 签名验签，登出瞬间物理销毁本地 AI 模型，彻底防白嫖。",
              "**商业级安全**：Ed25519 签名验签，通过静态 CDN 热更新模型。")
s = s.replace("├── server/       # 联邦学习聚合服务（FedAvg）\n", "")
s = s.replace("- **每日模型训练**：自动化训练流水线，INT8 量化，Ed25519 签名",
              "- **每日模型训练**：自动化训练流水线，Ed25519 签名")
zh.write_text(s)
PY

echo "STEP2 OK"
