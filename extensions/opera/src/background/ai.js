import { getCachedModel } from '../modelManager.js';
import { HARD_SAFE_DOMAINS, isUgcHost, HARD_BLOCK_DOMAINS, AI_BLOCK_RESOURCE_TYPES } from './aiConfig.js';
import { checkThreatFilter } from './threatIntel.js'; // 🛡️ N-12 修复：引入威胁情报作为真实信号
import { withLock } from './dnrOwner.js'; // 🔒 与临时白名单共用串行队列

// 辅助函数：FNV-1a 哈希
function fnv1a(str) {
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    for (let i = 0; i < str.length; i++) {
        hash ^= BigInt(str.charCodeAt(i));
        hash = BigInt.asUintN(64, hash * prime);
    }
    return hash;
}

// 🚀 性能优化：32 位 FNV-1a 哈希（避免 BigInt 开销）
// 64 位 FNV-1a 对 16384 取模只取决于低 14 位，因此 32 位 Math.imul 模拟完全等价
function fnv1a32(str) {
    let hash = 0x84222325;
    for (let i = 0; i < str.length; i++) {
        hash = Math.imul(hash ^ str.charCodeAt(i), 0x1b3);
    }
    return hash;
}

// 辅助函数：计算熵值
function calculateEntropy(s) {
    if (!s) return 0.0;
    const freq = {};
    for (let i = 0; i < s.length; i++) freq[s[i]] = (freq[s[i]] || 0) + 1;
    let entropy = 0.0;
    for (const count of Object.values(freq)) {
        const p = count / s.length;
        entropy -= p * Math.log2(p);
    }
    return entropy;
}
// 辅助函数：IP 地址识别
function isIpAddress(url) {
    const parts = url.split('/');
    if (parts.length < 3) return false;
    const host = parts[2].split(':')[0];
    const octets = host.split('.');
    if (octets.length !== 4) return false;
    return octets.every(o => /^\d+$/.test(o) && parseInt(o, 10) >= 0 && parseInt(o, 10) <= 255);
}

export function extractFeaturesFromUrl(url) {
    const NGRAM_SIZE = 16384;
    const STRUCT_SIZE = 34;
    const features = new Float32Array(NGRAM_SIZE + STRUCT_SIZE);
    const url_lower = url.toLowerCase();

    // 1. 哈希字符 n-gram（n=3）
    for (let i = 0; i <= url_lower.length - 3; i++) {
        const ngram = url_lower.substring(i, i + 3);
        const hash = fnv1a(ngram);
        features[Number(hash % 16384n)] += 1.0;
    }

    // 2. 结构化特征 (严格对齐 features.py)
    const o = 16384;
    const count = (str, ch) => str.split(ch).length - 1;
    const containsAny = (s, kws) => kws.some(kw => s.includes(kw)) ? 1.0 : 0.0;

    features[o + 0] = url_lower.length;
    features[o + 1] = count(url_lower, ".");
    features[o + 2] = count(url_lower, "/");
    features[o + 3] = count(url_lower, "-");
    features[o + 4] = count(url_lower, "_");
    features[o + 5] = count(url_lower, "?");
    features[o + 6] = count(url_lower, "=");
    features[o + 7] = count(url_lower, "&");
    features[o + 8] = count(url_lower, "%");

    features[o + 9] = containsAny(url_lower, ["ad", "ads", "advert"]);
    features[o + 10] = containsAny(url_lower, ["track", "tracking"]);
    features[o + 11] = containsAny(url_lower, ["analytics", "stats"]);
    features[o + 12] = containsAny(url_lower, ["banner", "banners"]);
    features[o + 13] = containsAny(url_lower, ["popup", "popunder"]);
    features[o + 14] = containsAny(url_lower, ["click", "clicks"]);
    features[o + 15] = containsAny(url_lower, ["pixel", "beacon"]);
    features[o + 16] = containsAny(url_lower, ["doubleclick", "googlesyndication"]);
    features[o + 17] = containsAny(url_lower, ["facebook", "fbcdn"]);
    features[o + 18] = containsAny(url_lower, ["google", "gstatic"]);

    features[o + 19] = url_lower.endsWith(".com") ? 1.0 : 0.0;
    features[o + 20] = url_lower.endsWith(".net") ? 1.0 : 0.0;
    features[o + 21] = url_lower.endsWith(".org") ? 1.0 : 0.0;
    features[o + 22] = url_lower.endsWith(".io") ? 1.0 : 0.0;
    features[o + 23] = url_lower.endsWith(".cn") ? 1.0 : 0.0;

    features[o + 24] = url_lower.startsWith("https") ? 1.0 : 0.0;
    features[o + 25] = url_lower.startsWith("http://") ? 1.0 : 0.0;

    const digitCount = (url.match(/\d/g) || []).length;
    features[o + 26] = digitCount / Math.max(url_lower.length, 1);

    const upperCount = (url.match(/[A-Z]/g) || []).length;
    features[o + 27] = upperCount / Math.max(url_lower.length, 1);

    features[o + 28] = count(url_lower, "/");
    features[o + 29] = count(url_lower, "&") + count(url_lower, "?");

    const parts = url_lower.split("/");
    if (parts.length > 2) {
        const host = parts[2].split(":")[0];
        features[o + 30] = host.length;
        features[o + 31] = isIpAddress(url_lower) ? 1.0 : 0.0;
        features[o + 32] = Math.max(0, count(host, ".") - 1);
    } else {
        features[o + 30] = 0.0;
        features[o + 31] = 0.0;
        features[o + 32] = 0.0;
    }

    features[o + 33] = calculateEntropy(url_lower);

    return Array.from(features);
}

