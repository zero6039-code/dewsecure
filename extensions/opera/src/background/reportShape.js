// 漏拦上报内容。字段必须通过 supabase/functions/submit-report/validate.ts
import { parse, getDomain } from 'tldts';

// 与服务端 NEVER_BLOCK 一致：带上这些域名会让整条上报被拒
const NEVER_BLOCK = new Set(['google.com', 'gstatic.com', 'googleapis.com', 'cloudflare.com', 'jsdelivr.net', 'cdnjs.com', 'unpkg.com', 'akamaihd.net', 'amazonaws.com', 'fastly.net', 'githubusercontent.com', 'microsoft.com', 'apple.com']);

export function safeSelector(s) {
  return typeof s === 'string' && s.length > 0 && s.length <= 200 && !/[{};@<\\\n]|url\(|expression|javascript:|\/\*/i.test(s)
    && /[#.][A-Za-z_-]|\[[A-Za-z-]+/.test(s);
}

// 只留路径，去掉查询参数；像编号或令牌的段落打码
export function safePath(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return '/';
  const clean = path.split(/[?#]/)[0].split('/')
    .map((seg) => (/\d{5,}|[0-9a-f]{12,}|@|%40|\.\.|%2e/i.test(seg) || seg.length > 60 ? '_' : seg)).join('/');
  return clean.slice(0, 200);
}

export function missedShape({ host, selector, adHost, path }) {
  const rules = [];
  if (safeSelector(selector)) rules.push({ type: 'hide', selector });
  const ad = adHost ? parse(adHost) : null;
  if (ad && ad.isIcann && !ad.isIp && ad.domain && ad.domain !== getDomain(host) && !NEVER_BLOCK.has(ad.domain)) {
    rules.push({ type: 'block_domain', domain: ad.hostname });
  }
  return { rules, host, path: safePath(path) };
}
