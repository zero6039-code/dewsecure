// TODO: 上线前固定 tldts 精确版本（如 npm:tldts@6.1.13）
import { parse } from 'npm:tldts@6';

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const h = raw.trim().toLowerCase().replace(/[.]$/, '');
  if (h.length < 4 || h.length > 253) return null;
  const labels = h.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  const p = parse(h, { allowPrivateDomains: false });
  if (p.isIp || !p.isIcann || !p.domain) return null;
  return h;
}

export function regDomain(h: string): string | null {
  return parse(h, { allowPrivateDomains: false }).domain ?? null;
}

const BROAD = new Set(['html','body','*','head','img','video','iframe','a','div','span','picture','script','p','h1','h2','h3','ul','li','section','main','header','footer','nav']);
export function isSpecificSelector(s: string): boolean {
  if (typeof s !== 'string' || s.length === 0 || s.length > 200) return false;
  if (/[{};@]|url[(]|expression|javascript:/i.test(s)) return false;
  if (BROAD.has(s.trim().toLowerCase())) return false;
  return /[#.][A-Za-z_-]|[[][A-Za-z-]+/.test(s);
}
