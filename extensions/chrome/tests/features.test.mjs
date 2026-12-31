import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { matchScriptlets } from '../src/scriptlets/match.js';
import { compile, compilePaths, readRedirectFiles } from '../../../scripts/build-filterlists.mjs';
import { compileRemoveParams, compileScriptlets, pack, parseArgs } from '../../../scripts/build-scriptlets.mjs';
import { registrationFor } from '../src/background/scriptletRegistrar.js';
import { isDeviceCodePage } from '../src/content/deviceCode.js';
import { assess } from '../src/background/phishingDetector.js';
import table from '../src/generated/scriptletTable.js';
import { fns } from '../src/generated/scriptletFns.js';

test('scriptlet arguments keep escaped quotes and commas', () => {
  assert.deepEqual(parseArgs(`'set-constant', 'a\\'b', "c,d", ''`), ['set-constant', "a'b", 'c,d', '']);
  assert.equal(parseArgs("'a' 'b'"), null);
});

test('scriptlet matching honours subdomains, entities, exceptions and excludes trusted-*', () => {
  const t = pack(compileScriptlets([[
    "example.com,foo.*#%#//scriptlet('abort-on-property-read', 'x')",
    "sub.example.com#@%#//scriptlet('abort-on-property-read', 'x')",
    "example.com#%#//scriptlet('trusted-set-cookie', 'a', 'b')",
    '@@||off.example.com^$jsinject',
  ].join('\n')]));
  const hit = [['abort-on-property-read', 'x']];
  assert.deepEqual(matchScriptlets(t, 'www.example.com'), hit);
  assert.deepEqual(matchScriptlets(t, 'foo.com.my'), hit);
  assert.deepEqual(matchScriptlets(t, 'sub.example.com'), []);
  assert.deepEqual(matchScriptlets(t, 'off.example.com'), []);
  assert.deepEqual(matchScriptlets(t, 'other.org'), []);
});

test('every scriptlet in the shipped table has a function and none is trusted', () => {
  for (const line of table.rules.split('\n')) {
    const [name] = JSON.parse(line);
    assert.equal(typeof fns[name], 'function', name);
    assert.doesNotMatch(fns[name].name, /^trusted/i);
  }
});

test('$redirect compiles above plain blocks and never above exceptions', () => {
  const { rules } = compile(['||ads.example.com/a.js$script,redirect=noopjs\n@@||ads.example.com/a.js$script,domain=ok.com'],
    { mode: 'redirects', redirectFiles: readRedirectFiles() });
  const redirect = rules.find((r) => r.action.type === 'redirect');
  assert.equal(redirect.action.redirect.extensionPath, '/redirects/noopjs.js');
  assert.equal(redirect.priority, 2);
});

test('path rules merge initiators and drop hosts that are already blocked', () => {
  const rules = compilePaths(['||a.com/ad/$domain=x.com\n||a.com/ad/$domain=y.com\n||gone.com/ad/'], { alreadyBlocked: new Set(['gone.com']) });
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].condition.initiatorDomains, ['x.com', 'y.com']);
});

test('$removeparam: generic, per-site and exceptions', () => {
  const p = compileRemoveParams('$removeparam=aaa\n||s.com^$removeparam=bbb\n@@||ok.com^$removeparam\n$removeparam=/re/');
  assert.deepEqual(p, { generic: ['aaa'], domains: { 's.com': ['bbb'] }, exclude: ['ok.com'] });
});

test('scriptlet registration follows the switch and the allowlist', () => {
  assert.equal(registrationFor({ dnrEnabled: false }), null);
  assert.deepEqual(registrationFor({ whitelist: ['a.com'], tempWhitelist: ['10.0.0.1'] }).excludeMatches, ['*://*.a.com/*', '*://10.0.0.1/*']);
});

test('device code pages only', () => {
  assert.ok(isDeviceCodePage('github.com', '/login/device'));
  assert.ok(!isDeviceCodePage('github.com', '/login'));
});

test('Malaysian brand impersonation is caught and official sites are not', () => {
  assert.ok(assess('https://bankislam-secure-login.xyz/').flag);
  assert.ok(assess('https://kwsp-verify.top/account').flag);
  for (const u of ['https://www.bankislam.com.my/', 'https://secure.kwsp.gov.my/member/login', 'https://logon.rhb.com.my/', 'https://mytax.hasil.gov.my/', 'https://www.pos.com.my/login'])
    assert.ok(!assess(u).flag, u);
});

test('all DNR redirect targets exist in the package', () => {
  const rules = JSON.parse(fs.readFileSync(new URL('../rules/redirects.json', import.meta.url)));
  const files = new Set(fs.readdirSync(new URL('../node_modules/@adguard/scriptlets/dist/redirect-files', import.meta.url)));
  for (const r of rules) if (r.action.redirect) assert.ok(files.has(r.action.redirect.extensionPath.split('/').pop()));
});