// ==========================================
// 🚀 性能优化：稀疏特征提取（M-7 稠密向量优化）
// 返回 { buckets: Map<bucketIdx, count>, structs: [[idx, val], ...] }
// 只包含非零项，避免构造 16418 维稠密数组与 Array.from
// 与 extractFeaturesFromUrl 输出在数学上等价（同一 n-gram 桶、同一结构特征索引）
// ==========================================
export function extractSparseFeatures(url) {
    const url_lower = url.toLowerCase();

    // 1. n-gram 桶计数（Map 聚合，同桶累加）
    const buckets = new Map();
    const maxI = url_lower.length - 3;
    for (let i = 0; i <= maxI; i++) {
        const ngram = url_lower.substring(i, i + 3);
        const hash = fnv1a32(ngram);
        const bucket = hash & 0x3FFF;
        buckets.set(bucket, (buckets.get(bucket) || 0) + 1);
    }

    // 2. 结构特征（严格对齐 features.py，偏移 o=16384）
    const structs = [];
    const o = 16384;
    const count = (str, ch) => str.split(ch).length - 1;
    const containsAny = (s, kws) => kws.some(kw => s.includes(kw)) ? 1.0 : 0.0;
    const push = (idx, val) => { if (val !== 0) structs.push([idx, val]); };

    push(o + 0, url_lower.length);
    push(o + 1, count(url_lower, "."));
    push(o + 2, count(url_lower, "/"));
    push(o + 3, count(url_lower, "-"));
    push(o + 4, count(url_lower, "_"));
    push(o + 5, count(url_lower, "?"));
    push(o + 6, count(url_lower, "="));
    push(o + 7, count(url_lower, "&"));
    push(o + 8, count(url_lower, "%"));

    push(o + 9,  containsAny(url_lower, ["ad", "ads", "advert"]));
    push(o + 10, containsAny(url_lower, ["track", "tracking"]));
    push(o + 11, containsAny(url_lower, ["analytics", "stats"]));
    push(o + 12, containsAny(url_lower, ["banner", "banners"]));
    push(o + 13, containsAny(url_lower, ["popup", "popunder"]));
    push(o + 14, containsAny(url_lower, ["click", "clicks"]));
    push(o + 15, containsAny(url_lower, ["pixel", "beacon"]));
    push(o + 16, containsAny(url_lower, ["doubleclick", "googlesyndication"]));
    push(o + 17, containsAny(url_lower, ["facebook", "fbcdn"]));
    push(o + 18, containsAny(url_lower, ["google", "gstatic"]));

    push(o + 19, url_lower.endsWith(".com") ? 1.0 : 0.0);
    push(o + 20, url_lower.endsWith(".net") ? 1.0 : 0.0);
    push(o + 21, url_lower.endsWith(".org") ? 1.0 : 0.0);
    push(o + 22, url_lower.endsWith(".io")  ? 1.0 : 0.0);
    push(o + 23, url_lower.endsWith(".cn")  ? 1.0 : 0.0);

    push(o + 24, url_lower.startsWith("https")  ? 1.0 : 0.0);
    push(o + 25, url_lower.startsWith("http://") ? 1.0 : 0.0);

    const digitCount = (url.match(/\d/g) || []).length;
    push(o + 26, digitCount / Math.max(url_lower.length, 1));

    const upperCount = (url.match(/[A-Z]/g) || []).length;
    push(o + 27, upperCount / Math.max(url_lower.length, 1));

    push(o + 28, count(url_lower, "/"));
    push(o + 29, count(url_lower, "&") + count(url_lower, "?"));

    const parts = url_lower.split("/");
    if (parts.length > 2) {
        const host = parts[2].split(":")[0];
        push(o + 30, host.length);
        push(o + 31, isIpAddress(url_lower) ? 1.0 : 0.0);
        push(o + 32, Math.max(0, count(host, ".") - 1));
    }

    push(o + 33, calculateEntropy(url_lower));

    return { buckets, structs };
}

