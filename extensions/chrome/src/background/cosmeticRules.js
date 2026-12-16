// ==========================================
// 🛡️ AD-6: 元素隐藏（Cosmetic）动态规则模块
// 按站点注入 CSS，规避金融站点误伤，防范 CSS 注入
// ==========================================

const FINANCIAL_KEYWORDS = ['bank', 'paypal', 'chase', 'visa', 'mastercard', 'stripe', 'alipay', 'wechatpay', 'binance', 'coinbase', 'schwab', 'fidelity', 'wellsfargo', 'citi'];
const BLOCKED_CSS_PATTERNS = [
    /@import/i,
    /url\s*\(/i,
    /expression\s*\(/i,
    /javascript:/i,
    /<script/i,
    /behavior\s*:/i
];

export function isFinancialSite(hostname) {
    if (!hostname) return false;
    const h = hostname.toLowerCase();
    return FINANCIAL_KEYWORDS.some(k => h.includes(k));
}

export function sanitizeCSS(css) {
    if (typeof css !== 'string') return null;
    for (const pattern of BLOCKED_CSS_PATTERNS) {
        if (pattern.test(css)) {
            console.warn('⚠️ [Cosmetic] 拦截危险的 CSS 规则:', pattern);
            return null;
        }
    }
    return css;
}

export async function syncCosmeticRules(bundle, brokenSites = []) {
    if (!bundle || !Array.isArray(bundle.cosmetics)) return;

    const scripts = [];
    for (let i = 0; i < bundle.cosmetics.length; i++) {
        const rule = bundle.cosmetics[i];
        if (!Array.isArray(rule.match) || typeof rule.css !== 'string') continue;
        
        // AD-8 过滤误伤站点
        if (rule.match.some(m => brokenSites.some(b => m.includes(b)))) continue;

        // 过滤金融站点
        const isSafeMatch = rule.match.every(m => !isFinancialSite(m));
        if (!isSafeMatch) {
            console.log('ℹ️ [Cosmetic] 跳过金融站点规则:', rule.match);
            continue;
        }

        const safeCss = sanitizeCSS(rule.css);
        if (!safeCss) continue;

        scripts.push({
            id: `dew-cs-${i}`,
            matches: rule.match,
            css: [safeCss],
            runAt: 'document_start',
            persistAcrossSessions: true
        });
    }

    try {
        const old = await chrome.scripting.getRegisteredContentScripts();
        const oldIds = old.filter(o => o.id.startsWith('dew-cs-')).map(o => o.id);
        if (oldIds.length) await chrome.scripting.unregisterContentScripts({ ids: oldIds });
        if (scripts.length) await chrome.scripting.registerContentScripts(scripts);
        console.log(`🛡️ [AD-6] 已注册 ${scripts.length} 条 Cosmetic 规则`);
    } catch (e) {
        console.warn('⚠️ [AD-6] Cosmetic 规则注册失败:', e);
    }
}


// ===== 6.3-D/F: CMP 自动拒绝 + 过程性过滤规则的 OTA 校验与入库 =====
const SEL_OK = (s) => typeof s === 'string' && s.length > 0 && s.length <= 200 && !/[{};@]/.test(s);
const validCmp = (r) => r && typeof r.name === 'string' && SEL_OK(r.detect)
    && Array.isArray(r.steps) && r.steps.length <= 3
    && r.steps.every(q => Array.isArray(q) && q.length >= 1 && q.length <= 4 && q.every(SEL_OK));
const validProc = (r) => r && Array.isArray(r.hosts) && r.hosts.length >= 1 && r.hosts.length <= 10
    && SEL_OK(r.selector) && typeof r.text === 'string' && /^[^()]{1,80}$/.test(r.text)
    && (r.hide === 'self' || SEL_OK(r.hide));

export async function syncCmpAndProcedural(bundle) {
    const cmp  = Array.isArray(bundle?.cmp)        ? bundle.cmp.slice(0, 200).filter(validCmp)   : [];
    const proc = Array.isArray(bundle?.procedural) ? bundle.procedural.slice(0, 500).filter(validProc) : [];
    await chrome.storage.local.set({ cmp_rules: cmp, procedural_rules: proc });
    console.log(`[6.3-D/F] OTA 入库: cmp=${cmp.length}, procedural=${proc.length}`);
}
