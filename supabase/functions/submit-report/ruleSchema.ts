export function validateRule(rule: any) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.type === 'hide') {
    if (!rule.selector || typeof rule.selector !== 'string') return false;
    const broad = ['html','body','*','head','img','video','iframe','a','div','span','picture','script','p','h1','h2','h3','ul','li'];
    if (broad.includes(rule.selector.trim().toLowerCase())) return false;
    return true;
  }
  if (rule.type === 'block_domain') {
    if (!rule.domain || typeof rule.domain !== 'string') return false;
    return true;
  }
  return false;
}