const AI_CHECKED_DOMAINS = new Set();
// 📊 信号 3：记录该域名在多少个不同站点中被请求（Map<host, Set<sourceHost>>）
const HOST_REF_COUNT = new Map();
let hostRefsLoaded = false;
let saveHostRefsTimer = null;
function scheduleSaveHostRefs() {
    if (saveHostRefsTimer) return;
    saveHostRefsTimer = setTimeout(() => {
        saveHostRefsTimer = null;
        if (!chrome.storage.session) return;
        const obj = {};
        for (const [h, s] of HOST_REF_COUNT) obj[h] = Array.from(s);
        chrome.storage.session.set({ hostRefCount: obj }).catch(() => {});
    }, 2000);
}
async function loadHostRefs() {
    if (hostRefsLoaded) return;
    hostRefsLoaded = true;
    try {
        const res = await chrome.storage.session.get('hostRefCount');
        const obj = (res && res.hostRefCount) || {};
        for (const [h, arr] of Object.entries(obj)) {
            if (!HOST_REF_COUNT.has(h)) HOST_REF_COUNT.set(h, new Set(arr));
        }
    } catch (e) {}
}
export function recordHostRef(host, sourceHost = '') {
    if (!host) return;
    let set = HOST_REF_COUNT.get(host);
    if (!set) { set = new Set(); HOST_REF_COUNT.set(host, set); }
    set.add(sourceHost || '__direct__');
    if (HOST_REF_COUNT.size > 5000) HOST_REF_COUNT.clear(); // 防内存泄漏
    scheduleSaveHostRefs();
}


let cachedWeights = null;
let aiCheckedDomainsLoaded = false;
let saveDomainsTimer = null;

async function loadCheckedDomains() {
    if (aiCheckedDomainsLoaded) return;
    try {
        const res = await chrome.storage.session.get('ai_checked_domains');
        if (res && Array.isArray(res.ai_checked_domains)) {
            res.ai_checked_domains.forEach(d => AI_CHECKED_DOMAINS.add(d));
        }
    } catch (e) {}
    aiCheckedDomainsLoaded = true;
}

function scheduleSaveDomains() {
    if (saveDomainsTimer) return;
    saveDomainsTimer = setTimeout(() => {
        saveDomainsTimer = null;
        if (!chrome.storage.session) return;
        chrome.storage.session.set({ ai_checked_domains: Array.from(AI_CHECKED_DOMAINS) }).catch(() => {});
    }, 1000);
}

export function invalidateAIModelCache() {
    cachedWeights = null;
    console.log('🔄 [AI] 模型缓存已清除，等待下次加载');
} // 🚀 M-7 修复：内存级模型缓存

