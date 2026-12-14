
// ==========================================
//  BYOK  安全核心
// ==========================================
// 契约：此文件与未来 supabase/functions/submit-report/ruleSchema.js
//       必须逐字节一致；tests 会断言两者 diff 为空。

export const BARE_TAGS = new Set([
  'html', 'body', 'head', 'main', 'article', 'section', 'aside', 'nav',
  'header', 'footer', 'div', 'span', 'p', 'a', 'img', 'picture', 'video',
  'audio', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'form', 'button', 'input', 'select', 'textarea', 'figure', 'figcaption',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'blockquote'
]);

export const GENERIC_NAMES = new Set([
  'main', 'header', 'footer', 'sidebar', 'aside', 'nav', 'navigation',
  'article', 'section', 'content', 'wrapper', 'container', 'page',
  'layout', 'root', 'outer', 'inner', 'body', 'html', 'site', 'website',
  'app', 'root-content', 'page-content', 'page-wrapper', 'main-content'
]);

export const GENERIC_ATTRS = new Set([
  'class', 'id', 'style', 'hidden', 'aria-hidden'
]);

export const SAFE_RESOURCE_TYPES = new Set([
  'sub_frame', 'script', 'xmlhttprequest', 'ping', 'media', 'other'
]);

export const HARD_SAFE_DOMAINS = [
  'github.com', 'githubusercontent.com', 'github.io', 'gitlab.com', 'npmjs.com',
  'cloudflare.com', 'microsoft.com', 'apple.com', 'dewsecure.com', 'google.com',
  'gstatic.com', 'googleapis.com', 'youtube.com', 'facebook.com', 'instagram.com',
  'twitter.com', 'x.com', 'linkedin.com', 'wikipedia.org', 'amazon.com',
  'reddit.com', 'dropbox.com', 'dropboxusercontent.com'
];

const MIN_SELECTOR_LEN = 2;
const MAX_SELECTOR_LEN = 200;
const MAX_COMPOUNDS = 4;
const MAX_PARTS_PER_COMPOUND = 4;
const MAX_RULES = 3;
const MAX_EXPLANATION = 240;

const BAD_SELECTOR_CHARS = /[{};<\'`]|\/\*|url\(|expression|@|,/i;
const CONTROL_CHARS = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

const TAG_RE = /^[a-z][a-z0-9-]*/i;

const PART_RES = [
  /^\[\s*([A-Za-z_][\w-]{0,50})\s*\^=\s*"([^"\\]{1,60})"\s*\]/,
  /^\[\s*([A-Za-z_][\w-]{0,50})\s*=\s*"([^"\\]{1,60})"\s*\]/,
  /^\[\s*([A-Za-z_][\w-]{0,50})\s*\]/,
  /^#([A-Za-z_][\w-]{0,50})/,
  /^\.([A-Za-z_][\w-]{0,50})/,
  /^:(nth-child|nth-of-type|nth-last-child|nth-last-of-type)\(\s*(\d{1,3})\s*\)/,
  /^:first-child/,
  /^:last-child/,
];

function parseCompound(tok) {
  if (!tok) return null;
  let rest = tok;
  let tag = '';
  const m = rest.match(TAG_RE);
  if (m) { tag = m[0].toLowerCase(); rest = rest.slice(m[0].length); }
  const parts = [];
  while (rest.length) {
    let hit = null;
    for (const re of PART_RES) {
      const mm = rest.match(re);
      if (mm) { hit = mm; break; }
    }
    if (!hit) return null;
    parts.push(hit[0]);
    rest = rest.slice(hit[0].length);
    if (parts.length > MAX_PARTS_PER_COMPOUND) return null;
  }
  if (!tag && parts.length === 0) return null;
  return { tag, parts, specific: isSpecific(parts) };
}

