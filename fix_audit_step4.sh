#!/usr/bin/env bash
set -euo pipefail
cd "${PROJ:-$(pwd)}"

# 1) chrome 侧 BYOK 彻底清除
rm -rf extensions/chrome/src/background/byok \
       extensions/chrome/src/content/byok \
       extensions/chrome/src/content/elementContext.js.bak

# 2) background.js 去掉 initByok import + 调用
python3 - <<'PY'
import pathlib, re
p = pathlib.Path('extensions/chrome/src/background.js')
s = p.read_text()
s = re.sub(r"^\s*import\s*\{\s*initByok\s*\}\s*from\s*'\./background/byok/background\.js';\s*\n", "", s, flags=re.M)
s = re.sub(r"^\s*initByok\(\);[^\n]*\n", "", s, flags=re.M)
p.write_text(s)
PY

# 3) messaging.js 再清 BYOK_SAVE 残余（防 step2 正则没盖全）
python3 - <<'PY'
import pathlib, re
p = pathlib.Path('extensions/chrome/src/background/messaging.js')
s = p.read_text()
s = re.sub(r"^\s*'BYOK_SAVE'[^\n]*\n", "", s, flags=re.M)
s = re.sub(r"^\s*case 'BYOK_SAVE':[\s\S]*?return true;\s*\n", "", s, flags=re.M)
s = re.sub(r"^\s*//.*BYOK[^\n]*\n", "", s, flags=re.M)
p.write_text(s)
PY

# 4) telemetry.js 改走 submit-report（严格按 validate.ts 契约）
python3 - <<'PY'
import pathlib
p = pathlib.Path('extensions/chrome/src/background/handlers/telemetry.js')
s = p.read_text()

# 去掉旧的 SB_URL / SB_KEY 硬编码
s = s.replace("const SB_URL = 'https://uvbaioqqjqseapcancvi.supabase.co';\n", "")
s = s.replace("const SB_KEY = 'sb_publishable_xiiA-yt_jRKkzRdkYkoWJA_CVZjNjq8';\n", "")
s = s.replace(
    "import { isValidWhitelistDomain, getETLD1 } from './validators.js';",
    "import { isValidWhitelistDomain, getETLD1 } from './validators.js';\n"
    "import { getInstallationId } from '../../anonymousDevice.js';"
)

old = """        const domainOnly = getETLD1(host);
        const userId = null;
        const authHeader = `Bearer ${SB_KEY}`;
        const res = await fetch(`${SB_URL}/rest/v1/reports`, {
            method: 'POST',
            headers: { 'apikey': SB_KEY, 'Authorization': authHeader, 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
            body: JSON.stringify({ user_id: userId, report_type: message.feedbackType === 'missed' ? 'false_negative' : 'false_positive', url: `https://${domainOnly}`, domain: domainOnly, description: domainOnly, category: 'ai_feedback' })
        });
        return { ok: res.ok };"""

new = """        const domainOnly = getETLD1(host);
        const anonymousId = await getInstallationId();
        // 严格按 supabase/functions/submit-report/validate.ts 契约构造
        const type = message.feedbackType === 'missed' ? 'missed' : 'false_block';
        const report_shape = type === 'missed'
            ? { rules: [{ type: 'block_domain', domain: domainOnly }] }
            : { symptoms: ['blocked_page'], matched: [] };

        const res = await fetch(
            `https://uvbaioqqjqseapcancvi.supabase.co/functions/v1/submit-report`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    v: 2,
                    userConfirmed: true,
                    anonymous_id: anonymousId,
                    domain: domainOnly,
                    type,
                    report_shape,
                }),
            }
        );
        return { ok: res.ok };"""

if old in s:
    s = s.replace(old, new)
p.write_text(s)
PY

# 5) data_prep.py fetch_supabase_feedbacks 对齐 feedback_reports
python3 - <<'PY'
import pathlib, re
p = pathlib.Path('models/training/data_prep.py')
s = p.read_text()

old = '''        # 请求我们之前在 SQL 里建的视图
        res = requests.get(f"{supabase_url}/rest/v1/valid_ai_feedbacks", headers=headers, timeout=30)
        res.raise_for_status()
        data = res.json()

        missed_domains = []    # 漏拦 (需要加入黑名单)
        false_domains = []     # 误拦 (需要加入白名单)

        for row in data:
            domain = row.get("domain", "").strip().lower()
            report_type = row.get("report_type")
            if not domain: continue

            if report_type == "false_negative":
                missed_domains.append(domain)
            elif report_type == "false_positive":
                false_domains.append(domain)'''

new = '''        # 审计对齐：feedback_reports 表（0001_init.sql）
        # 只取新上报、status=new，避免重复训练已处理数据
        res = requests.get(
            f"{supabase_url}/rest/v1/feedback_reports"
            f"?select=domain,type&status=eq.new",
            headers=headers,
            timeout=30,
        )
        res.raise_for_status()
        data = res.json()

        missed_domains = []    # missed -> 需要加入黑名单
        false_domains = []     # false_block -> 需要加入白名单

        for row in data:
            domain = (row.get("domain") or "").strip().lower()
            rtype = row.get("type")
            if not domain:
                continue
            if rtype == "missed":
                missed_domains.append(domain)
            elif rtype == "false_block":
                false_domains.append(domain)'''

if old in s:
    s = s.replace(old, new)
p.write_text(s)
PY

# 6) 迁移加 drop handoff_codes（新增文件，不改 0001）
cat > supabase/migrations/0002_drop_handoff_codes.sql <<'SQL'
-- 审计：handoff 函数已删，表随之清理
drop table if exists public.handoff_codes cascade;
SQL

echo "STEP4 OK"