// 🛡️ 串行分配 AI 拦截规则 ID，限 3000 条，FIFO 淘汰（避免 session 规则配额耗尽）
const AI_MAX_RULES = 3000;
export async function addAiBlock(domain, { ttlMs = 0 } = {}) {
    return withLock(async () => {
        const { aiRules = [], nextAIRuleId = 8_000_000 } =
            await chrome.storage.session.get(['aiRules', 'nextAIRuleId']);
        if (aiRules.some(r => r.d === domain)) return;
        const remove = aiRules.length >= AI_MAX_RULES ? [aiRules.shift().id] : [];
        const id = nextAIRuleId;
        await chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: remove,
            addRules: [{
                id,
                priority: 2000000,
                action: { type: 'block' },
                condition: {
                    requestDomains: [domain],
                    resourceTypes: AI_BLOCK_RESOURCE_TYPES
                }
            }]
        });
        aiRules.push({ id, d: domain, exp: ttlMs ? Date.now() + ttlMs : 0 });
        await chrome.storage.session.set({ aiRules, nextAIRuleId: id + 1 });
    });
}

async function pruneExpiredAiRules() {
    try {
        const { aiRules = [] } = await chrome.storage.session.get('aiRules');
        const now = Date.now();
        const expired = aiRules.filter(r => r.exp && r.exp < now);
        if (!expired.length) return;
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: expired.map(r => r.id) });
        const kept = aiRules.filter(r => !r.exp || r.exp >= now);
        await chrome.storage.session.set({ aiRules: kept });
        console.log(`🧹 [AI] 清理 ${expired.length} 条 TTL 过期规则`);
    } catch (e) {}
}

