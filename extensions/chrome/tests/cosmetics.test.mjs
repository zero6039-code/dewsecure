import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, isSafeSelector } from '../../../scripts/build-cosmetics.mjs';
import { selectorsFor } from '../src/background/siteCosmetics.js';

test('拒绝危险或过程式选择器', () => {
  for (const s of ['a{color:red}', 'div[x="', 'a/*', 'div:has-text(ad)', '+js(noop)', 'body', 'a)'])
    assert.equal(isSafeSelector(s), false, s);
  for (const s of ['.ad', 'div:has(> .sponsored)', 'a[href^="https://x.test/"]']) assert.equal(isSafeSelector(s), true, s);
});

test('编译、子域继承、例外', () => {
  const t = compile(['! c', '##.generic', 'example.com##.ad', 'example.com##.promo', 'news.example.com#@#.promo',
    'a.test,~b.a.test##.x', '||net.test^'].join('\n'));
  assert.deepEqual(selectorsFor(t, 'www.example.com'), ['.ad', '.promo']);
  assert.deepEqual(selectorsFor(t, 'news.example.com'), ['.ad']);
  assert.deepEqual(selectorsFor(t, 'b.a.test'), []);
  assert.deepEqual(selectorsFor(t, 'other.test'), []);
});