function isSpecific(parts) {
  for (const p of parts) {
    if (p.startsWith('#') || p.startsWith('.')) {
      const name = p.slice(1).toLowerCase();
      if (!GENERIC_NAMES.has(name)) return true;
    } else if (p.startsWith('[')) {
      const m = p.match(/^\[\s*([A-Za-z_][\w-]{0,50})(?:\s*\^=\s*"([^"]{1,60})")?\s*\]/);
      if (!m) continue;
      const name = m[1].toLowerCase();
      const val = (m[2] || '').toLowerCase();
      if (val) { if (!GENERIC_NAMES.has(val)) return true; }
      else if (!GENERIC_ATTRS.has(name)) return true;
    }
  }
  return false;
}

export function validateSelector(sel) {
  if (typeof sel !== 'string') return null;
  const s = sel.trim().replace(/\s+/g, ' ');
  if (s.length < MIN_SELECTOR_LEN || s.length > MAX_SELECTOR_LEN) return null;
  if (BAD_SELECTOR_CHARS.test(s)) return null;

  const norm = s.replace(/\s*>\s*/g, ' > ');
  const tokens = norm.split(' ');
  const compounds = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '>') {
      if (i === 0 || i === tokens.length - 1 || tokens[i - 1] === '>') return null;
      continue;
    }
    const c = parseCompound(t);
    if (!c) return null;
    compounds.push(c);
  }
  if (compounds.length === 0 || compounds.length > MAX_COMPOUNDS) return null;

  const last = compounds[compounds.length - 1];
  if (last.parts.length === 0 && BARE_TAGS.has(last.tag)) return null;
  if (!compounds.some(c => c.specific)) return null;

  return tokens.join(' ').replace(/ > /g, '>');
}

function isValidDomain(d) {
  if (typeof d !== 'string' || d.length < 4 || d.length > 253) return false;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(d);
}

function isIpHost(h) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    return h.split('.').every(o => parseInt(o, 10) <= 255);
  }
  return h.includes(':');
}

function matchesAnyDomain(d, list) {
  return list.some(x => d === x || d.endsWith('.' + x));
}

function sanitizeText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(CONTROL_CHARS, '').slice(0, max);
}

function parseJsonLoose(raw) {
  let t = String(raw).trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  try { return JSON.parse(t); } catch {}
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch {} }
  return null;
}

export function validateLLMOutput(raw, { safeDomains = HARD_SAFE_DOMAINS, pageHost = '' } = {}) {
  const out = {
    ok: false, verdict: 'unsure', confidence: 0,
    technique: null, explanation: '', rules: []
  };
  if (typeof raw !== 'string') return out;

  const parsed = parseJsonLoose(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;

  const V = parsed.verdict;
  if (!['ad_missed', 'not_ad', 'unsure'].includes(V)) return out;
  out.verdict = V;

  const c = Number(parsed.confidence);
  out.confidence = Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : 0;

  if (parsed.technique === 'cosmetic' || parsed.technique === 'network') {
    out.technique = parsed.technique;
  }

  out.explanation = sanitizeText(parsed.explanation, MAX_EXPLANATION);

  const seen = new Set();
  const rules = [];
  const inArr = Array.isArray(parsed.rules) ? parsed.rules : [];
  for (const r of inArr) {
    if (rules.length >= MAX_RULES) break;
    if (!r || typeof r !== 'object') continue;

    if (r.type === 'hide') {
      const sel = validateSelector(r.selector);
      if (!sel) continue;
      const k = 'h:' + sel;
      if (seen.has(k)) continue;
      seen.add(k);
      rules.push({ type: 'hide', selector: sel });
    } else if (r.type === 'block_domain') {
      const d = String(r.domain || '').trim().toLowerCase();
      if (!isValidDomain(d) || isIpHost(d)) continue;
      if (matchesAnyDomain(d, safeDomains)) continue;
      if (pageHost && (d === pageHost || pageHost.endsWith('.' + d))) continue;
      const rt = Array.isArray(r.resourceTypes) ? r.resourceTypes : [];
      if (rt.length === 0) continue;
      if (rt.some(x => !SAFE_RESOURCE_TYPES.has(x))) continue;
      const dedup = [...new Set(rt)];
      const k = 'b:' + d + ':' + dedup.slice().sort().join(',');
      if (seen.has(k)) continue;
      seen.add(k);
      rules.push({ type: 'block_domain', domain: d, resourceTypes: dedup });
    }
  }

  out.rules = V === 'ad_missed' ? rules : [];
  out.ok = true;
  return out;
}
