import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { syncRules, RANGE } from './dnrOwner.js';
import { buildMergedRules } from './adHostRules.js';
import { syncCmpAndProcedural } from './cosmeticRules.js';
import { syncRemoteElements, REMOTE_ELEMENTS_KEY } from './remoteElements.js';
import { 
    initThreatFilter, normalizeHost, checkThreatFilter, 
    saveFilterToDB, loadFilterFromDB, detectFormat, 
    FastBloomFilter, HashSetFilter, setThreatFilter 
} from './threatFilterStore.js';

export { initThreatFilter, checkThreatFilter };

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));
// 🛡️ AU-1/AU-2 修复：支持多公钥轮换
const ED25519_PUBLIC_KEYS = {
    'v1': '7b4313716d43e3de7e94e7a6a73a84e88189b56ae6b1c2ff09c31778c286bc64',
    'v0_a21b4c': 'a21b4c875ab246b58adc225ddf66a054cfa7b79ed2093fcc2f97598fd1197631',
    'v0_259eab': '259eab8b493845eb78e345a139584c6812272d7183c7da29f774dea2d443fe77'
};

// 🛡️ AU-1 修复：规范化 JSON 函数 (对键排序，防止解析歧义)
function canonicalJSON(obj) {
    if (Array.isArray(obj)) return '[' + obj.map(canonicalJSON).join(',') + ']';
    if (obj && typeof obj === 'object') {
        return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + canonicalJSON(obj[k])).join(',') + '}';
    }
    return JSON.stringify(obj);
}
// 🛡️ AU-3 修复：签名双格式回退（新格式 intel|v|sha|validUntil + 旧格式 v:sha）
async function verifySignature(sigBytes, version, sha256, validUntil, pubKeyBytes) {
    const candidates = [];
    if (validUntil) candidates.push(`intel|${version}|${sha256}|${validUntil}`);
    candidates.push(`${version}:${sha256}`);
    for (const m of candidates) {
        try {
            if (await ed.verifyAsync(sigBytes, new TextEncoder().encode(m), pubKeyBytes)) return true;
        } catch (_) {}
    }
    return false;
}

const CACHE_KEY = 'dewsecure_intel_cache';
const BROKEN_SITES_KEY = 'dewsecure_broken_sites'; // AD-8 缓存键
const MAX_FILTER_VERSION_KEY = 'dewsecure_intel_max_version';
const MAX_RULES_VERSION_KEY = 'dewsecure_rules_max_version';

// AD-8: 获取当前误伤回退列表
async function getBrokenSites() {
    const { [BROKEN_SITES_KEY]: sites } = await chrome.storage.local.get(BROKEN_SITES_KEY);
    return sites || [];
}

// ==========================================
// 独立下载并验证二进制过滤器 (保留原有逻辑)
// ==========================================
async function updateThreatFilterBinary() {
    try {
        const baseUrl = 'https://api.dewsecure.com/api/intel';
        const headers = {};

        const metaRes = await fetch(`${baseUrl}/threat-filter.meta.json`, { cache: 'no-store', headers });
        if (!metaRes.ok) { console.warn(`⚠️ meta 拉取失败 (HTTP ${metaRes.status})`); return; }
        const metaData = await metaRes.json();

        const cached = await loadFilterFromDB();


        if (cached && cached.meta && checkThreatFilter) {
            if (metaData.version <= cached.meta.version) return;
        }
        const { [MAX_FILTER_VERSION_KEY]: maxFilterVer } = await chrome.storage.local.get(MAX_FILTER_VERSION_KEY);
        if (maxFilterVer && metaData.version <= maxFilterVer) return;

        const binRes = await fetch(`${baseUrl}/threat-filter.bin`, { cache: 'no-store', headers });
        if (!binRes.ok) return;
        const binBuffer = await binRes.arrayBuffer();

        const binHash = await crypto.subtle.digest('SHA-256', binBuffer).then(buf => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join(''));
        if (binHash !== metaData.sha256) return;

        const validUntil = Number(metaData.valid_until || 0);
        if (validUntil && validUntil < Math.floor(Date.now() / 1000)) { console.warn('⚠️ [intel] meta 已过期，拒收'); return; }
        const msg = validUntil ? `intel|${metaData.version}|${metaData.sha256}|${validUntil}` : `${metaData.version}:${metaData.sha256}`;
        
        const sigBytes = Uint8Array.from(atob(metaData.signature.trim()), c => c.charCodeAt(0));
        const pubKeyBytes = new Uint8Array(ED25519_PUBLIC_KEYS['v1'].match(/.{1,2}/g).map(b => parseInt(b, 16)));

        if (!(await verifySignature(sigBytes, metaData.version, metaData.sha256, validUntil, pubKeyBytes))) return;

        await saveFilterToDB(binBuffer, metaData);
        await chrome.storage.local.set({ [MAX_FILTER_VERSION_KEY]: metaData.version });
        const fmt = detectFormat(binBuffer);
        setThreatFilter(fmt === 'v2' ? new HashSetFilter(binBuffer) : new FastBloomFilter(binBuffer));
        console.log(`🛡️ [ThreatIntel] 成功更新 ${fmt} 过滤器 (Version: ${metaData.version})`);

    } catch (e) {
        console.warn('⚠️ [ThreatIntel] 更新二进制过滤器异常:', e);
    }
}

