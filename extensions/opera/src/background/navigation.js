// ==========================================
// 🧭 导航拦截：tabs.onUpdated AI 检测 + webNavigation 钓鱼拦截
// ==========================================
import { runAICheck } from './ai.js';
import { checkThreatFilter } from './threatIntel.js';
import { HARD_SAFE_DOMAINS, isUgcHost } from './aiConfig.js';
import { extractFeatures } from '../phishScoutFeatures.js';
import { loadModel, predict } from '../treeEval.js';
import { getPhishModelData } from './phishModelManager.js';
// 🚀 P-3 优化：静态导入，消除每次导航时的动态 import 开销
import { assess, isSafeHost } from './phishingDetector.js';
import { getDomain } from 'tldts';

const EXT_ORIGIN = chrome.runtime.getURL('');
const isOwnWarningPage = (u) => typeof u === 'string' && u.startsWith(EXT_ORIGIN) && u.includes('/warning.html');

// 🛡️ AI 高置信误报抑制：仅当 host/path 存在实际风险信号时才允许单凭 AI 拦截
const IP_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
function hasRiskyHostSignal(url) {
    try {
        const u = new URL(url);
        const host = u.hostname.toLowerCase();
        if (IP_RE.test(host)) return true;
        if (host.includes('xn--')) return true;
        if (u.username || u.password) return true;
        if (host.includes('-')) return true;
        // 仅拦 0/1 仿字母混淆（paypa1 / g00gle / m1crosoft），不误伤 m365 / o365 / h2
        if (/[a-z][01]+[a-z]/i.test(host)) return true;
        if (host.split('.').length > 5) return true;
        return false;
    } catch { return true; }
}

// 🚀 P-3 优化：内存缓存，避免每次导航都等待 IPC
let cachedSettings = {};
let cachedUser = null;

async function initCache() {
    // 初始化拉取一次
    const { dewsecure_settings } = await chrome.storage.local.get('dewsecure_settings');
    cachedSettings = dewsecure_settings || {};

    // 监听 storage 变化，保持缓存最新
    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace === 'local') {
            if (changes['dewsecure_settings']) {
                cachedSettings = changes['dewsecure_settings'].newValue || {};
            }
        }
    });
}
initCache().catch(console.warn);

// 🔒 冷启动 modelReady：供导航监听限时等待，避免 fail-open
let phishModel = null;
const modelReady = (async () => {
    const modelData = await getPhishModelData();
    phishModel = loadModel(modelData);
    console.log('🛡️ [AI] PhishScout 纯 JS 模型已就绪');
    return phishModel;
})().catch(err => {
    console.warn('⚠️ [AI] 模型加载失败，降级为启发式', err);
    return null;
});

const withTimeout = (p, ms) => Promise.race([
    p,
    new Promise(r => setTimeout(() => r(null), ms))
]);

// 监听模型热更新
chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'PHISH_MODEL_UPDATED') {
        getPhishModelData().then(data => {
            phishModel = loadModel(data);
            console.log('🛡️ [AI] PhishScout 模型已热重载');
        });
    }
});

const redirectChains = new Map(); // tabId -> { hops: [], t }

