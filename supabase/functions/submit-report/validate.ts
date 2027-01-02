import { validateRule } from './ruleSchema.ts';
import { normalizeHost, regDomain } from './host.ts';

const NEVER_BLOCK = new Set(['google.com','gstatic.com','googleapis.com','cloudflare.com','jsdelivr.net','cdnjs.com','unpkg.com','akamaihd.net','amazonaws.com','fastly.net','githubusercontent.com','microsoft.com','apple.com']);

export function validateReport(body: any) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid body' };
  if (body.v !== 2) return { ok: false, error: 'Invalid version' };
  if (body.userConfirmed !== true) return { ok: false, error: 'User must confirm' };
  if (!body.anonymous_id) return { ok: false, error: 'Missing anonymous_id' };
  if (!body.domain) return { ok: false, error: 'Missing domain' };

  const host = normalizeHost(body.domain);
  if (!host) return { ok: false, error: 'Invalid domain' };
  body.domain = host;

  const shape = body.report_shape || {};

  if (body.type === 'missed') {
    if (!shape.rules || !Array.isArray(shape.rules)) return { ok: false, error: 'Missing rules for missed' };
    const kept = [];
    for (const rule of shape.rules) {
      if (!validateRule(rule)) return { ok: false, error: 'Invalid rule schema' };
      if (rule.type === 'block_domain') {
        const rh = normalizeHost(rule.domain);
        if (!rh) return { ok: false, error: 'Invalid rule domain' };
        rule.domain = rh;
        const rd = regDomain(rh);
        // 1.3.0 及更早版本把当前网站本身当作拦截目标：丢弃这条规则，上报照收
        if (rd && rd === regDomain(host)) continue;
        if (rd && NEVER_BLOCK.has(rd)) return { ok: false, error: 'Blocked target domain' };
      }
      kept.push(rule);
    }
    shape.rules = kept;
  } else if (body.type === 'false_block') {
    if (shape.rules || shape.snapshot) return { ok: false, error: 'False block should not contain rules or snapshot' };
    const symptoms = shape.symptoms;
    if (!Array.isArray(symptoms) || symptoms.length === 0) return { ok: false, error: 'Missing symptoms' };
    const validSymptoms = ['blocked_page', 'missing_content', 'broken_layout', 'other'];
    for (const s of symptoms) if (!validSymptoms.includes(s)) return { ok: false, error: 'Invalid symptom' };
    const matched = shape.matched;
    if ((!matched || matched.length === 0) && !symptoms.includes('blocked_page')) return { ok: false, error: 'Need matched rules or blocked_page' };
  } else return { ok: false, error: 'Invalid type' };

  if (shape.path) {
    const p = shape.path.toLowerCase();
    if (p.includes('..') || p.includes('%2e')) return { ok: false, error: 'Invalid path' };
  }

  return { ok: true };
}
