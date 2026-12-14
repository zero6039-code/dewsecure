import { validateRule } from './ruleSchema.ts';

export function validateReport(body: any) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid body' };
  if (body.v !== 2) return { ok: false, error: 'Invalid version' };
  if (body.userConfirmed !== true) return { ok: false, error: 'User must confirm' };
  if (!body.anonymous_id) return { ok: false, error: 'Missing anonymous_id' };
  if (!body.domain) return { ok: false, error: 'Missing domain' };
  
  // 域名格式校验
  if (isInvalidDomain(body.domain)) return { ok: false, error: 'Invalid domain' };

  const shape = body.report_shape || {};

  if (body.type === 'missed') {
    if (!shape.rules || !Array.isArray(shape.rules)) return { ok: false, error: 'Missing rules for missed' };
    for (const rule of shape.rules) {
      if (!validateRule(rule)) return { ok: false, error: 'Invalid rule schema' };
    }
  } else if (body.type === 'false_block') {
    if (shape.rules || shape.snapshot) return { ok: false, error: 'False block should not contain rules or snapshot' };
    const symptoms = shape.symptoms;
    if (!Array.isArray(symptoms) || symptoms.length === 0) return { ok: false, error: 'Missing symptoms' };
    const validSymptoms = ['blocked_page', 'missing_content', 'broken_layout', 'other'];
    for (const s of symptoms) if (!validSymptoms.includes(s)) return { ok: false, error: 'Invalid symptom' };
    const matched = shape.matched;
    if ((!matched || matched.length === 0) && !symptoms.includes('blocked_page')) return { ok: false, error: 'Need matched rules or blocked_page' };
  } else return { ok: false, error: 'Invalid type' };

  // 路径校验
  if (shape.path) {
    const p = shape.path.toLowerCase();
    if (p.includes('..') || p.includes('%2e')) return { ok: false, error: 'Invalid path' };
  }

  return { ok: true };
}

function isInvalidDomain(domain: string) {
  if (/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(domain)) return true;
  if (domain === 'localhost' || domain.endsWith('.local') || domain.endsWith('.internal')) return true;
  return false;
}
