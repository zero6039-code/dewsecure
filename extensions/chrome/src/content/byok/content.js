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

async function handleAnalyze(el, sendResponse) {
  let snap;
  try {
    snap = snapshotElement(el);
  } catch (e) {
    sendResponse({ ok: false, error: String(e) });
    return;
  }

  // 显示加载中的占位
  showPanel({ analysis: { ok: false, error: 'AI 分析中，请稍候...' }, onClose: removePanel });

  chrome.runtime.sendMessage({ type: 'BYOK_ANALYZE', snapshot: snap }, (res) => {
    if (chrome.runtime.lastError || !res) {
      showPanel({ analysis: { ok: false, error: '通信失败或后台未响应' }, onClose: removePanel });
      return;
    }
    if (res && res.ok === false) {
      showPanel({ analysis: res, onClose: removePanel });
      return;
    }

    // 成功拿到 LLM 结果
    showPanel({
      snapshot: snap,
      analysis: res.data,
      onClose: removePanel,
      onSave: (rules) => {
        // 提取 hide 规则，尝试在页面上预览
        const selectors = rules.filter(r => r.type === 'hide').map(r => r.selector);
        if (selectors.length > 0) {
          const check = verifyHideRules(document, selectors);
          if (!check.ok) {
            alert('预览失败，规则可能误伤正文: ' + check.reasons.join(', '));
            return;
          }
          // 预览成功，实际保存交给后台
          chrome.runtime.sendMessage({ type: 'BYOK_SAVE', rules, host: window.location.hostname });
          check.undo(); // 撤销预览样式，等待 DNR 持久化
          removePanel();
          alert('已保存为本地规则（仅本站生效）');
        } else {
          chrome.runtime.sendMessage({ type: 'BYOK_SAVE', rules, host: window.location.hostname });
          removePanel();
          alert('已保存网络规则');
        }
      }
    });
  });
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
      if (msg.mode === 'ai') {
        sendResponse({ ok: true, msg: 'started' });
        handleAnalyze(el, () => {});
      } else {
        // manual 模式暂未实现，直接提示
        alert('手动报告功能开发中...');
        sendResponse({ ok: false, error: 'not_implemented' });
      }
    }
  });
}
