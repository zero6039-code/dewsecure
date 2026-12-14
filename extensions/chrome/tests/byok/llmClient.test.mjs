import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatJSON, LLMError, PRESETS } from '../../src/background/byok/llmClient.js';

const opts = { baseUrl: 'https://api.test.com/v1', apiKey: 'sk-test', model: 'gpt-x', messages: [] };

test('llmClient: 正常请求组装与返回', async () => {
  let called = false;
  const fakeFetch = async (url, init) => {
    called = true;
    assert.equal(url, 'https://api.test.com/v1/chat/completions');
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.Authorization, 'Bearer sk-test');
    const body = JSON.parse(init.body);
    assert.equal(body.temperature, 0);
    assert.equal(body.stream, false);
    return {
      ok: true, status: 200,
      json: async () => ({ choices: [{ message: { content: '{"verdict":"unsure"}' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
    };
  };
  const res = await chatJSON({ ...opts, fetchImpl: fakeFetch });
  assert.equal(called, true);
  assert.equal(res.text, '{"verdict":"unsure"}');
  assert.equal(res.usage.prompt_tokens, 10);
});

test('llmClient: 401 / 403 抛 auth 错误', async () => {
  const fakeFetch = async () => ({ ok: false, status: 401 });
  await assert.rejects(() => chatJSON({ ...opts, fetchImpl: fakeFetch }), (err) => err.code === 'auth');
});

test('llmClient: 429 抛 rate_limited 且带 retryAfter', async () => {
  const fakeFetch = async () => ({
    ok: false, status: 429,
    headers: { get: () => '60' }
  });
  await assert.rejects(() => chatJSON({ ...opts, fetchImpl: fakeFetch }), (err) => {
    assert.equal(err.code, 'rate_limited');
    assert.equal(err.retryAfter, 60);
    return true;
  });
});

test('llmClient: 500 抛 http_500', async () => {
  const fakeFetch = async () => ({ ok: false, status: 500 });
  await assert.rejects(() => chatJSON({ ...opts, fetchImpl: fakeFetch }), (err) => err.code === 'http_500');
});

test('llmClient: 非 JSON 响应抛 bad_response', async () => {
  const fakeFetch = async () => ({
    ok: true, status: 200,
    json: async () => { throw new Error('parse error'); }
  });
  await assert.rejects(() => chatJSON({ ...opts, fetchImpl: fakeFetch }), (err) => err.code === 'bad_response');
});

test('llmClient: 缺少文本内容抛 bad_response', async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{}] }) });
  await assert.rejects(() => chatJSON({ ...opts, fetchImpl: fakeFetch }), (err) => err.code === 'bad_response');
});

test('llmClient: 超时抛 timeout', async () => {
  const fakeFetch = async (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => {
      const e = new Error('AbortError'); e.name = 'AbortError'; reject(e);
    });
  });
  await assert.rejects(() => chatJSON({ ...opts, fetchImpl: fakeFetch, timeoutMs: 10 }), (err) => err.code === 'timeout');
});

test('llmClient: 网络错误抛 network', async () => {
  const fakeFetch = async () => { throw new Error('Network fail'); };
  await assert.rejects(() => chatJSON({ ...opts, fetchImpl: fakeFetch }), (err) => err.code === 'network');
});

test('llmClient: 非 https 抛 insecure_url', async () => {
  await assert.rejects(() => chatJSON({ ...opts, baseUrl: 'http://api.test.com', fetchImpl: async () => {} }), (err) => err.code === 'insecure_url');
});

test('llmClient: 本机 localhost 允许 http', async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
  const res = await chatJSON({ ...opts, baseUrl: 'http://localhost:11434/v1', fetchImpl: fakeFetch });
  assert.equal(res.text, 'ok');
});

test('llmClient: 未配置 Key / Model 抛 not_configured', async () => {
  await assert.rejects(() => chatJSON({ ...opts, apiKey: '', fetchImpl: async () => {} }), (err) => err.code === 'not_configured');
  await assert.rejects(() => chatJSON({ ...opts, model: '', fetchImpl: async () => {} }), (err) => err.code === 'not_configured');
});
