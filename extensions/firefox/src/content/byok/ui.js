// ==========================================
//  BYOK 面板 UI (Shadow DOM + 毛玻璃 + 内置 i18n)
// ==========================================

let panelEl = null;

export function removePanel() {
  if (panelEl) {
    panelEl.remove();
    panelEl = null;
  }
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

export function showPanel({ snapshot, analysis, onSave, onClose, onError }) {
  removePanel();
  
  const host = document.createElement('div');
  host.id = '__dew_byok_host';
  host.style.cssText = 'position:fixed;top:20px;right:20px;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    .panel { 
      width: 320px; 
      background: rgba(30, 30, 46, 0.75); 
      backdrop-filter: blur(16px); 
      -webkit-backdrop-filter: blur(16px);
      color: #cdd6f4; 
      font-family: system-ui, -apple-system, sans-serif; 
      border-radius: 12px; 
      box-shadow: 0 8px 32px 0 rgba(0, 0, 0, 0.4); 
      border: 1px solid rgba(255, 255, 255, 0.15); 
      padding: 16px; 
      font-size: 14px; 
    }
    .title { font-weight: bold; margin-bottom: 8px; font-size: 15px; color: #89b4fa; display: flex; justify-content: space-between; }
    .verdict { margin-bottom: 12px; font-weight: 500; }
    .explain { color: #a6adc8; font-size: 12px; margin-bottom: 12px; line-height: 1.4; }
    .rules { margin-bottom: 16px; }
    .rule { 
      background: rgba(0, 0, 0, 0.25); 
      padding: 8px; 
      border-radius: 6px; 
      margin-bottom: 6px; 
      font-family: ui-monospace, monospace; 
      font-size: 12px; 
      word-break: break-all; 
      border: 1px solid rgba(255, 255, 255, 0.05);
    }
    .btn { 
      background: #89b4fa; 
      color: #11111b; 
      border: none; 
      padding: 8px 14px; 
      border-radius: 6px; 
      cursor: pointer; 
      font-weight: bold; 
      margin-right: 8px; 
      transition: all 0.2s;
    }
    .btn:hover { background: #b4befe; transform: scale(0.98); }
    .btn:disabled { background: #45475a; color: #a6adc8; cursor: not-allowed; }
    .btn-cancel { background: rgba(255, 255, 255, 0.1); color: #cdd6f4; border: 1px solid rgba(255,255,255,0.2); }
    .btn-cancel:hover { background: rgba(255, 255, 255, 0.2); }
    .error { color: #f38ba8; margin-bottom: 12px; font-weight: 500; }
  `;
  shadow.appendChild(style);

  const panel = document.createElement('div');
  panel.className = 'panel';

  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = T.title;
  panel.appendChild(title);

  if (analysis.ok === false) {
    const err = document.createElement('div');
    err.className = 'error';
    err.textContent = `${T.fail}: ${analysis.error || 'Unknown'}`;
    panel.appendChild(err);
    
    const btnCancel = document.createElement('button');
    btnCancel.className = 'btn btn-cancel';
    btnCancel.textContent = T.cancel;
    btnCancel.onclick = onClose;
    panel.appendChild(btnCancel);
  } else {
    const v = document.createElement('div');
    v.className = 'verdict';
    v.textContent = analysis.verdict === 'ad_missed' ? T.ad_missed : T.not_ad;
    panel.appendChild(v);

    if (analysis.explanation) {
      const exp = document.createElement('div');
      exp.className = 'explain';
      exp.textContent = analysis.explanation;
      panel.appendChild(exp);
    }

    const rList = document.createElement('div');
    rList.className = 'rules';
    if (analysis.rules && analysis.rules.length > 0) {
      for (const r of analysis.rules) {
        const rDiv = document.createElement('div');
        rDiv.className = 'rule';
        rDiv.textContent = r.type === 'hide' ? `${T.hide}${r.selector}` : `${T.block}${r.domain}`;
        rList.appendChild(rDiv);
      }
      panel.appendChild(rList);
    }

    const btnSave = document.createElement('button');
    btnSave.className = 'btn';
    btnSave.textContent = T.save;
    btnSave.disabled = !analysis.rules || analysis.rules.length === 0;
    btnSave.onclick = () => onSave(analysis.rules);
    panel.appendChild(btnSave);

    const btnCancel = document.createElement('button');
    btnCancel.className = 'btn btn-cancel';
    btnCancel.textContent = T.cancel;
    btnCancel.onclick = onClose;
    panel.appendChild(btnCancel);
  }

  shadow.appendChild(panel);
  document.body.appendChild(host);
  panelEl = host;
}
