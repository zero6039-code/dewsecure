import test from 'node:test';
import assert from 'node:assert/strict';
import { missedShape, safePath, safeSelector } from '../src/background/reportShape.js';
import { toFilters, merge, otaList } from '../../../scripts/export-approved.mjs';
import { parseRemoteElements } from '../src/background/remoteElements.js';
import { rulesFor } from '../src/background/siteCosmetics.js';

test('漏拦上报：元素 + 第三方广告域名', () => {
  assert.deepEqual(missedShape({ host: 'www.news.com', selector: 'div.ad-box', adHost: 'cdn.adx.net', path: '/a?x=1' }), {
    rules: [{ type: 'hide', selector: 'div.ad-box' }, { type: 'block_domain', domain: 'cdn.adx.net' }],
    host: 'www.news.com', path: '/a',
  });
});

test('抓不到元素时回退为只报网站；第一方和受保护域名不带', () => {
  for (const adHost of [null, 'img.news.com', 'fonts.googleapis.com', '10.0.0.1']) {
    assert.deepEqual(missedShape({ host: 'news.com', selector: null, adHost, path: '/' }).rules, []);
  }
});

test('选择器与路径清理', () => {
  for (const bad of ['div', 'body{}', '.a;@import', 'a[href*="url("]', '.a\\7b', null]) assert.ok(!safeSelector(bad), String(bad));
  assert.equal(safePath('/user/1234567/x@y.com/ok#f'), '/user/_/_/ok');
  assert.equal(safePath('javascript:1'), '/');
});

test('批准的上报转成隐藏规则，只追加', () => {
  const rows = [
    { domain: 'news.com', report_shape: { host: 'm.news.com', rules: [{ type: 'hide', selector: '.ad' }, { type: 'block_domain', domain: 'x.net' }] } },
    { domain: 'news.com', report_shape: { host: 'evil.org', rules: [{ type: 'hide', selector: '#banner' }] } },
    { domain: 'news.com', report_shape: { rules: [{ type: 'hide', selector: 'body' }, { type: 'hide', selector: 'a{}' }] } },
  ];
  assert.deepEqual(toFilters(rows), ['m.news.com##.ad', 'news.com##banner'.replace('##', '###')]);
  assert.equal(merge('! h\nold.com##.x\n', ['new.com##.y', 'old.com##.x']), '! h\nnew.com##.y\nold.com##.x\n');
});

test('云端元素规则：解析、拒绝危险项、可撤销内置规则', () => {
  const remote = parseRemoteElements(['a.com##.ad', 'a.com#@#.built-in', 'a.com##body', 'a.com##body.x', 'a.com##div{}', 'a.com##+js(x)', '##.global', 5]);
  assert.deepEqual(remote, { 'a.com': { hide: ['.ad'], show: ['.built-in'] } });
  const out = rulesFor({ 'a.com': { hide: ['.built-in', '.keep'] } }, 'www.a.com', undefined, remote);
  assert.deepEqual(out.hide.sort(), ['.ad', '.keep']);
  assert.deepEqual(otaList('! h\nx.com##.a\nx.com#@#.b\n', ['x.com##.a', 'y.com##.c']), ['x.com##.a', 'x.com#@#.b', 'y.com##.c']);
});
