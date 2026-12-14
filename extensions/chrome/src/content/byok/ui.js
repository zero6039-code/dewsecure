// ==========================================
//  BYOK 面板 UI (Shadow DOM + 毛玻璃 + 内置 i18n)
// ==========================================

let panelEl = null;


export function removePanel() {
  const host = document.getElementById('__dew_byok_host');
  if (host) host.remove();
}


// 简易内置多语言字典 (基于浏览器语言自动匹配)
const isZh = (navigator.language || '').toLowerCase().startsWith('zh');
const T = isZh ? {
  title: 'DewSecure AI 漏拦修复',
  fail: '分析失败',
  ad_missed: '✅ 发现漏拦广告',
  not_ad: 'ℹ️ 未发现明显漏拦',
  save: '保存本地并预览',
  cancel: '关闭',
  hide: '隐藏: ',
  block: '拦截: '
} : {
  title: 'DewSecure AI Ad Fixer',
  fail: 'Analysis Failed',
  ad_missed: '✅ Ad Found',
  not_ad: 'ℹ️ No obvious ad',
  save: 'Save & Preview',
  cancel: 'Close',
  hide: 'Hide: ',
  block: 'Block: '
};



export function showPanel({ snapshot, mode, onSave, onClose }) {
  removePanel();

  const host = document.createElement('div');
  host.id = '__dew_byok_host';
  host.style.cssText = 'position:fixed;top:20px;right:20px;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    .panel {
      width: 320px;
      background: rgba(30, 30, 46, 0.65);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      color: #cdd6f4;
      border-radius: 12px;
      padding: 16px;
      font-family: system-ui, -apple-system, sans-serif;
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
    }
    .title { font-weight: 700; margin-bottom: 12px; font-size: 15px; color: #89b4fa; }
    .info { font-size: 12px; margin-bottom: 8px; line-height: 1.5; color: #a6adc8; }
    .info b { color: #cdd6f4; }
    .success { color: #a6e3a1; font-size: 12px; margin-bottom: 12px; }
    .btn-row { display: flex; gap: 8px; margin-top: 16px; }
    .btn {
      flex: 1; padding: 8px 0; border-radius: 6px; border: none; cursor: pointer;
      font-weight: 600; font-size: 12px; transition: all 0.2s ease;
    }
    .btn-cancel { background: rgba(69, 71, 90, 0.8); color: #cdd6f4; }
    .btn-cancel:hover { background: rgba(88, 91, 112, 0.9); }
    .btn-save { background: #89b4fa; color: #11111b; }
    .btn-save:hover { background: #b4befe; box-shadow: 0 0 8px rgba(137, 180, 250, 0.5); }
  `;
  shadow.appendChild(style);

  const tMissing = chrome.i18n.getMessage('ui_missing_title') || 'Missing Ad';
  const tFalse = chrome.i18n.getMessage('ui_false_title') || 'False Block';
  const tHost = chrome.i18n.getMessage('ui_target_host') || 'Target Host';
  const tThird = chrome.i18n.getMessage('ui_third_party') || '3rd-Party Domains';
  const tDepth = chrome.i18n.getMessage('ui_dom_depth') || 'DOM Depth';
  const tSuccess = chrome.i18n.getMessage('ui_success') || 'Data extracted successfully';
  const tCancel = chrome.i18n.getMessage('ui_btn_cancel') || 'Cancel';
  const tReport = chrome.i18n.getMessage('ui_btn_report') || 'Confirm Report';

  const titleText = mode === 'missing' ? tMissing : tFalse;

  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.innerHTML = `
    <div class="title">DewSecure - ${titleText}</div>
    <div class="info"><b>${tHost}:</b> ${snapshot.pageHost}</div>
    <div class="info"><b>${tThird}:</b> ${snapshot.thirdPartyHosts.length}</div>
    <div class="info"><b>${tDepth}:</b> ${snapshot.ancestors.length}</div>
    <div class="success">✅ ${tSuccess}</div>
    <div class="btn-row">
      <button class="btn btn-cancel" id="dew-cancel">${tCancel}</button>
      <button class="btn btn-save" id="dew-save">${tReport}</button>
    </div>
  `;
  shadow.appendChild(panel);
  try {
    const root = document.documentElement || document.body;
    root.appendChild(host);
  } catch (e) {
    console.error('[DewSecure] 挂载面板失败:', e);
  }

  shadow.getElementById('dew-cancel').onclick = onClose;
  shadow.getElementById('dew-save').onclick = () => onSave(snapshot);
}




export function showToast(message) {
  const oldHost = document.getElementById('__dew_toast_host');
  if (oldHost) oldHost.remove();

  const host = document.createElement('div');
  host.id = '__dew_toast_host';
  host.style.cssText = 'position:fixed;top:20px;right:20px;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    .toast {
      background: rgba(30, 30, 46, 0.75);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      color: #cdd6f4; padding: 12px 24px; border-radius: 30px;
      font-family: system-ui, sans-serif; font-size: 13px; font-weight: 500;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4); border: 1px solid rgba(255,255,255,0.1);
      animation: slideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1);
    }
    @keyframes slideUp { from { opacity: 0; transform: translateX(20px); } to { opacity: 1; transform: translateX(0); } }
  `;
  shadow.appendChild(style);

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  shadow.appendChild(toast);
  try {
    const root = document.documentElement || document.body;
    root.appendChild(host);
  } catch (e) {
    console.error('[DewSecure] 挂载面板失败:', e);
  }

  setTimeout(() => { if (host.isConnected) host.remove(); }, 3000);
}
