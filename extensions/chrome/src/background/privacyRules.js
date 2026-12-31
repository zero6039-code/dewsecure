import { TARGET_DOMAINS, TRACKING_KEYS } from './security.js';
import adguard from '../generated/removeParams.js';

export const GENERIC_PARAMS = [
  'utm_source','utm_medium','utm_campaign','utm_term','utm_content','utm_id','utm_name',
  'fbclid','gclid','dclid','gbraid','wbraid','yclid','msclkid','ttclid','twclid','li_fat_id',
  'mc_cid','mc_eid','mkt_tok','igshid','_hsenc','_hsmi','oly_enc_id','oly_anon_id','vero_id'
];

const strip = (id, priority, removeParams, extra = {}) => ({
  id, priority,
  action: { type: 'redirect', redirect: { transform: { queryTransform: { removeParams } } } },
  condition: { ...extra }
});

export function trackingRules() {
  // 优先级必须是 1：DNR 里高优先级的 redirect 会压过静态拦截规则 (priority 1)，
  // 同优先级时 block 优先于 redirect。两条规则用 excludedRequestDomains 错开。
  const generic = [...new Set([...GENERIC_PARAMS, ...adguard.generic])];
  const skip = new Set([...TARGET_DOMAINS, ...adguard.exclude]);
  // 有专属参数的站点：通用规则避开它们，由专属规则一次去掉“通用 + 专属”
  const sets = new Map();
  for (const [domain, params] of Object.entries(adguard.domains)) {
    if (skip.has(domain)) continue;
    const key = params.join(',');
    if (!sets.has(key)) sets.set(key, { params, domains: [] });
    sets.get(key).domains.push(domain);
  }
  const specific = [...sets.values()];
  return [
    strip(10002, 1, generic, {
      resourceTypes: ['main_frame', 'sub_frame'],
      excludedRequestDomains: [...new Set([...skip, ...specific.flatMap((s) => s.domains)])]
    }),
    strip(10005, 1, [...new Set([...GENERIC_PARAMS, ...TRACKING_KEYS])], {
      requestDomains: TARGET_DOMAINS,
      resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest']
    }),
    ...specific.map((s, i) => strip(10100 + i, 1, [...new Set([...generic, ...s.params])], {
      requestDomains: s.domains, resourceTypes: ['main_frame', 'sub_frame']
    }))
  ];
}
