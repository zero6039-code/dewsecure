import { getDomain } from 'tldts';
import { BRAND_DOMAINS } from './brands.js';
import { isUgcHost } from './aiConfig.js';

const reg = (h) => getDomain(h, { allowPrivateDomains: true }) || h;
// 🛡️ 保留原 heuristics.js 的合法 IDP 白名单（accounts.google.com 等）
const SAFE_IDP_HOSTS = ['accounts.google.com','login.microsoftonline.com','appleid.apple.com','okta.com','auth0.com'];
const isSafeIdP = (h) => SAFE_IDP_HOSTS.some(i => h === i || h.endsWith('.' + i));
const official = (brand, host) => BRAND_DOMAINS[brand].some((o) => host === o || host.endsWith('.' + o));
const brandOfHost = (h) => Object.keys(BRAND_DOMAINS).find((b) => official(b, h));
const claimedBrands = (text) =>
  Object.keys(BRAND_DOMAINS).filter((b) => new RegExp('(^|[^a-z])' + b + '([^a-z]|$)').test(text));

// “使用 Google 登录”这类第三方登录按钮不代表页面在冒充该品牌
const SSO_PHRASE = /\b(sign|log)[ -]?(in|up|on) (with|using|via) [a-z]+|\bcontinue with [a-z]+|(使用|用|通过)\s*[a-z]+\s*(账号|账户|帐号)?\s*(登录|登入)/g;
// 日常英文单词兼品牌名，单独出现时证据较弱
const AMBIGUOUS = new Set(['grab', 'apple']);
// 公共静态资源/对象存储域：引用它们的图片与冒充品牌无关
const SHARED_ASSET = /(^|\.)(gstatic\.com|googleapis\.com|googleusercontent\.com|youtube\.com|amazonaws\.com|windows\.net|media-amazon\.com|fbcdn\.net)$/;

export function fuse(f, prior) {
  const host = f.host, reasons = []; let s = 0;
  // 页面自己在收密码时不做剔除，否则钓鱼页只要把标题写成 “Sign in with X” 就能绕过
  const title = f.hasPw || f.hasOtp ? f.claimText : f.claimText.replace(SSO_PHRASE, ' ');
  const claimed = claimedBrands(title).find((b) => !official(b, host));
  if (claimed) { s += AMBIGUOUS.has(claimed) ? 15 : 30; reasons.push({ key: 'reason_brand_title', arg: claimed }); }
  // 只有“标题自称 X 且盗链 X 的图片/图标”才算盗链证据
  const hot = [...f.imgHosts, ...f.iconHosts].filter((h) => !SHARED_ASSET.test(h)).map(brandOfHost)
    .find((b) => b && b === claimed);
  if (hot) { s += 25; reasons.push({ key: 'reason_hotlink_brand', arg: hot }); }
  const cross = f.formHosts.filter((h) => reg(h) !== reg(host) && !isSafeIdP(h));
  if (f.formDataUrl) { s += 35; reasons.push({ key: 'reason_cross_site_form', arg: 'data:' }); }
  else if (cross.length) { s += 30; reasons.push({ key: 'reason_cross_site_form', arg: cross[0] }); }
  if (f.linkCount >= 5 && f.deadLinkRatio > 0.5) { s += 10; reasons.push({ key: 'reason_dead_links' }); }
  if (f.linkCount >= 5 && f.sameHostLinkRatio < 0.1) s += 8;
  if (f.obfuscated && f.inlineScriptBytes > 3000) s += 8;
  if (f.hasSeed) { s += 20; reasons.push({ key: 'reason_seed_phrase' }); }
  const p = (prior && prior.p) || 0, h = (prior && prior.heur) || 0;
  // 任何人都能免费发布的平台上出现敏感输入框，且 URL 模型几乎确定：提示（不整页拦截）
  const freeHost = isUgcHost(host) && p >= 0.97 && !!(f.hasPw || f.hasOtp || f.hasCard || f.hasSeed);
  if (freeHost) { s += 30; reasons.push({ key: 'reason_free_host' }); }
  const raw = p >= 0.85 ? 25 : p >= 0.60 ? 15 : p >= 0.40 ? 6 : 0;
  // 页面上没有任何冒充证据时，URL 模型分数最多加 10 分
  const evidence = claimed || f.formDataUrl || f.hasSeed || freeHost;
  const boost = evidence ? raw : Math.min(raw, 10);
  const total = s + boost + Math.min(h, 5) * 4;
  return { warn: total >= 55, score: total, reasons };
}
