import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenMeter } from '../../src/background/byok/tokenMeter.js';

// Mock chrome.storage.local
let store = {};
globalThis.chrome = {
  storage: {
    local: {
      async get(key) { return { [key]: store[key] }; },
      async set(obj) { Object.assign(store, obj); }
    }
  }
};

test('tokenMeter: 空状态初始化', async () => {
  store = {};
  const d = await tokenMeter.get();
  assert.equal(d.prompt, 0);
  assert.equal(d.completion, 0);
  assert.equal(d.calls, 0);
  assert.equal(d.failed, 0);
  assert.ok(d.total);
});

test('tokenMeter: 累加 usage 并更新 total', async () => {
  store = {};
  await tokenMeter.add({ prompt_tokens: 10, completion_tokens: 20 });
  await tokenMeter.add({ prompt_tokens: 5, completion_tokens: 5 });
  const d = await tokenMeter.get();
  assert.equal(d.prompt, 15);
  assert.equal(d.completion, 25);
  assert.equal(d.calls, 2);
  assert.equal(d.total.prompt, 15);
  assert.equal(d.total.completion, 25);
  assert.equal(d.total.calls, 2);
});

test('tokenMeter: 失败调用只计 failed', async () => {
  store = {};
  await tokenMeter.add(null, false);
  await tokenMeter.add({ prompt_tokens: 99 }, false);
  const d = await tokenMeter.get();
  assert.equal(d.prompt, 0);
  assert.equal(d.failed, 2);
});

test('tokenMeter: 跨天自动重置日用量，但保留 total', async () => {
  store = { dew_byok_usage: {
    date: '2020-01-01', prompt: 100, completion: 50, calls: 10, failed: 2,
    total: { prompt: 100, completion: 50, calls: 10 }
  }};
  const d = await tokenMeter.get();
  assert.notEqual(d.date, '2020-01-01');
  assert.equal(d.prompt, 0);
  assert.equal(d.completion, 0);
  assert.equal(d.calls, 0);
  assert.equal(d.failed, 0);
  assert.equal(d.total.prompt, 100);
  assert.equal(d.total.completion, 50);
});

test('tokenMeter: overLimit 判断', async () => {
  store = {};
  assert.equal(await tokenMeter.overLimit(100), false);
  await tokenMeter.add({ prompt_tokens: 60, completion_tokens: 50 }); // 110
  assert.equal(await tokenMeter.overLimit(100), true);
  assert.equal(await tokenMeter.overLimit(200), false);
  assert.equal(await tokenMeter.overLimit(0), false);
});