export async function runAICheck(url, tabId = null, isThirdParty = false) {
    try {
        await loadCheckedDomains(); // 🚀 恢复休眠前的状态
        await loadHostRefs(); // 📊 恢复跨站引用计数
        await pruneExpiredAiRules();
        const domain = isThirdParty ? url : new URL(url).hostname;
        if (AI_CHECKED_DOMAINS.has(domain)) return;
        
        // 🔧 防御性微调：防止 Set 无限膨胀导致内存泄漏
        if (AI_CHECKED_DOMAINS.size > 5000) {
            AI_CHECKED_DOMAINS.clear();
        }
        // 🛡️ N-12 修复：不在这里立刻加入去重集合，等确认需要拦截或信号达到 3 时再加
        // 这样可以允许第三方请求多次进入，累积 HOST_REF_COUNT

        // 🛑 防线 0：前端硬拦截 (与规则层对齐，命中直接拦截，不消耗 AI 算力)
        
        if (HARD_BLOCK_DOMAINS.some(d => domain === d || domain.endsWith('.' + d))) {
            console.log(`🛑 [AI] 命中绝对黑名单，交由网络层/规则层处理: ${domain}`);
            return;
        }

        // 🚀 性能优化：主框架不产生 DNR 拦截，跳过 AI 推理（防白屏由网络层保障）
        if (!isThirdParty) return;

        // 🚀 稀疏化：只取非零 n-gram 桶与结构特征，不建 16418 维稠密数组
        const { buckets, structs } = extractSparseFeatures(domain);

        // 🚀 M-7 修复：内存级缓存，避免每次从 IndexedDB 反序列化整份权重
        if (!cachedWeights) {
            const cached = await getCachedModel();
            if (!cached || !cached.weights) return;
            cachedWeights = cached.weights;
            console.log('⚡ [AI] 模型权重已加载至内存缓存');
        }

        const { coef, intercept } = cachedWeights;
        // 🚀 稀疏化：以 intercept 初始化，仅累加非零特征，无 16418 次全量扫描
        const logits = [intercept[0], intercept[1], intercept[2]];

        for (const [bucket, cnt] of buckets) {
            logits[0] += coef[0][bucket] * cnt;
            logits[1] += coef[1][bucket] * cnt;
            logits[2] += coef[2][bucket] * cnt;
        }
        for (const [idx, val] of structs) {
            logits[0] += coef[0][idx] * val;
            logits[1] += coef[1][idx] * val;
            logits[2] += coef[2][idx] * val;
        }

        // Softmax 转为概率
        const maxLogit = Math.max(...logits);
        const exps = logits.map(l => Math.exp(l - maxLogit));
        const sumExps = exps.reduce((a, b) => a + b, 0);
        const probs = exps.map(e => e / sumExps);
        const maxIdx = probs.indexOf(Math.max(...probs));
        const classes = ['Normal', 'Ad', 'Tracker']; // 🔒 P-01 修复：模型只有 3 类
        const classification = classes[maxIdx];

        // 🔒 安全网 1：如果开关关闭或网站在白名单里，直接放行
        const settings = await chrome.storage.local.get('dewsecure_settings').then(r => r.dewsecure_settings || {});
        if (settings.aiEnabled === false) return; // 尊重前端开关
        const isWhitelisted = (settings.whitelist || []).some(d => domain === d || domain.endsWith('.' + d)) ||
                              (settings.tempWhitelist || []).some(d => domain === d || domain.endsWith('.' + d));
        if (isWhitelisted) {
            return;
        }

        // 🔒 P-01: 暂时移除 Phishing 分支，等待未来加入钓鱼训练数据
        if (classification === 'Ad' || classification === 'Tracker') {
            // 🔒 安全网 2：严禁拦截 main_frame (防止网页白屏死锁)
            const confidence = probs[maxIdx];
            if (confidence < 0.8) {
                // console.log(`[AI] 置信度不足 (${confidence.toFixed(2)})，放弃拦截: ${domain}`);
                return;
            }

            // 🌟 防线 1：AI 拦截前置豁免检查 (绝对白名单)
            
            if (HARD_SAFE_DOMAINS.some(d => domain === d || domain.endsWith('.' + d)) && !isUgcHost(domain)) return;
            if (domain === 'dewsecure.com' || domain.endsWith('.dewsecure.com')) return;

            // 🛡️ F1 修复：只对第三方请求执行拦截。
            if (!isThirdParty) {
                console.log(`🛡️ [AI] 发现可疑主页 (${domain})，但为防白屏，不执行拦截。`);
                return;
            }

            // ==========================================
            // 🚀 S-3 修复：解除三信号死锁，AI 可独立拦截新域名
            // 安全网保留：仅第三方、HARD_SAFE 跳过、置信度阈值、TTL 可回滚
            // 跨站引用可被攻击者刷高（自控 3 站点即可），仅作降阈值辅助
            // ==========================================
            const refSet = HOST_REF_COUNT.get(domain);
            const refCount = refSet ? refSet.size : 0;
            const intelHit = checkThreatFilter(domain);
            const p = confidence;

            let verdict;
            if (intelHit)                        verdict = 'block';
            else if (p >= 0.97 && refCount >= 3) verdict = 'block_ttl';
            else if (p >= 0.90)                  verdict = 'suggest';
            else                                 verdict = 'observe';

            if (verdict === 'block' || verdict === 'block_ttl') {
                AI_CHECKED_DOMAINS.add(domain);
                scheduleSaveDomains();
            }

            if (verdict === 'block') {
                await addAiBlock(domain).catch(e => console.warn('[AI] DNR 规则注入失败:', e));
                console.log(`🛡️ [AI] 硬拦截 ${domain} (intelHit | p=${p.toFixed(2)})`);
            } else if (verdict === 'block_ttl') {
                await addAiBlock(domain, { ttlMs: 24 * 3600 * 1000 }).catch(e => console.warn('[AI] DNR 规则注入失败:', e));
                console.log(`🛡️ [AI] TTL 拦截 ${domain} (p=${p.toFixed(2)}, ref=${refCount}, ttl=24h)`);
            } else if (verdict === 'suggest') {
                console.log(`💡 [AI] 建议审核 ${domain} (p=${p.toFixed(2)}, ref=${refCount})`);
                chrome.storage.local.get('ai_suggested_rules').then(res => {
                    const list = res.ai_suggested_rules || [];
                    if (!list.some(r => r.domain === domain)) {
                        list.push({ domain, reason: `p=${p.toFixed(2)}, ref=${refCount}`, score: p, ts: Date.now() });
                        chrome.storage.local.set({ ai_suggested_rules: list.slice(-50) });
                    }
                });
            } else {
                console.log(`🛡️ [AI] 仅观察 ${domain} (p=${p.toFixed(2)})`);
            }
        }
    } catch(e) {}
}
