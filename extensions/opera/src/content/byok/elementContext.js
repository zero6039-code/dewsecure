// ==========================================
// 🎯 BYOK 漏拦修复：脱敏元素快照 + 泄漏闸
// ==========================================
// 调用关系：
//   describe(el)          → 单元素结构特征
//   snapshotElement(el)   → 目标 + ≤4 层祖先 + 第三方域名 + 视口
//   assertNoLeak(obj)     → 发送前最后一道闸（URL / 邮箱 / 查询串 / 超长 → 抛错）
//
// 设计原则：
// - 只提取结构：tag / class / 白名单属性 / 尺寸 / 主机名
// - 不提取：文字、URL 路径、查询参数、完整 href
// - 数字尾部与哈希串统一泛化为 *
// - 所有全局访问经 win()，便于 jsdom 注入测试

const win = () => (typeof window !== 'undefined' ? window : globalThis);

const NUMERIC_TAIL = /[-_]?\d{3,}$|[0-9a-f]{8,}/gi;

// ad_a1b2c3d4e5 → ad_*   /   banner-12345 → banner*
export const generalizeToken = (t) =>
  String(t).slice(0, 60).replace(NUMERIC_TAIL, '*');

const MAX_CLASSES      = 8;
const MAX_LINKS        = 20;
const MAX_LINK_HOSTS   = 5;
const MAX_ANCESTORS    = 4;
const MAX_THIRD_PARTY  = 20;
const MAX_JSON_BYTES   = 6000;

const ATTR_KEYS = [
  'id', 'role', 'aria-label', 'data-ad', 'data-ad-slot',
  'data-testid', 'data-slot', 'data-type'
];

const EMBED_TAGS = new Set(['iframe', 'img', 'script']);

function clip(v, lo = 0, hi = Number.MAX_SAFE_INTEGER) {
  if (v === 'auto' || v === null || v === undefined || v === '') return 0;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 0;
  return Math.max(lo, Math.min(hi, n));
}

// 只返回 hostname；非 http(s) 协议 / 相对路径无法解析 → null
function hostOnly(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^(data|blob|javascript|about|chrome-extension|moz-extension):/i.test(s)) return null;
  let base = 'https://invalid.local/';
  try {
    const w = win();
    if (w && w.location && typeof w.location.href === 'string') base = w.location.href;
  } catch {}
  try {
    const u = new URL(s.startsWith('//') ? `https:${s}` : s, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname || null;
  } catch {
    return null;
  }
}

export function describe(el) {
  const w = win();
  const cs = w.getComputedStyle ? w.getComputedStyle(el) : {};
  const r = (el.getBoundingClientRect && el.getBoundingClientRect()) || { width: 0, height: 0 };
  const vw = w.innerWidth || 0;
  const vh = w.innerHeight || 0;

  const attrs = {};
  for (const a of ATTR_KEYS) {
    const v = el.getAttribute ? el.getAttribute(a) : null;
    if (!v) continue;
    attrs[a] = a === 'aria-label' ? String(v).slice(0, 30) : generalizeToken(v);
  }

  const tag = (el.tagName || '').toLowerCase();
  const srcHost = EMBED_TAGS.has(tag)
    ? hostOnly(el.getAttribute ? el.getAttribute('src') : null)
    : null;

  let linkHosts = [];
  if (el.querySelectorAll) {
    const anchors = [...el.querySelectorAll('a[href]')].slice(0, MAX_LINKS);
    const set = new Set();
    for (const a of anchors) {
      const h = hostOnly(a.getAttribute ? a.getAttribute('href') : null);
      if (h) set.add(h);
      if (set.size >= MAX_LINK_HOSTS) break;
    }
    linkHosts = [...set];
  }

  return {
    tag,
    classes: el.classList ? [...el.classList].slice(0, MAX_CLASSES).map(generalizeToken) : [],
    attrs,
    size: [clip(r.width), clip(r.height)],
    pos: (cs && cs.position) || 'static',
    z: clip(cs && cs.zIndex, -1, 2147483647),
    coversViewport: r.width * r.height > 0.5 * vw * vh,
    srcHost,
    childCount: el.children ? el.children.length : 0,
    linkHosts
  };
}

// 从 performance 资源条目统计第三方 host（仅域名 + 次数，不含路径/参数）
export function thirdPartyHosts({ limit = MAX_THIRD_PARTY, selfHost } = {}) {
  const w = win();
  const here = selfHost || (w && w.location && w.location.hostname) || '';
  let entries = [];
  try {
    const p = (w && w.performance) || globalThis.performance;
    if (p && typeof p.getEntriesByType === 'function') {
      entries = p.getEntriesByType('resource') || [];
    }
  } catch {}

  const counts = new Map();
  for (const e of entries) {
    const raw = e && e.name;
    if (!raw) continue;
    let u;
    try { u = new URL(raw, (w && w.location && w.location.href) || 'https://invalid.local/'); }
    catch { continue; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    const h = u.hostname;
    if (!h || h === here) continue;
    counts.set(h, (counts.get(h) || 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([host, count]) => ({ host, count }));
}

// 发送前最后一道闸
export function assertNoLeak(obj) {
  const s = JSON.stringify(obj);
  if (/https?:\/\//i.test(s))                    throw new Error('snapshot_leak');
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(s))         throw new Error('snapshot_leak');
  if (/[?&][\w-]+=/.test(s))                     throw new Error('snapshot_leak');
  if (s.length > MAX_JSON_BYTES)                 throw new Error('snapshot_too_large');
  return obj;
}

// 目标 + ≤4 层祖先 + 第三方域名 + 视口
export function snapshotElement(el, { ancestorDepth = MAX_ANCESTORS, selfHost } = {}) {
  if (!el || el.nodeType !== 1) throw new Error('invalid_element');
  const w = win();
  const target = describe(el);
  const ancestors = [];
  let p = el.parentElement;
  while (p && ancestors.length < ancestorDepth) {
    ancestors.push(describe(p));
    p = p.parentElement;
  }
  const snap = {
    pageHost: (w && w.location && w.location.hostname) || '',
    target,
    ancestors,
    thirdPartyHosts: thirdPartyHosts({
      selfHost: selfHost || (w && w.location && w.location.hostname)
    }),
    viewport: [clip(w && w.innerWidth), clip(w && w.innerHeight)]
  };
  return assertNoLeak(snap);
}
