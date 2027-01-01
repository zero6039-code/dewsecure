const MENU_MISSING = 'dewsecure-report-missing';
const MENU_FALSE_BLOCK = 'dewsecure-report-false-block';
let inited = false;
let chain = Promise.resolve();

function buildTexts(feedbackType) {
    const zh = (chrome.i18n.getUILanguage() || '').toLowerCase().startsWith('zh');
    return {
        title: feedbackType === 'missed'
            ? (zh ? '报告漏拦' : 'Report Missing')
            : (zh ? '报告误拦截' : 'False Block'),
        submit: zh ? '提交上报' : 'Submit',
        cancel: zh ? '取消' : 'Cancel',
        review: zh ? '审核通过后才会生效，本页不会改变' : 'Takes effect only after review; this page is not changed',
        element: zh ? '将上报的元素：' : 'Element to report: ',
        noElement: zh ? '没有识别到具体元素，将只上报本网站' : 'No element identified; only the site will be reported',
        thanks: chrome.i18n.getMessage('msg_thanks') || (zh ? '已提交，感谢反馈' : 'Submitted, thank you'),
        failed: chrome.i18n.getMessage('msg_failed') || (zh ? '提交失败' : 'Submit failed'),
        duplicate: chrome.i18n.getMessage('msg_duplicate') || (zh ? '您今天已上报过该站点。' : 'You have already reported this site today.'),
        cooldown: chrome.i18n.getMessage('msg_cooldown') || (zh ? '上报过于频繁，请稍后再试' : 'Too many reports, please try again later'),
        blocked: chrome.i18n.getMessage('msg_blocked_domain') || (zh ? '该域名受保护，无法上报拦截' : 'This domain is protected and cannot be reported')
    };
}

export function initContextMenus() {
    if (inited || !chrome?.contextMenus) return;
    inited = true;
    rebuildMenus();
    chrome.contextMenus.onClicked.addListener(onClicked);
    chrome.runtime.onInstalled.addListener(rebuildMenus);
    chrome.runtime.onStartup.addListener(rebuildMenus);
}

function rebuildMenus() {
    chain = chain.then(async () => {
        try { await chrome.contextMenus.removeAll(); } catch {}
        const make = (id, key, fallback) => chrome.contextMenus.create({
            id,
            title: chrome.i18n.getMessage(key) || fallback,
            contexts: ['all'],
            documentUrlPatterns: ['http://*/*', 'https://*/*']
        }, () => void chrome.runtime.lastError);
        make(MENU_MISSING, 'menu_report', 'Report Missing');
        make(MENU_FALSE_BLOCK, 'menu_false_block', 'False Block');
    }).catch(() => {});
    return chain;
}

