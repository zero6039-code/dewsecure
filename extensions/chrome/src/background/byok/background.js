
const MENU_MISSING = 'dewsecure-byok-missing';
const MENU_FALSE_BLOCK = 'dewsecure-byok-false-block';
let initialized = false;

function isHttpPage(info, tab) {
  const url = (info && info.pageUrl) || (tab && tab.url) || '';
  return /^https?:\/\//i.test(url);
}

async function rebuildMenus() {
  try { await chrome.contextMenus.removeAll(); } catch (e) {}
  chrome.contextMenus.create({
    id: MENU_MISSING,
    title: chrome.i18n.getMessage('menu_report'),
    contexts: ['all'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  }, () => void chrome.runtime.lastError);
  chrome.contextMenus.create({
    id: MENU_FALSE_BLOCK,
    title: chrome.i18n.getMessage('menu_false_block'),
    contexts: ['all'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  }, () => void chrome.runtime.lastError);
}

// 这个函数会被 messaging.js 调用
export async function handleByokMessage(msg, sender) {
  if (msg.type === 'BYOK_SAVE') {
    try {
      // 延迟引入避免循环依赖
      const { getInstallationId } = await import('../../anonymousDevice.js');
      const anonymous_id = await getInstallationId();

      const body = { ...msg.payload, anonymous_id };

      const res = await fetch('https://uvbaioqqjqseapcancvi.supabase.co/functions/v1/submit-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify(body)
      });

      if (res.ok) return { ok: true };
      
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err.error || res.statusText };
    } catch (e) {
      console.error('[BYOK] 上报请求失败:', e);
      return { ok: false, error: e.message || 'Network error' };
    }
  }
  return { ok: false, error: 'Unknown BYOK message type' };
}


function onClicked(info, tab) {
  if (!tab.id) return;
  if (info.menuItemId === MENU_MISSING) {
    chrome.tabs.sendMessage(tab.id, { type: 'BYOK_TRIGGER', mode: 'missing' }, () => void chrome.runtime.lastError);
  } else if (info.menuItemId === MENU_FALSE_BLOCK) {
    chrome.tabs.sendMessage(tab.id, { type: 'BYOK_TRIGGER', mode: 'false_block' }, () => void chrome.runtime.lastError);
  }
}

export function initByok() {
  if (initialized) return;
  initialized = true;
  if (!chrome || !chrome.contextMenus) return;
  
  rebuildMenus();
  chrome.contextMenus.onClicked.addListener(onClicked);
}
