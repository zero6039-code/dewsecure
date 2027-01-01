// ==========================================
// 金融站点判断，以及 CMP / 过程性规则的 OTA 入库
// ==========================================

const FINANCIAL_KEYWORDS = ['bank', 'paypal', 'chase', 'visa', 'mastercard', 'stripe', 'alipay', 'wechatpay', 'binance', 'coinbase', 'schwab', 'fidelity', 'wellsfargo', 'citi'];
export function isFinancialSite(hostname) {
    if (!hostname) return false;
    const h = hostname.toLowerCase();
    return FINANCIAL_KEYWORDS.some(k => h.includes(k));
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
