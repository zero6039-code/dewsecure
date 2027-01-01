import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, compileAll, isSafeSelector } from '../../../scripts/build-cosmetics.mjs';
import { rulesFor, selectorsFor } from '../src/background/siteCosmetics.js';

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

test('通用规则、例外、样式注入与过程式规则', () => {
  const out = compileAll([`##.ad-generic
##.ad-excepted
##.ad-dropped
#@#.ad-dropped
ok.example#@#.ad-excepted
@@||nogeneric.example^$generichide
@@||nothing.example^$elemhide
site.example#$#body { overflow: auto !important; }
site.example#$#.x { background: url(https://evil.test/a) }
site.example#$#body { display: none !important; }
site.example#?#.card:has-text(Sponsored)
site.example##.box:remove()
entity.*##.entity-ad
`]);
  assert.equal(out.genericCss, '.ad-generic{display:none!important}\n');
  assert.deepEqual(out.genericData.excepted, [['.ad-excepted', 'hide']]);
  const at = (host) => rulesFor(out.sites, host, out.genericData);
  assert.deepEqual(at('www.site.example').css, ['body { overflow: auto !important; }']);
  assert.deepEqual(at('site.example').ext, ['.card:has-text(Sponsored) { display: none !important }', '.box { remove: true }']);
  assert.deepEqual(at('other.example').hide, ['.ad-excepted']);
  assert.deepEqual(at('ok.example').hide, []);
  assert.deepEqual(at('nogeneric.example').hide, []);
  assert.deepEqual(at('nothing.example'), { hide: [], css: [], ext: [] });
  assert.ok(at('entity.co.uk').hide.includes('.entity-ad'));
});