function injectedConfirm(texts, feedbackType, domain, capture) {
    const id = '__dew_report_confirm__';
    const old = document.getElementById(id);
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = id;
    host.style.cssText = 'position:fixed;top:24px;right:24px;z-index:2147483647;';
    (document.body || document.documentElement).appendChild(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .box { width: 300px; background: #1e1e2e; color: #cdd6f4; border-radius: 12px; padding: 16px; font-family: system-ui,sans-serif; box-shadow: 0 8px 32px rgba(0,0,0,.45); border: 1px solid rgba(255,255,255,.15); }
        .t { font-weight: 700; color: #89b4fa; margin-bottom: 8px; font-size: 15px; }
        .d { font-size: 12px; color: #a6adc8; margin-bottom: 12px; word-break: break-all; }
        .row { display: flex; gap: 8px; justify-content: flex-end; }
        button { border: none; border-radius: 6px; padding: 8px 14px; font-weight: 700; cursor: pointer; font-size: 13px; }
        .ok { background: #89b4fa; color: #11111b; }
        .no { background: rgba(255,255,255,.1); color: #cdd6f4; }
        .msg { font-size: 12px; margin-top: 8px; }
        .el { font: 12px ui-monospace,monospace; color: #cdd6f4; margin-bottom: 10px; word-break: break-all; max-height: 64px; overflow: auto; }
        .note { font-size: 12px; color: #a6adc8; margin-bottom: 12px; }
      </style>
      <div class="box">
        <div class="t"></div>
        <div class="d"></div>
        <div class="el"></div>
        <div class="note"></div>
        <div class="row">
          <button class="no"></button>
          <button class="ok"></button>
        </div>
        <div class="msg"></div>
      </div>`;
    const box = shadow.querySelector('.box');
    box.querySelector('.t').textContent = texts.title;
    const path = location.pathname;
    box.querySelector('.d').textContent = capture ? domain + path.slice(0, 80) : domain;
    const selector = capture?.selector || null;
    box.querySelector('.el').textContent = !capture ? '' : selector ? texts.element + selector : texts.noElement;
    box.querySelector('.note').textContent = capture ? texts.review : '';
    const noBtn = box.querySelector('.no');
    const okBtn = box.querySelector('.ok');
    const msg = box.querySelector('.msg');
    noBtn.textContent = texts.cancel;
    okBtn.textContent = texts.submit;
    noBtn.onclick = () => host.remove();
    okBtn.onclick = (event) => {
        if (!event.isTrusted) return; // 页面脚本不能代替用户提交
        okBtn.disabled = true;
        chrome.runtime.sendMessage({ type: 'REPORT_CONFIRMED', feedbackType, domain, path,
            selector, adHost: capture?.adHost || null }, (res) => {
            if (chrome.runtime.lastError || !res) {
                msg.textContent = texts.failed;
                msg.style.color = '#f38ba8';
                okBtn.disabled = false;
                return;
            }
            if (res.ok) {
                msg.textContent = texts.thanks;
                msg.style.color = '#a6e3a1';
                setTimeout(() => host.remove(), 1200);
                return;
            }
            const err = res.error || '';
            if (res.status === 409 || err === 'duplicate') {
                msg.textContent = texts.duplicate;
            } else if (res.status === 429) {
                msg.textContent = texts.cooldown;
            } else if (err === 'Blocked target domain') {
                msg.textContent = texts.blocked;
            } else {
                msg.textContent = texts.failed + (err ? `: ${err}` : '');
            }
            msg.style.color = '#f38ba8';
            okBtn.disabled = false;
        });
    };
}

const hostOf = (raw) => { try { const u = new URL(raw); return /^https?:$/.test(u.protocol) ? u.hostname : ''; } catch { return ''; } };

async function captureTarget(info, tab, pageHost) {
    const frameHost = info.frameId ? hostOf(info.frameUrl) : '';
    let capture = { selector: null, adHost: null };
    // 广告框里右键：在顶层页面定位整个 iframe；空白框等无法定位的回退为只报网站
    if (!info.frameId || frameHost) {
        try {
            capture = await chrome.tabs.sendMessage(tab.id,
                { type: 'DEW_CAPTURE_TARGET', ...(frameHost ? { frameHost } : {}) }, { frameId: 0 }) || capture;
        } catch { /* 页面在扩展安装前打开，没有内容脚本 */ }
    }
    const fromMenu = [frameHost, hostOf(info.linkUrl), hostOf(info.srcUrl)].find((h) => h && h !== pageHost);
    return { selector: capture.selector, adHost: capture.adHost || fromMenu || null };
}

async function onClicked(info, tab) {
    if (!tab?.id) return;
    const url = info.pageUrl || tab.url || '';
    if (!/^https?:\/\//i.test(url)) return;
    const domain = hostOf(url);
    if (!domain) return;
    const feedbackType = info.menuItemId === MENU_MISSING ? 'missed'
        : info.menuItemId === MENU_FALSE_BLOCK ? 'false_block' : null;
    if (!feedbackType) return;
    const capture = feedbackType === 'missed' ? await captureTarget(info, tab, domain) : null;
    try {
        // 确认框固定放在顶层页面：放进广告框里会小到看不见
        await chrome.scripting.executeScript({
            target: { tabId: tab.id, frameIds: [0] },
            func: injectedConfirm,
            args: [buildTexts(feedbackType), feedbackType, domain, capture]
        });
    } catch (e) {
        console.warn('[DewSecure] 注入确认框失败:', e);
    }
}
