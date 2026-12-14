// 运行：npm run test:byok
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages, _test } from '../../src/background/byok/prompt.js';

const snap = {
  pageHost: 'news.example.com',
  target: { tag: 'div', classes: ['ad-slot'], attrs: {}, size: [300, 250],
            pos: 'static', z: 0, coversViewport: false, srcHost: null,
            childCount: 0, linkHosts: [] },
  ancestors: [],
  thirdPartyHosts: [{ host: 'ads.example.com', count: 3 }],
  viewport: [1280, 720]
};

test('buildMessages 返回 2 条消息，role 顺序固定', () => {
  const m = buildMessages(snap);
  assert.equal(m.length, 2);
  assert.equal(m[0].role, 'system');
  assert.equal(m[1].role, 'user');
});

test('user 内容是 <<<fence\n{json}\nfence>>> 精确格式', () => {
  const fence = 'DEW_abcdef123456';
  const m = buildMessages(snap, { fence });
  const u = m[1].content;
  assert.equal(u, `<<<${fence}\n${JSON.stringify(snap)}\n${fence}>>>`);
});

test('system 明确声明不可信 + 固定 JSON schema', () => {
  const m = buildMessages(snap, { fence: 'DEW_abcdef123456' });
  const s = m[0].content;
  assert.match(s, /UNTRUSTED/);
  assert.match(s, /ad_missed/);
  assert.match(s, /not_ad/);
  assert.match(s, /unsure/);
  assert.match(s, /"verdict"/);
  assert.match(s, /max 3/);
  assert.equal(s.includes('FENCE'), false, 'FENCE placeholder must be fully replaced');
});

test('system 里 fence 至少出现 2 次（起始与结束声明）', () => {
  const fence = 'DEW_abcdef123456';
  const m = buildMessages(snap, { fence });
  const cnt = (m[0].content.match(new RegExp(fence, 'g')) || []).length;
  assert.ok(cnt >= 2, 'expected >=2, got ' + cnt);
});

test('默认 fence 每次不同（随机性）', () => {
  const set = new Set();
  for (let i = 0; i < 20; i++) {
    const u = buildMessages(snap)[1].content;
    const m = u.match(/^<<<(DEW_[a-f0-9]+)/);
    assert.ok(m, 'fence must start with DEW_');
    set.add(m[1]);
  }
  assert.ok(set.size >= 19, 'expected >=19 unique, got ' + set.size);
});

test('fence 格式固定 DEW_ + 至少 12 hex', () => {
  const u = buildMessages(snap)[1].content;
  const m = u.match(/^<<<(DEW_[a-f0-9]+)/);
  assert.ok(m);
  assert.match(m[1], /^DEW_[a-f0-9]{12,}$/);
});

test('注入含 < > 的 fence 被忽略，回退到随机', () => {
  const u = buildMessages(snap, { fence: 'DEW_<>bad' })[1].content;
  assert.equal(u.includes('bad'), false);
  assert.match(u, /^<<<DEW_[a-f0-9]+/);
});

test('注入过短 fence 被忽略', () => {
  const u = buildMessages(snap, { fence: 'x' })[1].content;
  assert.match(u, /^<<<DEW_[a-f0-9]{12,}/);
});

test('snapshot 非对象抛 invalid_snapshot', () => {
  assert.throws(() => buildMessages(null),  /invalid_snapshot/);
  assert.throws(() => buildMessages('x'),   /invalid_snapshot/);
  assert.throws(() => buildMessages([]),    /invalid_snapshot/);
  assert.throws(() => buildMessages(42),    /invalid_snapshot/);
});

test('不携带历史：不同 fence 下 user 内容除 fence 外一致', () => {
  const A = 'DEW_aaaaaaaaaaaa';
  const B = 'DEW_bbbbbbbbbbbb';
  const a = buildMessages(snap, { fence: A });
  const b = buildMessages(snap, { fence: B });
  assert.equal(a.length, 2);
  assert.equal(b.length, 2);
  const bNormalized = b[1].content.replace(new RegExp(B, 'g'), A);
  assert.equal(bNormalized, a[1].content);
});

test('snapshot JSON 紧凑（无 ", " 或 ": "）', () => {
  const u = buildMessages(snap, { fence: 'DEW_abcdef123456' })[1].content;
  assert.ok(u.includes(JSON.stringify(snap)));
  assert.equal(u.includes(', '), false);
  assert.equal(u.includes(': '), false);
});

test('user 内容不含 system 文本（防串味）', () => {
  const m = buildMessages(snap);
  assert.equal(m[1].content.includes('UNTRUSTED'), false);
  assert.equal(m[1].content.includes('rule generator'), false);
});

test('_test.randomFence 格式合法', () => {
  const f = _test.randomFence();
  assert.match(f, /^DEW_[a-f0-9]{12,}$/);
});
