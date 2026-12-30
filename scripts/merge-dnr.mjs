// 把条件相同的 "||域名^" 规则合并为 requestDomains 分组。匹配语义一致，规则条数大幅下降，
// 使全部静态规则落在浏览器保证的 30,000 条额度内。
const HOST_FILTER = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)+)\^$/;
const PER_RULE = 20000;

export function mergeDomainRules(rules) {
    const groups = new Map();
    const rest = [];
    for (const rule of rules) {
        const { urlFilter, requestDomains, ...other } = rule.condition || {};
        const match = HOST_FILTER.exec(urlFilter || '');
        const domains = match && !requestDomains ? [match[1]] : (urlFilter ? null : requestDomains);
        if (!domains) { rest.push(rule); continue; }
        const key = JSON.stringify([rule.priority, rule.action, other]);
        if (!groups.has(key)) groups.set(key, { priority: rule.priority, action: rule.action, condition: other, domains: new Set() });
        domains.forEach((d) => groups.get(key).domains.add(d));
    }
    const merged = [];
    for (const g of groups.values()) {
        const all = [...g.domains].sort();
        for (let i = 0; i < all.length; i += PER_RULE) {
            merged.push({ priority: g.priority, action: g.action, condition: { ...g.condition, requestDomains: all.slice(i, i + PER_RULE) } });
        }
    }
    return [...merged, ...rest].map((r, i) => ({ ...r, id: i + 1 }));
}
