import { snapshotElement } from './elementContext.js';
import { showPanel, removePanel } from './ui.js';
import { verifyHideRules } from './verify.js';

let initialized = false;
let lastContextTarget = null;

function isBlockedHost() {
  const h = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
  return h === 'dewsecure.com' || h.endsWith('.dewsecure.com') || h === 'localhost' || h === '127.0.0.1';
}

function recordTarget(e) {
  const t = e && e.target;
  if (t && t.nodeType === 1) lastContextTarget = t;
}

async function handleAnalyze(el, mode, sendResponse) {
  let snap;
  try {
    snap = snapshotElement(el);
  } catch (e) {
    sendResponse({ ok: false, error: String(e) });
    return;
  }

  // 取证成功，控制台打印格式化的证据
  console.log(`[DewSecure] 取证成功 (模式: ${mode}):`, snap);

  // 弹出 UI 面板展示取证内容
  showPanel({
    snapshot: snap,
    mode: mode,
    onClose: removePanel,
    onSave: () => {
      const now = Date.now();
      const lastReport = parseInt(localStorage.getItem('dew_last_report_time') || '0', 10);
      if (now - lastReport < 60000) {
        alert('Too frequent! Please wait a minute before submitting again.');
        return;
      }
      localStorage.setItem('dew_last_report_time', now.toString());

      // TODO: 接入真实后端 API
      console.log('已触发上报通道，携带快照:', snap);
      removePanel();
      alert('取证数据已捕获 (等待接入上报接口)');
    }
  });
  
  sendResponse({ ok: true, data: snap });
}

export function init() {
  if (initialized) return;
  initialized = true;
  if (isBlockedHost()) return;

  document.addEventListener('contextmenu', recordTarget, { capture: true, passive: true });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'BYOK_TRIGGER') {
      const el = lastContextTarget;
      if (!el || !el.isConnected) {
        sendResponse({ ok: false, error: 'no_target' });
        return;
      }
      // 根据传入的 mode ('missing' 或 'false_block') 执行取证
      handleAnalyze(el, msg.mode, sendResponse);
      return true; // 保持异步消息通道
    }
  });
}