// 元素规则有自己的签名。没有该字段 = 清空；签名不对 = 保留原有规则
async function applyElementRules(sigData, pubKeyBytes) {
    const part = sigData.element;
    if (!part) return syncRemoteElements([]);
    try {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(part.data));
        const hex = Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
        const sig = Uint8Array.from(atob(part.signature), c => c.charCodeAt(0));
        const ok = await crypto.subtle.verify({ name: 'Ed25519' },
            await crypto.subtle.importKey('raw', pubKeyBytes, { name: 'Ed25519' }, false, ['verify']),
            sig, new TextEncoder().encode(`element|${sigData.version}|${hex}`));
        if (!ok) throw new Error('signature invalid');
        await syncRemoteElements(JSON.parse(part.data));
    } catch (e) {
        console.warn('⚠️ [ThreatIntel] 元素规则校验失败，保留原有规则:', e.message);
    }
}

const MAX_INTEL_RULES = (chrome.declarativeNetRequest && chrome.declarativeNetRequest.MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES) || 4900;

async function applyRulesToDNR() {
    
    const { dewsecure_settings: settings } = await chrome.storage.local.get('dewsecure_settings');
    const isEnabled = settings?.intelEnabled !== false;

    if (!isEnabled) {
        await syncRules(RANGE.intel, []);
        return;
    }

    const { [CACHE_KEY]: cache } = await chrome.storage.local.get(CACHE_KEY);
    if (!cache || !cache.rulesData) return;

    // 🛡️ AD-8 修复：获取误伤列表，传给 buildMergedRules 过滤
    const brokenSites = await getBrokenSites();
    const newRules = buildMergedRules(cache.rulesData, RANGE.intel[0], MAX_INTEL_RULES, brokenSites);

    await syncRules(RANGE.intel, newRules);
}

export async function updateThreatIntel() {
    try {
        
        const { dewsecure_settings: settings } = await chrome.storage.local.get('dewsecure_settings');
        const isEnabled = settings?.intelEnabled !== false;

        if (!isEnabled) {
            await applyRulesToDNR();
            return;
        }

        console.log('📡 [ThreatIntel] 正在拉取云端最新情报...');
        await updateThreatFilterBinary();

        const baseUrl = 'https://api.dewsecure.com/api/intel';
        const headers = {};

        const sigRes = await fetch(`${baseUrl}/threat-rules.sig`, { cache: 'no-store', headers });
        if (!sigRes.ok) throw new Error(`sig HTTP ${sigRes.status}`);
        const sigData = await sigRes.json();



        const { [CACHE_KEY]: localCache } = await chrome.storage.local.get(CACHE_KEY);
        // 扩展升级后第一次同步：即使版本没变也要重读一次，否则拿不到元素规则
        const synced = (await chrome.storage.local.get(REMOTE_ELEMENTS_KEY))[REMOTE_ELEMENTS_KEY] !== undefined;
        if (synced && localCache?.sigData?.version && sigData.version <= localCache.sigData.version) return;
        const { [MAX_RULES_VERSION_KEY]: maxRulesVer } = await chrome.storage.local.get(MAX_RULES_VERSION_KEY);
        if (maxRulesVer && (sigData.version < maxRulesVer || (synced && sigData.version === maxRulesVer))) return;

        const rulesRes = await fetch(`${baseUrl}/threat-rules`, { cache: 'no-store', headers });
        if (!rulesRes.ok) throw new Error(`rules HTTP ${rulesRes.status}`);
        const rulesBuffer = await rulesRes.arrayBuffer();

        const actualHash = await crypto.subtle.digest('SHA-256', rulesBuffer).then(buf => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join(''));
        if (actualHash !== sigData.sha256) throw new Error('SHA-256 mismatch');

        const validUntil = Number(sigData.valid_until || 0);
        if (validUntil && validUntil < Math.floor(Date.now() / 1000)) { console.warn('⚠️ [intel] meta 已过期，拒收'); return; }
        const msgStr = validUntil ? `intel|${sigData.version}|${sigData.sha256}|${validUntil}` : `${sigData.version}:${sigData.sha256}`;
        
        const sigBytes = Uint8Array.from(atob(sigData.signature.trim()), c => c.charCodeAt(0));
        const pubKeyBytes = new Uint8Array(ED25519_PUBLIC_KEYS['v1'].match(/.{1,2}/g).map(byte => parseInt(byte, 16)));

        if (!(await verifySignature(sigBytes, sigData.version, sigData.sha256, validUntil, pubKeyBytes))) {
            throw new Error('Ed25519 signature invalid');
        }

        await applyElementRules(sigData, pubKeyBytes);
        console.log('✅ [ThreatIntel] 签名校验通过，写入本地缓存...');
        // 🔒 签名只覆盖 version/sha256/validUntil；附加配置必须放在被哈希的 payload 内，.sig 里的同名字段一律忽略
        const payload = JSON.parse(new TextDecoder().decode(rulesBuffer));
        const rulesData = Array.isArray(payload) ? payload : (payload.rules || []);
        const extra = Array.isArray(payload) ? {} : payload;
        await chrome.storage.local.set({ [CACHE_KEY]: { rulesData, sigData: { ...sigData, element: undefined } }, [MAX_RULES_VERSION_KEY]: sigData.version });
        await applyRulesToDNR();

        if (extra.scriptlets) await syncScriptlets(extra);
        if (extra.youtube)    await syncYoutube(extra.youtube);
        if (extra.cmp || extra.procedural) await syncCmpAndProcedural(extra);

    } catch (e) {
        console.warn('❌ [ThreatIntel] 拉取失败:', e);
        await applyRulesToDNR();
    }
}