export function initNavigation() {
    // S-3: 删除无效 tabs.onUpdated → runAICheck（isThirdParty=false 立即 return）；实时入口为 messaging.js CHECK_THIRD_PARTY_HOSTS

    if (chrome.webNavigation && chrome.webNavigation.onBeforeNavigate) {
        const blockedTabs = new Map();

        chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
            // 🔒 冷启动：首个导航最多等模型 400ms，超时降级走启发式
            await withTimeout(modelReady, 400);

            if (isOwnWarningPage(details.url) && details.frameId === 0) {
                try {
                    const urlParams = new URL(details.url).searchParams;
                    const rawDomain = urlParams.get('domain') || urlParams.get('url') || '';
                    let parsedHost = null;
                    try {
                        parsedHost = new URL(rawDomain.startsWith('http') ? rawDomain : `https://${rawDomain}`).hostname;
                    } catch(e) {}

                    if (parsedHost && HARD_SAFE_DOMAINS.some(d => parsedHost === d || parsedHost.endsWith('.' + d)) && !isUgcHost(parsedHost)) {
                        chrome.tabs.update(details.tabId, { url: `https://${parsedHost}` });
                        return;
                    }
                } catch (e) {}

                chrome.tabs.get(details.tabId, (tab) => {
                    if (tab && tab.url && !isOwnWarningPage(tab.url)) {
                        chrome.storage.local.set({ last_blocked_url: tab.url });
                    }
                });
                return;
            }

            if (details.frameId !== 0 || !details.url.startsWith('http')) return;
            if (blockedTabs.has(details.tabId) && blockedTabs.get(details.tabId) === details.url) {
                blockedTabs.delete(details.tabId);
                return;
            }

            // 🛡️ 核心修复：强制放行官方域名，防止带 Token 的跳转被 AI 误杀
            try {
                const urlObj = new URL(details.url);
                if (urlObj.hostname === 'dewsecure.com' || urlObj.hostname.endsWith('.dewsecure.com')) {
                    return;
                }
            } catch (e) {}

            try {
                const urlObj = new URL(details.url);
                const host = urlObj.hostname;

                if (HARD_SAFE_DOMAINS.some(d => host === d || host.endsWith('.' + d)) && !isUgcHost(host)) return;

                // 🚀 P-3 优化：直接使用内存缓存，消除 await storage 的 IPC 开销
                const s = cachedSettings;
                const matchDomain = (d) => host === d || host.endsWith('.' + d);

                if ((s.whitelist || []).some(matchDomain) || (s.tempWhitelist || []).some(matchDomain)) return;

                if (checkThreatFilter(host)) {
                    blockedTabs.set(details.tabId, details.url);
                    chrome.tabs.update(details.tabId, { url: chrome.runtime.getURL(`warning.html?type=intel&domain=${encodeURIComponent(host)}`) });
                    return;
                }

                // 🚀 P-3 优化：直接使用内存缓存的用户状态
                const user = cachedUser;
                
                if (s.phishingEnabled !== true) return;

                // 🔒 冷启动 fail-safe：模型未就绪时仍跑启发式，避免 fail-open
                const modelReadyNow = !!phishModel;

                // 🚀 P-3 优化：静态导入的 assess 函数，消除动态 import
                let heurFlag = false, heurScore = 0, heurReasons = [];

                if (assess) {
                    const finding = assess(details.url);
                    heurFlag = finding.flag;
                    heurScore = finding.score || 0;
                    heurReasons = finding.reasons || [];
                }

                if (isSafeHost(details.url)) {
                    return; // 官方域豁免：避免 AI 对 mozilla.org 子域误报 ai-high-confidence
                }

                let aiProb = 0;
                let aiFailed = false;
                if (modelReadyNow) {
                    try {
                        // 修复超长 URL 导致解析崩溃的问题
                        const safeUrl = details.url.length > 2048 ? details.url.slice(0, 2048) : details.url;
                        const features = extractFeatures(safeUrl);
                        aiProb = predict(phishModel, features);
                    } catch (err) {
                        aiFailed = true;
                        heurScore += 1; // 特征提取失败作为弱信号
                        heurReasons.push('ai-unavailable');
                    }
                } else {
                    heurReasons.push('ai-cold-start');
                }

                // 🧠 缓存 URL 阶段结果，供内容脚本 PAGE_FACTS 融合（灰区也能被页面证据升级）
                if (details.frameId === 0) {
                    chrome.storage.session.set({
                        ['pu_' + details.tabId]: { host: host.toLowerCase(), p: aiProb, heur: heurScore, t: Date.now() }
                    }).catch(() => {});
                }

                let isPhish = false;
                let reasons = [...heurReasons];

                // 分级融合策略：让 AI 真正参与决策
                if (heurScore >= 5) {
                    // 强启发式信号 (如品牌在子域) 直接拦截
                    isPhish = true;
                } else if (aiProb >= 0.97) {
                    // AI 极高置信度：需有实际风险信号才直接拦截，否则交由内容脚本融合（避免 chat.deepseek.com 类误报）
                    if (heurScore >= 1 || hasRiskyHostSignal(details.url)) {
                        isPhish = true;
                        if (reasons.length === 0) reasons.push('ai-high-confidence');
                    } else {
                        reasons.push('ai-soft-pass');
                    }
                } else if (aiProb >= 0.85 && heurScore >= 2) {
                    // AI 高置信 + 中等启发式信号，拦截
                    isPhish = true;
                    if (reasons.length === 0) reasons.push('ai-rule-fusion');
                } else if (aiProb >= 0.60 && heurScore >= 1) {
                    // 对于软信号，这里可以改为 warn，目前为了不改变原逻辑，仍然保持 isPhish 判定为 false
                    // 但会记录 debug 日志
                    reasons.push('soft-warning');
                }

                console.debug(`🛡️ [Fusion] ${details.url} | AI: ${aiProb.toFixed(4)} | 规则: ${heurScore} | 拦截: ${isPhish}`);

                if (isPhish) {
                    blockedTabs.set(details.tabId, details.url);
                    chrome.tabs.update(details.tabId, { url: chrome.runtime.getURL(`warning.html?url=${encodeURIComponent(details.url)}&reasons=${encodeURIComponent(reasons.join(', '))}`) });
                }
            } catch (e) { }
        });
    }

    // ==========================================
    // 🛡️ AD-2: TDS (跳转链) 检测机制
    // ==========================================
    if (chrome.webNavigation && chrome.webNavigation.onCommitted) {
        chrome.webNavigation.onCommitted.addListener((d) => {
            if (d.frameId !== 0) return; // 仅关注主框架

            let reg = '';
            try {
                reg = getDomain(new URL(d.url).hostname, { allowPrivateDomains: true }) || '';
            } catch (e) {
                return;
            }
            if (!reg) return;

            const now = Date.now();
            const qualifiers = d.transitionQualifiers || [];
            const redirected = qualifiers.includes('server_redirect') || qualifiers.includes('client_redirect');

            const c = redirectChains.get(d.tabId);

            // 如果不是重定向，或者链断了（超过 15 秒），重置链
            if (!redirected || !c || now - c.t > 15000) {
                redirectChains.set(d.tabId, { hops: [reg], t: now });
                return;
            }

            // 如果是重定向，且当前域不在历史记录最后，则推入链
            if (c.hops[c.hops.length - 1] !== reg) {
                c.hops.push(reg);
            }
            c.t = now;

            // 跨注册域跳转 >= 4 次（即 A -> B -> C -> D，4个不同域名）
            const uniqueDomains = new Set(c.hops);
            if (uniqueDomains.size >= 4) {
                console.warn(`🚨 [TDS] 检测到疑似恶意跳转链 (Tab ${d.tabId}):`, [...uniqueDomains].join(' -> '));
                
                // 这里先只做告警。如果后续需要直接拦截，可以恢复下面这行：
                // chrome.tabs.update(d.tabId, { url: chrome.runtime.getURL('warning.html?type=tds') });
            }
        });

        // 标签页关闭时清理内存
        chrome.tabs.onRemoved.addListener((tabId) => {
            redirectChains.delete(tabId);
        });
    }

}
