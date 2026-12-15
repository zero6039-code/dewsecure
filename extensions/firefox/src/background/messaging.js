// ==========================================
// 💬 消息分发：onMessage（内部）
// C1 修复：消息分发策略表
// ==========================================
import { runAICheck } from './ai.js';
import { handleMessage } from './messageHandler.js';
import { forceDownloadUrls } from './state.js';
import { updateThreatIntel } from './threatIntel.js';
import { checkAndUpdateModel } from '../modelManager.js';
const MESSAGE_POLICY = {
    'THIRD_PARTY_HOSTS': ['contentScript', 'extensionPage'],
    'CHECK_URL_AI': ['contentScript', 'extensionPage'],
    'DOM_AD_HIDDEN': ['contentScript', 'extensionPage'],
    'GET_SETTINGS': ['contentScript', 'extensionPage'],
    'MODEL_UPDATED': ['extensionPage'],
    'FORCE_DOWNLOAD': ['extensionPage'],
    'FETCH_IMAGE_FOR_QR': ['contentScript', 'extensionPage'],
    // 🛡️ 显式声明核心管理消息，防止策略误判
    'REMOVE_TEMP_WHITELIST': ['extensionPage'],
    'ADD_TEMP_WHITELIST': ['extensionPage'],
    'GET_STATS': ['extensionPage'],
    'GET_LOGS': ['extensionPage'],
    'REPORT_FEEDBACK': ['extensionPage'],
    'UPDATE_SETTING_KEY': ['extensionPage'],
    'UPDATE_SETTINGS': ['extensionPage'],
    'ADD_WHITELIST': ['extensionPage'],
    'REMOVE_WHITELIST': ['extensionPage'],
};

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
            // --- 1. AI 异步处理 ---
            case 'FETCH_IMAGE_FOR_QR':
            (async () => {
                const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|10\..*|127\..*|169\.254\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*)$/i;
                const MAX_IMG = 3 * 1024 * 1024;
                const ALLOWED_IMG_TYPE = /^image\/(png|jpeg|gif|webp)$/;
                const toBase64 = (buf) => {
                    const b = new Uint8Array(buf);
                    let s = '';
                    for (let i = 0; i < b.length; i += 0x8000) {
                        s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
                    }
                    return btoa(s);
                };
                try {
                    let u;
                    try { u = new URL(message.url); }
                    catch { return sendResponse({ ok: false, error: 'bad_url' }); }
                    if (!/^https?:$/.test(u.protocol) || PRIVATE_HOST.test(u.hostname)) {
                        return sendResponse({ ok: false, error: 'blocked_target' });
                    }
                    const res = await fetch(u, {
                        credentials: 'omit',
                        cache: 'force-cache',
                        signal: AbortSignal.timeout(5000)
                    });
                    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
                    if (!ALLOWED_IMG_TYPE.test(type)) {
                        return sendResponse({ ok: false, error: 'bad_type' });
                    }
                    const lenHdr = Number(res.headers.get('content-length')) || 0;
                    if (lenHdr > MAX_IMG) {
                        return sendResponse({ ok: false, error: 'too_large' });
                    }
                    const buf = await res.arrayBuffer();
                    if (buf.byteLength > MAX_IMG) {
                        return sendResponse({ ok: false, error: 'too_large' });
                    }
                    sendResponse({ ok: true, dataUrl: `data:${type};base64,${toBase64(buf)}` });
                } catch (e) {
                    console.warn('❌ [DewSecure] 后台代理下载图片失败:', e);
                    sendResponse({ ok: false, error: e.message });
                }
            })();
            return true; // 异步保持通道开启

        case 'THIRD_PARTY_HOSTS':
                if (!sender.tab) return false;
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
                    const hosts = Array.isArray(message.hosts) ? message.hosts : [];
                    import('./ai.js').then(({ runAICheck, recordHostRef }) => {
                        // 🛡️ 并发触发（addAiBlock 内 withLock 串行，不会产生 ID 竞态）
                        Promise.all(hosts.map(host => {
                            recordHostRef(host, sourceHost); // 📊 按来源站点去重
                            return runAICheck(host, sender.tab.id, true).catch(() => {});
                        })).then(() => sendResponse({ ok: true }));
                    }).catch(() => sendResponse({ ok: false }));
                });
                return true; // 异步，保持信道

            case 'CHECK_URL_AI':
                runAICheck(message.url, sender?.tab?.id);
                sendResponse({ ok: true });
                return false; // 同步结束，无需 hold

            // --- 2. 登录/模型状态同步 ---
            case 'MODEL_UPDATED':
                import('./ai.js').then(m => m.invalidateAIModelCache()).catch(() => {});
                sendResponse({ ok: true });
                return false;

            case 'FORCE_DOWNLOAD':
                // 🛡️ C1 修复：绝对不允许直接添加，必须匹配之前的拦截记录（一次性令牌）
                if (message.url && forceDownloadUrls.has(message.url)) {
                    forceDownloadUrls.delete(message.url); // 用后即焚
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
