import { parse } from 'tldts';
import { BRAND_DOMAINS } from './brands.js';
import { UGC_HOSTING, isUgcHost } from './aiConfig.js';



const RISKY_SUFFIX = new Set(['xyz', 'top', 'cc', 'tk', 'ml', 'ga', 'cf', 'gq', 'work', 'link', 'click', 'online', 'site']);
// 只有品牌词不足以拦截；必须同时出现“索要凭据”类词汇或高风险后缀
const CREDENTIAL_WORDS = ['login', 'signin', 'logon', 'verify', 'verification', 'secure', 'security', 'account',
    'billing', 'recovery', 'unlock', 'confirm', 'update', 'support', 'wallet', 'password', 'suspended', 'payment', 'airdrop'];
const BRAND_ALIASES = { maybank2u: 'maybank', cimbclicks: 'cimb' };
// 企业 SaaS 多租户：子域名里带客户/品牌名是正常现象，交给页面内容阶段判断
const TENANT_SAAS = ['okta.com', 'myworkdayjobs.com', 'myworkday.com'];

const SAFE_HOSTS = [
    'dewsecure.com', 'dev.dewsecure.com', 'mozilla.org', 'firefox.com', 'youtube.com', 'facebook.com',
    'twitter.com', 'x.com', 'instagram.com', 'linkedin.com', 'wikipedia.org',
    'cloudflare.com', 'reddit.com'
    // 移除 google.com, microsoft.com, apple.com, amazon.com，交由 BRAND_DOMAINS 官方域白名单处理
];

const UGC_HOSTS = [
    'stackexchange.com', 'fandom.com', 'slashdot.org', 'medium.com',
    'wordpress.com', 'blogspot.com', 'google.com', 'github.com',
    'github.io', 'dropbox.com', 'dropboxusercontent.com'
];

// 修复 IDN：只针对“混合文字”（西里尔/希腊 混用 拉丁字母）才报警
function checkIdnHomograph(host) {
    if (!host.includes('xn--')) return false;
    try {
        // 尝试将 punycode 转为 Unicode
        const unicodeHost = new URL(`http://${host}`).hostname;
        // 如果解码后包含西里尔、希腊字母，且包含拉丁字母，视为高危
        const hasCyrillic = /[\u0400-\u04FF]/.test(unicodeHost);
        const hasGreek = /[\u0370-\u03FF]/.test(unicodeHost);
        const hasLatin = /[a-z]/i.test(unicodeHost);
        if ((hasCyrillic || hasGreek) && hasLatin) return true;
    } catch (e) {}
    return false; // 纯中文、纯俄文等单一文字（如 xn--fiq228c.com）正常放行
}

const onDomain = (host, d) => host === d || host.endsWith('.' + d);
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
// 路由器、NAS、内网后台的登录页不是钓鱼
const PRIVATE_IPV4_RE = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;

// micros0ft -> microsoft, paypa1 -> paypal（仅对字母数字混合的词做归一化）
function brandToken(t) {
    if (BRAND_ALIASES[t]) return BRAND_ALIASES[t];
    if (!/[a-z]/.test(t) || !/\d/.test(t)) return t;
    const n = t.replace(/0/g, 'o').replace(/1/g, 'l').replace(/3/g, 'e').replace(/5/g, 's');
    return Object.hasOwn(BRAND_DOMAINS, n) ? n : t;
}
const tokens = (s) => s.split(/[^a-z0-9]+/).filter(Boolean).map(brandToken);
const hasCredentialWord = (parts) => parts.some(p => CREDENTIAL_WORDS.some(w => p.includes(w)));

