// ==========================================
// 💬 消息分发：onMessage（内部）
// C1 修复：消息分发策略表
// ==========================================
import { runAICheck } from './ai.js';
import { handleMessage } from './messageHandler.js';
import { handleReportFeedback } from './handlers/telemetry.js';
import { consumeForce } from './state.js';
import { updateThreatIntel } from './threatIntel.js';
import { checkAndUpdateModel } from '../modelManager.js';
import { getDomain } from 'tldts';
const MESSAGE_POLICY = {
    'THIRD_PARTY_HOSTS': ['contentScript', 'extensionPage'],
    'CHECK_URL_AI': ['contentScript', 'extensionPage'],
    'DOM_AD_HIDDEN': ['contentScript', 'extensionPage'],
    'GET_SETTINGS': ['contentScript', 'extensionPage'],
  'GET_I18N_DICT': ['contentScript', 'extensionPage'], // 🔧 C1 补齐：content script 需要多语言字典
    'MODEL_UPDATED': ['extensionPage'],
    'FORCE_DOWNLOAD': ['extensionPage'],
    'FETCH_IMAGE_FOR_QR': ['contentScript', 'extensionPage'],
    // 🛡️ 显式声明核心管理消息，防止策略误判
    'REMOVE_TEMP_WHITELIST': ['extensionPage'],
    'ADD_TEMP_WHITELIST': ['extensionPage'],
    'GET_STATS': ['extensionPage'],
    'GET_LOGS': ['extensionPage'],
    'REPORT_FEEDBACK': ['extensionPage'],
    'REPORT_CONFIRMED': ['contentScript'],
    'UPDATE_SETTING_KEY': ['extensionPage'],
    'UPDATE_SETTINGS': ['extensionPage'],
    'ADD_WHITELIST': ['extensionPage'],
    'REMOVE_WHITELIST': ['extensionPage'],
    'CHECK_UPDATE': ['extensionPage'],
  'PAGE_FACTS': ['contentScript'], // 🔒 仅内容脚本可上报页面事实
  'GET_CMP_RULES': ['contentScript', 'extensionPage'],
  'GET_YT_OTA': ['contentScript', 'extensionPage'],
  'YT_DIAG_WRITE': ['contentScript'],
};


function sanitizeFacts(x, tabHost) {
    if (!x || typeof x !== 'object' || x.host !== tabHost) return null;
    const arr = (a, n) => (Array.isArray(a) ? a.filter(s => typeof s === 'string' && s.length < 254).slice(0, n) : []);
    const num = (v) => (Number.isFinite(v) ? v : 0);
    return {
        host: tabHost,
        hasPw: !!x.hasPw, hasOtp: !!x.hasOtp, hasCard: !!x.hasCard, hasSeed: !!x.hasSeed,
        formHosts: arr(x.formHosts, 5), formDataUrl: !!x.formDataUrl,
        claimText: typeof x.claimText === 'string' ? x.claimText.slice(0, 300) : '',
        iconHosts: arr(x.iconHosts, 3), imgHosts: arr(x.imgHosts, 12),
        linkCount: num(x.linkCount), deadLinkRatio: num(x.deadLinkRatio), sameHostLinkRatio: num(x.sameHostLinkRatio),
        inlineScriptBytes: num(x.inlineScriptBytes), obfuscated: !!x.obfuscated
    };
}

function isExtensionPage(sender) {
    if (!sender) return false;
    // 允许来自 Service Worker 控制台自身的消息（没有 url）
    if (sender.id === chrome.runtime.id && !sender.url) return true;
    const extUrl = chrome.runtime.getURL('');
    return !!(sender.url && sender.url.startsWith(extUrl));
}

function isContentScript(sender) {
    if (!sender) return false;
    return sender.id === chrome.runtime.id && !isExtensionPage(sender);
}

