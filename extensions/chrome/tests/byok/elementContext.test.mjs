// 首次运行：
//   cd extensions/chrome && npm i -D jsdom
// 运行：
//   node --test tests/byok/elementContext.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import {
  generalizeToken, describe, thirdPartyHosts, snapshotElement, assertNoLeak
} from '../../src/content/byok/elementContext.js';

function withDom(html, url, fn) {
  const dom = new JSDOM(html, { url });
  const prev = globalThis.window;
  globalThis.window = dom.window;
  try {
    return fn(dom.window);
  } finally {
    globalThis.window = prev;
  }
}

test('generalizeToken: 哈希与数字尾部被替换为 *', () => {
  assert.equal(generalizeToken('ad_a1b2c3d4e5'), 'ad_*');
  assert.equal(generalizeToken('banner-12345'),   'banner*');
  assert.equal(generalizeToken('plain'),          'plain');
});

test('describe: 白名单属性被泛化，aria-label 只截断', () => {
  withDom(
    `<!doctype html><html><body>
      <div id="slot-12345" class="ad a1b2c3d4e5" data-ad="top_9999" aria-label="Sponsored block please click here and more text"></div>
    </body></html>`,
    'https://news.example.com/',
    (w) => {
      const el = w.document.querySelector('div');
      const d = describe(el);
      assert.equal(d.attrs.id, 'slot*');
      assert.equal(d.attrs['data-ad'], 'top*');
      assert.deepEqual(d.classes, ['ad', '*']);
      assert.equal(d.attrs['aria-label'].length, 30);
      assert.equal(d.tag, 'div');
      assert.equal(d.srcHost, null);
    }
  );
});

test('describe: iframe srcHost 只保留 host', () => {
  withDom(
    `<!doctype html><html><body>
      <iframe src="https://ads.tracker.com/slot?uid=SECRET123&x=1"></iframe>
    </body></html>`,
    'https://news.example.com/',
    (w) => {
      const el = w.document.querySelector('iframe');
      const d = describe(el);
      assert.equal(d.srcHost, 'ads.tracker.com');
      assert.equal(JSON.stringify(d).includes('SECRET123'), false);
      assert.equal(JSON.stringify(d).includes('uid='), false);
    }
  );
});

test('describe: linkHosts 去重、截断且不含查询串', () => {
  withDom(
    `<!doctype html><html><body><div>
      <a href="https://t1.example.com/x?uid=SECRET1">1</a>
      <a href="https://t1.example.com/y?uid=SECRET2">2</a>
      <a href="https://t2.example.com/z">3</a>
    </div></body></html>`,
    'https://news.example.com/',
    (w) => {
      const el = w.document.querySelector('div');
      const d = describe(el);
      assert.deepEqual(d.linkHosts, ['t1.example.com', 't2.example.com']);
      assert.equal(JSON.stringify(d).includes('SECRET'), false);
    }
  );
});

test('thirdPartyHosts: 仅域名 + 计数，排除同源与非 http(s)', () => {
  withDom(
    `<!doctype html><html><body></body></html>`,
    'https://news.example.com/',
    (w) => {
      const fake = [
        { name: 'https://ads.tracker.com/pixel?uid=abc' },
        { name: 'https://cdn.example.com/app.js' },
        { name: 'https://news.example.com/same.js' },
        { name: 'https://ads.tracker.com/again' },
        { name: 'data:text/javascript,alert(1)' },
      ];
      Object.defineProperty(w.performance, 'getEntriesByType', {
        value: (t) => t === 'resource' ? fake : [],
        configurable: true,
        writable: true
      });
      const res = thirdPartyHosts({ selfHost: 'news.example.com' });
      assert.deepEqual(res, [
        { host: 'ads.tracker.com', count: 2 },
        { host: 'cdn.example.com', count: 1 }
      ]);
    }
  );
});

test('snapshotElement: 综合场景无 SECRET / uid= / 数字 / 哈希泄漏', () => {
  withDom(
    `<!doctype html><html><body>
      <div id="banner-12345" class="ad-slot a1b2c3d4e5" data-ad="top_banner_9999">
        <a href="https://tracker.example.com/c?uid=SECRET123">link</a>
        <iframe src="https://ads.tracker.com/slot?uid=xyz"></iframe>
      </div>
    </body></html>`,
    'https://news.example.com/article?id=SECRET&uid=xyz',
    (w) => {
      const el = w.document.querySelector('#banner-12345');
      const snap = snapshotElement(el);
      const json = JSON.stringify(snap);

      assert.equal(json.includes('SECRET'), false);
      assert.equal(json.includes('uid='),   false);
      assert.equal(json.includes('a1b2c3d4e5'), false);
      assert.equal(json.includes('9999'),    false);

      assert.equal(snap.pageHost, 'news.example.com');
      assert.equal(snap.target.attrs.id, 'banner*');
      assert.equal(snap.target.attrs['data-ad'], 'top_banner*');
      assert.ok(snap.target.classes.includes('*'));
      assert.deepEqual(snap.target.linkHosts, ['tracker.example.com']);
      assert.equal(snap.target.srcHost, null);
      assert.ok(Array.isArray(snap.ancestors));
      assert.ok(snap.ancestors.length <= 4);
      assert.deepEqual(snap.viewport.map(n => typeof n), ['number', 'number']);
    }
  );
});

test('snapshotElement: 非元素节点抛 invalid_element', () => {
  withDom(`<!doctype html><html><body>x</body></html>`, 'https://x.example.com/', (w) => {
    const text = w.document.body.firstChild;
    assert.throws(() => snapshotElement(text), /invalid_element/);
  });
});

test('assertNoLeak: URL / 邮箱 / 查询串 / 超长 → 抛错', () => {
  assert.throws(() => assertNoLeak({ a: 'https://x.example.com/p' }), /snapshot_leak/);
  assert.throws(() => assertNoLeak({ a: 'user@example.com' }),        /snapshot_leak/);
  assert.throws(() => assertNoLeak({ a: '?id=1' }),                   /snapshot_leak/);
  assert.throws(() => assertNoLeak({ a: 'x'.repeat(8000) }),          /snapshot_too_large/);
});

test('assertNoLeak: 合法快照原样返回', () => {
  const ok = { host: 'news.example.com', n: 42 };
  assert.equal(assertNoLeak(ok), ok);
});
