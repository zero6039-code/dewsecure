// MAIN world、document_start。由 background/scriptletRegistrar.js 动态注册，白名单站点不注入。
import { fns } from '../generated/scriptletFns.js';
import table from '../generated/scriptletTable.js';
import { matchScriptlets } from './match.js';

const host = location.hostname;
if (host) {
  for (const [name, ...args] of matchScriptlets(table, host)) {
    try {
      const source = { name, args, engine: 'extension', version: '1', verbose: false, domainName: host, uniqueId: 'dew' };
      fns[name](source, args);
    } catch { /* 单条规则失败不影响其他规则 */ }
  }
}
