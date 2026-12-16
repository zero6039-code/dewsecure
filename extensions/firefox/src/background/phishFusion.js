import { getDomain } from 'tldts';
import { BRAND_DOMAINS } from './brands.js';

const reg = (h) => getDomain(h, { allowPrivateDomains: true }) || h;
// 🛡️ 保留原 heuristics.js 的合法 IDP 白名单（accounts.google.com 等）
const SAFE_IDP_HOSTS = ['accounts.google.com','login.microsoftonline.com','appleid.apple.com','okta.com','auth0.com'];
const isSafeIdP = (h) => SAFE_IDP_HOSTS.some(i => h === i || h.endsWith('.' + i));
const official = (brand, host) => BRAND_DOMAINS[brand].some((o) => host === o || host.endsWith('.' + o));
const brandOfHost = (h) => Object.keys(BRAND_DOMAINS).find((b) => official(b, h));
const claimedBrands = (text) =>
  Object.keys(BRAND_DOMAINS).filter((b) => new RegExp('(^|[^a-z])' + b + '([^a-z]|$)').test(text));

export function fuse(f, prior) {
  const host = f.host, reasons = []; let s = 0;
  const claimed = claimedBrands(f.claimText).find((b) => !official(b, host));
  if (claimed) { s += 30; reasons.push({ key: 'reason_brand_title', arg: claimed }); }
  const hot = [...f.imgHosts, ...f.iconHosts].map(brandOfHost).find((b) => b && !official(b, host));
  if (hot) { s += 25; reasons.push({ key: 'reason_hotlink_brand', arg: hot }); }
  const cross = f.formHosts.filter((h) => reg(h) !== reg(host) && !isSafeIdP(h));
  if (f.formDataUrl) { s += 35; reasons.push({ key: 'reason_cross_site_form', arg: 'data:' }); }
  else if (cross.length) { s += 30; reasons.push({ key: 'reason_cross_site_form', arg: cross[0] }); }
  if (f.linkCount >= 5 && f.deadLinkRatio > 0.5) { s += 10; reasons.push({ key: 'reason_dead_links' }); }
  if (f.linkCount >= 5 && f.sameHostLinkRatio < 0.1) s += 8;
  if (f.obfuscated && f.inlineScriptBytes > 3000) s += 8;
  if (f.hasSeed) { s += 20; reasons.push({ key: 'reason_seed_phrase' }); }
  const p = (prior && prior.p) || 0, h = (prior && prior.heur) || 0;
  const boost = p >= 0.85 ? 25 : p >= 0.60 ? 15 : p >= 0.40 ? 6 : 0;
  const total = s + boost + Math.min(h, 5) * 4;
  return { warn: total >= 55, score: total, reasons };
}