export function assess(url) {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const none = { flag: false, reasons: [], score: 0 };
    const hard = (r) => ({ flag: true, reasons: [r], score: 10 });

    if (u.username && u.username.includes('.')) return hard('userinfo-spoof');
    if (SAFE_HOSTS.some(safe => onDomain(host, safe))) return none;

    const pathAndSearch = (u.pathname + u.search).toLowerCase();
    if (IPV4_RE.test(host)) {
        if (!PRIVATE_IPV4_RE.test(host) && /login|admin/.test(pathAndSearch)) return hard('ip-login');
        return none;
    }
    if (checkIdnHomograph(host)) return hard('idn-homograph');

    const p = parse(host, { allowPrivateDomains: true });
    if (!p.domain) return none;

    const pathTokens = tokens(u.pathname.toLowerCase());
    const platform = UGC_HOSTING.find(d => onDomain(host, d));
    const reasons = [];
    let score = 0;

    if (platform) {
        // 托管平台：只看租户可控部分（子域 + 路径），平台自己的品牌名不算
        const tenant = tokens(host.slice(0, Math.max(0, host.length - platform.length - 1)));
        const all = [...tenant, ...pathTokens];
        const brand = Object.keys(BRAND_DOMAINS).find(b => all.includes(b));
        if (brand) {
            const ask = hasCredentialWord(all);
            reasons.push((ask ? 'brand-credential-on-platform:' : 'brand-on-platform:') + brand);
            score += ask ? 5 : 2;
        }
    } else {
        const subLabels = (p.subdomain || '').split('.').filter(Boolean);
        const hostTokens = [...subLabels, p.domainWithoutSuffix || ''].flatMap(tokens);
        const rawTokens = [...subLabels, p.domainWithoutSuffix || ''].flatMap(l => l.split(/[^a-z0-9]+/));
        const risky = RISKY_SUFFIX.has(p.publicSuffix);
        const ask = hasCredentialWord([host, ...pathTokens]);
        const saas = TENANT_SAAS.some(d => onDomain(host, d));
        const isUgc = UGC_HOSTS.some(d => onDomain(host, d));

        for (const [brand, official] of Object.entries(BRAND_DOMAINS)) {
            if (official.some(o => onDomain(host, o))) continue;
            // appleid.apple.com.verify-acc.top：把官方域名整个塞进子域
            if (official.some(o => o.includes('.') && ('.' + (p.subdomain || '') + '.').includes('.' + o + '.'))) {
                reasons.push('official-domain-in-subdomain:' + brand);
                score += 6;
                continue;
            }
            // 粘连写法（paypalsecurelogin）：品牌以外的部分本身要是凭据词，避免 amazonas.gov.br/login 误报
            const label = p.domainWithoutSuffix || '';
            const rest = label.replace(brand, '');
            const glued = brand.length >= 6 && label.includes(brand) && !hostTokens.includes(brand) &&
                (risky || CREDENTIAL_WORDS.some(w => rest.includes(w)));
            // g00gle / paypa1：只有归一化后才认得出品牌，本身就是刻意仿冒
            const lookalike = hostTokens.includes(brand) && !rawTokens.includes(brand) &&
                !rawTokens.some(t => BRAND_ALIASES[t] === brand);
            if (lookalike) {
                reasons.push('brand-lookalike:' + brand);
                score += 5;
            } else if (hostTokens.includes(brand) || glued) {
                reasons.push('brand-in-host:' + brand);
                score += saas ? 1 : (ask || risky) ? 5 : 2;
            } else if (!isUgc && pathTokens.includes(brand)) {
                reasons.push('brand-in-path:' + brand);
                score += 1;
            }
        }
        if (risky && CREDENTIAL_WORDS.some(k => host.includes(k))) {
            reasons.push('risky-tld+keyword-in-host');
            score += 2;
        }
    }

    // 总得分 >= 5 才在 URL 阶段直接拦截；2~4 分交给页面内容阶段复核
    return { flag: score >= 5, reasons, score };
}

/**
 * URL 阶段最终决策。AI 分数单独不能拦截，必须叠加 URL 结构上的硬信号；
 * 其余情况写入 session 缓存，由 PAGE_FACTS 结合页面证据决定。
 */
export function decideNavigation(url, finding, aiProb, calibrated = false) {
    if (finding.flag) return { block: true, reasons: [...finding.reasons] };
    // 以下两条只对做过 URL 归一化训练的模型生效（阈值按该模型在留出样本上量出，见 docs/OPTIMIZATION_AUDIT.md）
    if (calibrated && (aiProb >= 0.99 || (finding.score >= 2 && aiProb >= 0.5))) {
        return { block: true, reasons: finding.reasons.length ? [...finding.reasons] : ['ai-high-confidence'] };
    }
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const suffix = parse(host, { allowPrivateDomains: true }).publicSuffix || '';
    const structural = !!(u.username || u.password) || host.includes('xn--') || RISKY_SUFFIX.has(suffix) ||
        (IPV4_RE.test(host) && !PRIVATE_IPV4_RE.test(host));
    if (aiProb >= 0.97 && structural) {
        return { block: true, reasons: finding.reasons.length ? [...finding.reasons] : ['ai-high-confidence'] };
    }
    // 带连字符的主机名/租户名里直接写着索要凭据的词，且模型几乎确定
    const platform = UGC_HOSTING.find(d => onDomain(host, d));
    const label = platform ? host.slice(0, Math.max(0, host.length - platform.length - 1)) : host;
    if (aiProb >= 0.99 && host.includes('-') && hasCredentialWord([label])) {
        return { block: true, reasons: finding.reasons.length ? [...finding.reasons] : ['ai-high-confidence'] };
    }
    return { block: false, reasons: [...finding.reasons] };
}

const SAFE_IDP_HOSTS = ['accounts.google.com', 'login.microsoftonline.com', 'appleid.apple.com', 'okta.com', 'auth0.com'];
const OFFICIAL_BRAND_HOSTS = Object.values(BRAND_DOMAINS).flat();
const matchesHostList = (host, list) => list.some(d => host === d || host.endsWith('.' + d));

export function isSafeHost(url) {
    try {
        const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
        if (isUgcHost(host)) return false; // S3 / Azure Blob / Google Sites 等上的内容由任意用户控制
        return matchesHostList(host, SAFE_HOSTS) ||
               matchesHostList(host, OFFICIAL_BRAND_HOSTS) ||
               matchesHostList(host, SAFE_IDP_HOSTS);
    } catch (e) {
        return false;
    }
}

export function detectBrandPhishing(url) {
    try { return assess(url).flag; } catch (e) { return false; }
}