export function initMessaging() {
    // 🚀 性能优化：合并消息分发，消除多个监听器竞争和无效的 return true
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        // 🛡️ C1 修复：统一前置策略校验
        const allowedSenders = MESSAGE_POLICY[message.type];
        if (allowedSenders) {
            const senderType = isExtensionPage(sender) ? 'extensionPage' : (isContentScript(sender) ? 'contentScript' : 'unknown');
            if (!allowedSenders.includes(senderType)) {
                console.warn(`❌ [拦截] ${message.type} 拒绝来自 ${senderType} 的调用`);
                sendResponse({ error: 'Unauthorized sender for this message type' });
                return false;
            }
        } else {
            // 未在策略表中的消息，默认只允许扩展内部页面（如 GET_LOGS, UPDATE_SETTINGS）
            if (!isExtensionPage(sender)) {
                console.warn(`❌ [拦截] 未授权消息类型 ${message.type} 拒绝来自非扩展页面的调用`);
                sendResponse({ error: 'Privileged sender required' });
                return false;
            }
        }

        switch (message.type) {
        case 'REPORT_CONFIRMED': {
            (async () => {
                const rawUrl = sender?.url || sender?.tab?.url || '';
                let host = '';
                try { host = new URL(rawUrl).hostname; } catch {}
                if (!host || (message.domain && host !== message.domain)) {
                    sendResponse({ ok: false, error: 'Domain mismatch' });
                    return;
                }
                const r = await handleReportFeedback({
                    feedbackType: message.feedbackType, domain: host,
                    selector: message.selector, adHost: message.adHost, path: message.path
                });
                sendResponse(r);
            })();
            return true;
        }
        
            // --- 1. AI 异步处理 ---
            case 'FETCH_IMAGE_FOR_QR':
            (async () => {
                try {
                    // 🔒 仅公网 http(s) 图片、限 2MB、不带凭据，避免页面借后台身份探测内网
                    const u = new URL(message.url);
                    const h = u.hostname.replace(/\.+$/, '');
                    if (!/^https?:$/.test(u.protocol) || !h.includes('.') || h.startsWith('[') ||
                        /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) ||
                        /\.(local|internal|home\.arpa|localhost)$/.test(h)) throw new Error('blocked url');
                    const res = await fetch(u.href, { credentials: 'omit', redirect: 'error' });
                    if (!/^image\//.test(res.headers.get('content-type') || '') ||
                        Number(res.headers.get('content-length') || 0) > 2e6) throw new Error('not a small image');
                    const blob = await res.blob();
                    if (blob.size > 2e6) throw new Error('image too large');
                    const buffer = await blob.arrayBuffer();
                    
                    // 🛡️ 核心修复：Service Worker 中无 FileReader，使用 btoa 手动编码
                    const bytes = new Uint8Array(buffer);
                    let binary = '';
                    const len = bytes.byteLength;
                    for (let i = 0; i < len; i++) {
                        binary += String.fromCharCode(bytes[i]);
                    }
                    const base64 = btoa(binary);
                    const dataUrl = `data:${blob.type || 'image/png'};base64,${base64}`;
                    
                    sendResponse({ ok: true, dataUrl });
                } catch (e) {
                    console.warn('❌ [DewSecure] 后台代理下载图片失败:', e);
                    sendResponse({ ok: false, error: e.message });
                }
            })();
            return true; // 异步保持通道开启

        case 'THIRD_PARTY_HOSTS':
                if (!sender.tab) { sendResponse({ ok: false, error: 'no_tab' }); return false; }
                chrome.storage.local.get('dewsecure_settings').then(res => {
                    const settings = res.dewsecure_settings || {};
                    if (settings.aiFourEnabled === false || settings.aiEnabled === false) {
                        sendResponse({ ok: true });
                        return;
                    }
                    let sourceHost = '';
                    try {
                        if (sender.tab.url) sourceHost = new URL(sender.tab.url).hostname;
                        else if (sender.url) sourceHost = new URL(sender.url).hostname;
                    } catch (_) {}
                    const HOST_RE = /^[a-z0-9.-]{1,253}$/i;
                    const srcReg = sourceHost ? getDomain(sourceHost, { allowPrivateDomains: true }) : null;
                    const hosts = (Array.isArray(message.hosts) ? message.hosts : [])
                        .filter(h => typeof h === 'string' && HOST_RE.test(h))
                        .filter(h => {
                            const hReg = getDomain(h, { allowPrivateDomains: true });
                            if (!srcReg || !hReg) return h !== sourceHost;
                            return hReg !== srcReg;
                        })
                        .slice(0, 40);
                    if (hosts.length === 0) { sendResponse({ ok: true }); return; }
                    import('./ai.js').then(({ runAICheck, recordHostRef }) => {
                        // 🛡️ 并发触发（addAiBlock 内 withLock 串行，不会产生 ID 竞态）
                        Promise.all(hosts.map(host => {
                            recordHostRef(host, sourceHost); // 📊 按来源站点去重
                            return runAICheck(host, sender.tab.id, true).catch(() => {});
                        })).then(() => sendResponse({ ok: true }));
                    }).catch(() => sendResponse({ ok: false }));
                });
                return true; // 异步，保持信道

            // --- 2. 登录/模型状态同步 ---
            case 'MODEL_UPDATED':
                import('./ai.js').then(m => m.invalidateAIModelCache()).catch(() => {});
                sendResponse({ ok: true });
                return false;


            case 'PAGE_FACTS':
                (async () => {
                    try {
                        const tab = sender.tab;
                        if (!tab || sender.frameId !== 0) return sendResponse({ warn: false });
                        let tabHost = '';
                        try { tabHost = new URL(tab.url).hostname.toLowerCase(); } catch {}
                        const f = sanitizeFacts(message.facts, tabHost);
                        if (!f) return sendResponse({ warn: false });
                        const { dewsecure_settings: st = {} } = await chrome.storage.local.get('dewsecure_settings');
                        const allowed = [...(st.whitelist || []), ...(st.tempWhitelist || [])]
                            .some((d) => tabHost === d || tabHost.endsWith('.' + d));
                        if (st.phishingEnabled === false || allowed) return sendResponse({ warn: false });
                        const key = 'pu_' + tab.id;
                        const prior = (await chrome.storage.session.get(key))[key];
                        const { fuse } = await import('./phishFusion.js');
                        sendResponse(fuse(f, prior && prior.host === f.host ? prior : null));
                    } catch { sendResponse({ warn: false }); }
                })();
                return true;

            case 'CHECK_UPDATE':
                checkAndUpdateModel().then(res => sendResponse(res)).catch(() => sendResponse({ updated: false }));
                return true;

            case 'FORCE_DOWNLOAD':
                // 🛡️ C1 修复：绝对不允许直接添加，必须匹配之前的拦截记录（一次性令牌）
                if (message.url && consumeForce(message.url)) {
                    chrome.downloads.download({
                        url: message.url,
                        filename: message.filename,
                        conflictAction: 'uniquify'
                    }).catch(e => {
                        console.warn('[DewSecure] 强制下载失败:', e);
                    });
                    sendResponse({ ok: true });
                } else {
                    console.warn('❌ [Security] 拦截越权下载请求，缺少有效令牌:', message.url);
                    sendResponse({ ok: false, error: 'Invalid download token' });
                }
                return false;

            case 'DEW_REMOVE_CSS':
                if (!sender.tab) { sendResponse({ ok: false }); return false; }
                chrome.scripting.removeCSS({ target: { tabId: sender.tab.id, allFrames: true }, files: ['src/css/ads.css', 'src/css/cookie.css'] })
                    .then(() => sendResponse({ ok: true }))
                    .catch(() => sendResponse({ ok: false }));
                return true;

            // --- 3. 其余核心业务全部交由 handleMessage 处理 ---
            default:
                handleMessage(message, sender).then(sendResponse).catch((e) => {
                    console.error('❌ [handleMessage 异常]', e);
                    sendResponse({ ok: false, error: e?.message || String(e) });
                });
                return true; // handleMessage 是异步 Promise
        }
    });
}
