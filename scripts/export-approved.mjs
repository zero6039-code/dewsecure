#!/usr/bin/env node
// 把你在 Supabase 批准 (status=approved) 的漏拦上报变成元素隐藏规则，追加到 data/community-filters.txt。
// 数据库会清理旧记录，所以只追加不重建；要撤销某条规则，删掉文件里的那行并把记录改为 rejected。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSafeSelector } from './build-cosmetics.mjs';

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export function toFilters(rows) {
  const out = [];
  for (const { domain, report_shape: shape } of rows) {
    const host = shape?.host === domain || shape?.host?.endsWith('.' + domain) ? shape.host : domain;
    if (!HOST.test(host || '')) continue;
    for (const r of shape?.rules || []) {
      if (r.type === 'hide' && isSafeSelector(r.selector)) out.push(`${host}##${r.selector}`);
    }
  }
  return out;
}

export function merge(existing, added) {
  const lines = existing.split('\n').map((l) => l.trim()).filter(Boolean);
  const header = lines.filter((l) => l.startsWith('!'));
  const rules = new Set([...lines.filter((l) => !l.startsWith('!')), ...added]);
  return [...header, ...[...rules].sort()].join('\n') + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
  if (!url || !key) { console.log('未配置 Supabase 密钥，跳过社区规则导出'); process.exit(0); }
  const res = await fetch(`${url}/rest/v1/feedback_reports?select=domain,report_shape&type=eq.missed&status=eq.approved`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`Supabase ${res.status}`);
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'community-filters.txt');
  const added = toFilters(await res.json());
  fs.writeFileSync(file, merge(fs.readFileSync(file, 'utf8'), added));
  console.log(`已批准的隐藏规则 ${added.length} 条`);
}
