import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { trackingRules } from '../src/background/privacyRules.js';

// 静态拦截规则优先级为 1；覆盖面广的 redirect / upgradeScheme 一旦高于 1 就会让拦截失效
test('catch-all dynamic rules never outrank static block rules', () => {
  for (const r of trackingRules()) assert.equal(r.priority, 1);
  const src = fs.readFileSync(new URL('../src/background/dnr-bootstrap.js', import.meta.url), 'utf8');
  assert.match(src, /"priority": 1, "action": \{ "type": "upgradeScheme" \},\s*"condition": \{\s*"urlFilter": "\|http:\/\/"/);
});
