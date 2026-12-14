import { snapshotElement } from './elementContext.js';
import { showPanel, removePanel, showToast } from './ui.js';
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
        showToast(chrome.i18n.getMessage('msg_submit_frequent') || 'Too frequent! Please wait a minute.');
        return;
      }
      
      const type = mode === 'missing' ? 'missed' : 'false_block';
      let report_shape = {};
      if (type === 'missed') {
         const t = snap.target || {};
         let selector = t.tag || 'div';
         let hasDistinct = false;
         
         if (t.attrs && t.attrs.id) {
             selector += '#' + t.attrs.id;
             hasDistinct = true;
         } else if (t.classes && t.classes.length > 0) {
             selector += '.' + t.classes[0];
             hasDistinct = true;
         }
         
         const broad = ['html','body','*','head','img','video','iframe','a','div','span','picture','script','p','h1','h2','h3','ul','li'];
         if (!hasDistinct || broad.includes(selector.toLowerCase())) {
             let parentAdded = false;
             if (snap.ancestors && snap.ancestors.length > 0) {
                 for (const p of snap.ancestors) {
                     let pSel = p.tag || 'div';
                     if (p.attrs && p.attrs.id) pSel += '#' + p.attrs.id;
                     else if (p.classes && p.classes.length > 0) pSel += '.' + p.classes[0];
                     
                     if (!broad.includes(pSel.toLowerCase())) {
                         selector = pSel + ' ' + selector;
                         parentAdded = true;
                         break;
                     }
                 }
             }
             if (!parentAdded) {
                 selector += '[data-dew-reported="true"]';
             }
         }
         report_shape = { rules: [{ type: 'hide', selector }] };
      } else {
         report_shape = { symptoms: ['missing_content'] };
      }

      const payload = {
        v: 2,
        userConfirmed: true,
        domain: window.location.hostname,
        type,
        report_shape
      };

      // 改为发给后台去发送请求，规避页面 CSP 拦截
      chrome.runtime.sendMessage({ type: 'BYOK_SAVE', payload }, (res) => {
         if (chrome.runtime.lastError) {
             alert('后台通信失败: ' + chrome.runtime.lastError.message);
             return;
         }
         if (res && res.ok) {
             localStorage.setItem('dew_last_report_time', now.toString());
             removePanel();
             showToast(chrome.i18n.getMessage('msg_submit_success') || 'Report submitted successfully. Thank you!');
         } else {
             if (res?.error === 'duplicate') {
                 showToast(chrome.i18n.getMessage('msg_duplicate') || 'Already reported today.');
             } else {
                 showToast((chrome.i18n.getMessage('msg_submit_fail') || 'Submit failed: ') + (res?.error || 'Unknown error'));
             }
         }
      });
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
