import { isSpecificSelector } from './host.ts';

export function validateRule(rule: any) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.type === 'hide') {
    if (!rule.selector || typeof rule.selector !== 'string') return false;
    return isSpecificSelector(rule.selector);
  }
  if (rule.type === 'block_domain') {
    if (!rule.domain || typeof rule.domain !== 'string') return false;
    return true;
  }
  return false;
}
