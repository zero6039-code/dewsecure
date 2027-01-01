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

// 云端下发用：仓库文件里的规则（含手写的 #@# 撤销行）加上数据库里当前批准的规则
export function otaList(fileText, approved) {
  const lines = fileText.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('!'));
  return [...new Set([...lines, ...approved])].sort();
}

async function fetchApproved(url, key) {
  const res = await fetch(`${url}/rest/v1/feedback_reports?select=domain,report_shape&type=eq.missed&status=eq.approved&limit=5000`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`Supabase ${res.status}`);
  return toFilters(await res.json());
}

// 无参数：追加到 data/community-filters.txt（编进扩展）；--ota <文件>：生成云端下发列表
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, ELEMENT_OTA } = process.env;
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'community-filters.txt');
  const ota = process.argv[2] === '--ota' ? process.argv[3] : null;
  if (ota) {
    // 总开关：ELEMENT_OTA=off 时下发空列表，用户端随之清掉全部云端规则
    const off = ELEMENT_OTA === 'off';
    const list = off ? [] : otaList(fs.readFileSync(file, 'utf8'), url && key ? await fetchApproved(url, key) : []);
    fs.writeFileSync(ota, JSON.stringify(list));
    console.log(off ? '元素规则下发已关闭' : `云端元素规则 ${list.length} 条`);
  } else if (url && key) {
    const added = await fetchApproved(url, key);
    fs.writeFileSync(file, merge(fs.readFileSync(file, 'utf8'), added));
    console.log(`已批准的隐藏规则 ${added.length} 条`);
  } else console.log('未配置 Supabase 密钥，跳过社区规则导出');
}
