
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
    console.log('[BYOK] 收到保存请求:', msg.rules, '来自站点:', msg.host);
    return { ok: true };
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
