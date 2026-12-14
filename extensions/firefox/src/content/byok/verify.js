// ==========================================
// 🛡️ 规则预览验证与撤销 (Content 侧)
// ==========================================
export const LIMITS = { maxMatches: 8, maxTextDrop: 0.15, maxAreaRatio: 0.45 };

export const cssFor = (sel) => `${sel}{display:none!important}`;

function getTextLength(doc) {
  const b = doc.body || doc.documentElement;
  return (b.innerText || b.textContent || '').trim().length;
}

export function verifyHideRules(doc, selectors, { limits = LIMITS } = {}) {
  const targets = [];
  for (const sel of selectors) {
    try {
      const els = [...doc.querySelectorAll(sel)];
      if (els.length === 0) return { ok: false, reasons: ['no_match'] };
      if (els.length > limits.maxMatches) return { ok: false, reasons: ['too_many_matches'] };
      for (const el of els) {
        if (['HTML', 'BODY'].includes(el.tagName)) return { ok: false, reasons: ['hits_root'] };
        targets.push(el);
      }
    } catch {
      return { ok: false, reasons: ['invalid_selector'] };
    }
  }

  const textBefore = getTextLength(doc);
  const style = doc.createElement('style');
  style.id = '__dew_byok_preview_style';
  style.textContent = selectors.map(cssFor).join('\n');
  (doc.head || doc.documentElement).appendChild(style);

  const undo = () => style.remove();

  // 检查目标是否真的消失
  for (const el of targets) {
    if (doc.defaultView && doc.defaultView.getComputedStyle(el).display !== 'none') {
      undo();
      return { ok: false, reasons: ['still_visible'] };
    }
  }

  // 检查正文误伤 (丢失文字 >15% 且 >400 字)
  const textAfter = getTextLength(doc);
  const drop = textBefore - textAfter;
  if (drop > 400 && drop / Math.max(1, textBefore) > limits.maxTextDrop) {
    undo();
    return { ok: false, reasons: ['text_drop'] };
  }

  // 检查面积 (非 fixed/sticky 元素占视口 >45%)
  const vw = doc.defaultView.innerWidth || 0;
  const vh = doc.defaultView.innerHeight || 0;
  const vArea = vw * vh;
  if (vArea > 0) {
    for (const el of targets) {
      const cs = doc.defaultView.getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') {
        const r = el.getBoundingClientRect();
        if (r.width * r.height > limits.maxAreaRatio * vArea) {
          undo();
          return { ok: false, reasons: ['area_ratio'] };
        }
      }
    }
  }

  return { ok: true, undo };
}