// ... 保留 syncScriptlets 但增加 brokenSites 过滤 ... 
const ALLOWED_SCRIPTLETS = new Set(['noop-fn']);
async function syncScriptlets(verifiedBundle) {
    if (!verifiedBundle || !Array.isArray(verifiedBundle.scriptlets)) return;
    const brokenSites = await getBrokenSites();

    const scripts = [];
    for (let i = 0; i < verifiedBundle.scriptlets.length; i++) {
        const s = verifiedBundle.scriptlets[i];
        if (!s.use || !ALLOWED_SCRIPTLETS.has(s.use)) continue;
        if (!Array.isArray(s.match) || !s.match.every(m => /^\*:\/\/[\w*.-]+\/\*$/.test(m))) continue;
        
        // AD-8 过滤
        if (s.match.some(m => brokenSites.some(b => m.includes(`*://*.${b}/*`) || m.includes(`*://${b}/*`)))) {
            continue;
        }

        scripts.push({ id: `dew-sl-${s.use}-${i}`, matches: s.match, js: [`src/scriptlets/${s.use}.js`], world: 'MAIN', runAt: 'document_start', persistAcrossSessions: true });
    }

    try {
        const old = await chrome.scripting.getRegisteredContentScripts();
        const oldIds = old.filter(o => o.id.startsWith('dew-sl-')).map(o => o.id);
        if (oldIds.length) await chrome.scripting.unregisterContentScripts({ ids: oldIds });
        if (scripts.length) await chrome.scripting.registerContentScripts(scripts);
    } catch (e) {}
}

// ===== YouTube 剪枝/跳过/外观 配置化 OTA =====
const YT_API_OK = (s) => typeof s === "string" && s.length > 0 && s.length <= 300;
const YT_SEL_OK = (s) => typeof s === "string" && s.length > 0 && s.length <= 200 && !/[{};@]/.test(s);
const YT_KEY_OK = (s) => typeof s === "string" && /^[A-Za-z0-9_]{1,64}$/.test(s);

async function syncYoutube(yt) {
    if (!yt || typeof yt !== "object") return;
    const pruneKeys = Array.isArray(yt.pruneKeys) ? yt.pruneKeys.filter(YT_KEY_OK).slice(0, 32) : [];
    const apiPattern = YT_API_OK(yt.apiPattern) ? yt.apiPattern : null;
    const skipSelectors = Array.isArray(yt.skipSelectors) ? yt.skipSelectors.filter(YT_SEL_OK).slice(0, 16) : [];
    const hideCss = typeof yt.hideCss === "string" && yt.hideCss.length <= 8000 ? yt.hideCss : null;
    const enabled = yt.enabled !== false;
    await chrome.storage.local.set({ youtube_ota: { pruneKeys, apiPattern, skipSelectors, hideCss, enabled, version: yt.version || 0 } });
    console.log("[YT-OTA] sync: keys=" + pruneKeys.length + " api=" + !!apiPattern + " skip=" + skipSelectors.length + " css=" + (hideCss ? hideCss.length : 0) + " enabled=" + enabled);
}
