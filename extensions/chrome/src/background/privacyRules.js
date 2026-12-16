import { TARGET_DOMAINS, TRACKING_KEYS } from './security.js';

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
  return [
    strip(10002, 100, GENERIC_PARAMS, { resourceTypes: ['main_frame', 'sub_frame'] }),
    strip(10005, 101, [...new Set([...GENERIC_PARAMS, ...TRACKING_KEYS])], {
      requestDomains: TARGET_DOMAINS,
      resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest']
    })
  ];
}
