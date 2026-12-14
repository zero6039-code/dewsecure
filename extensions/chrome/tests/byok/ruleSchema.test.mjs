import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSelector, validateLLMOutput, BARE_TAGS, SAFE_RESOURCE_TYPES
} from '../../src/background/byok/ruleSchema.js';

const wrap = (obj) => JSON.stringify(obj);

// ---------- validateSelector ----------

test('validateSelector 拒绝黑名单（报告 3.1 已验证集合）', () => {
  const bad = [
    'body', 'div', '*', '.content', '#main', 'html', '[class]',
    'a, b', '.x{color:red}', 'url(http://x)', '@import url(x)',
    '> .ad', '  ', 'a', 'main', '.wrapper', '.header', '.container'
  ];
  for (const s of bad) {
    assert.equal(validateSelector(s), null, 'should reject: ' + JSON.stringify(s));
  }
});

test('validateSelector 接受报告列出的合法选择器', () => {
  assert.equal(validateSelector('.ad-banner-top'), '.ad-banner-top');
  assert.equal(validateSelector('div[id^="google_ads_iframe"]'),
               'div[id^="google_ads_iframe"]');
  assert.equal(validateSelector('aside>.promo-slot'), 'aside>.promo-slot');
});

test('validateSelector 段数上限 4', () => {
  assert.ok(validateSelector('div.ad-slot > span.label'));
  assert.equal(validateSelector('a.a1 > b.b1 > c.c1 > d.d1 > e.e1'), null);
});

test('validateSelector 末段裸 tag 拒绝 / 带 class 放行', () => {
  assert.equal(validateSelector('div.ad-slot > section'), null);
  assert.ok(validateSelector('div.ad-slot > section.promo'));
});

test('validateSelector 至少一段 specific', () => {
  assert.equal(validateSelector('div > span > p'), null);
  assert.ok(validateSelector('div > span.ad-x > p.ad-x'));
});

test('validateSelector 拒绝未闭合 / 非法字符', () => {
  const bad = ['div[', 'div[id="a"', 'div{x}', 'div]x', 'a\\b', 'a;b'];
  for (const s of bad) assert.equal(validateSelector(s), null, 'reject: ' + s);
});

// ---------- validateLLMOutput 防护 ----------

test('LLM 输出：剥 ```json 围栏', () => {
  const raw = '```json\n' + wrap({
    verdict: 'ad_missed', confidence: 0.9,
    rules: [{ type: 'hide', selector: '.ad-slot' }]
  }) + '\n```';
  const r = validateLLMOutput(raw);
  assert.equal(r.ok, true);
  assert.equal(r.rules.length, 1);
});

test('LLM 输出：前后混入说明文字也能提取 JSON', () => {
  const raw = 'Sure, here is the JSON:\n' + wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'hide', selector: '.ad-slot' }]
  }) + '\nHope this helps!';
  const r = validateLLMOutput(raw);
  assert.equal(r.ok, true);
  assert.equal(r.rules.length, 1);
});

test('LLM 输出：伪造 run_js 规则被丢弃', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed', confidence: 0.9, technique: 'cosmetic',
    explanation: 'x',
    rules: [{ type: 'run_js', code: 'alert(1)' }]
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：block_domain 拦页面自身域名被拒', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'block_domain', domain: 'news.example.com', resourceTypes: ['script'] }]
  }), { pageHost: 'news.example.com' });
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：block_domain 拦 pageHost 的父域被拒', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'block_domain', domain: 'example.com', resourceTypes: ['script'] }]
  }), { pageHost: 'news.example.com' });
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：block_domain 拦安全域名及其子域被拒', () => {
  const r1 = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'block_domain', domain: 'github.com', resourceTypes: ['script'] }]
  }));
  const r2 = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'block_domain', domain: 'raw.githubusercontent.com', resourceTypes: ['script'] }]
  }));
  assert.deepEqual(r1.rules, []);
  assert.deepEqual(r2.rules, []);
});

test('LLM 输出：block_domain 拒绝 IPv4 / IPv6', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [
      { type: 'block_domain', domain: '127.0.0.1', resourceTypes: ['script'] },
      { type: 'block_domain', domain: '[::1]',     resourceTypes: ['script'] },
      { type: 'block_domain', domain: '::1',       resourceTypes: ['script'] }
    ]
  }));
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：resourceTypes 含非法类型整条被拒（不静默过滤）', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'block_domain', domain: 'ads.example.com',
              resourceTypes: ['script', 'main_frame'] }]
  }));
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：resourceTypes 空数组被拒', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'block_domain', domain: 'ads.example.com', resourceTypes: [] }]
  }));
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：SAFE_RESOURCE_TYPES 全集合可组合通过', () => {
  const rt = [...SAFE_RESOURCE_TYPES];
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [{ type: 'block_domain', domain: 'ads.example.com', resourceTypes: rt }]
  }));
  assert.equal(r.rules.length, 1);
  assert.deepEqual(new Set(r.rules[0].resourceTypes), new Set(rt));
});

test('LLM 输出：verdict=not_ad 清空规则', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'not_ad', confidence: 0.7,
    rules: [{ type: 'hide', selector: '.ad-slot' }]
  }));
  assert.equal(r.ok, true);
  assert.equal(r.verdict, 'not_ad');
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：verdict=unsure 清空规则', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'unsure', rules: [{ type: 'hide', selector: '.ad-slot' }]
  }));
  assert.deepEqual(r.rules, []);
});

test('LLM 输出：非 ad_missed / not_ad / unsure 整体失败', () => {
  const r = validateLLMOutput(wrap({ verdict: 'harmless', rules: [] }));
  assert.equal(r.ok, false);
});

test('LLM 输出：非法 JSON 整体失败', () => {
  assert.equal(validateLLMOutput('not json').ok, false);
  assert.equal(validateLLMOutput('').ok, false);
  assert.equal(validateLLMOutput(null).ok, false);
});

test('LLM 输出：去重（hide 与 block_domain 分别按内容）', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [
      { type: 'hide', selector: '.ad-slot' },
      { type: 'hide', selector: '.ad-slot' },
      { type: 'block_domain', domain: 'ads.example.com', resourceTypes: ['script'] },
      { type: 'block_domain', domain: 'ads.example.com', resourceTypes: ['script'] }
    ]
  }));
  assert.equal(r.rules.length, 2);
});

test('LLM 输出：最多 3 条规则', () => {
  const r = validateLLMOutput(wrap({
    verdict: 'ad_missed',
    rules: [
      { type: 'hide', selector: '.a1x' },
      { type: 'hide', selector: '.a2x' },
      { type: 'hide', selector: '.a3x' },
      { type: 'hide', selector: '.a4x' },
      { type: 'hide', selector: '.a5x' }
    ]
  }));
  assert.equal(r.rules.length, 3);
});

test('LLM 输出：explanation 剥零宽/双向控制符 + 截 240', () => {
  const long = 'x'.repeat(300);
  const r = validateLLMOutput(wrap({
    verdict: 'unsure',
    explanation: '\u200B\u202E' + long
  }));
  assert.equal(r.explanation.length, 240);
  assert.equal(r.explanation.startsWith('\u200B'), false);
  assert.equal(r.explanation.startsWith('\u202E'), false);
});

test('LLM 输出：confidence 越界被夹到 [0,1]', () => {
  const a = validateLLMOutput(wrap({ verdict: 'ad_missed', confidence: 5 }));
  const b = validateLLMOutput(wrap({ verdict: 'ad_missed', confidence: -1 }));
  const c = validateLLMOutput(wrap({ verdict: 'ad_missed', confidence: 'nan' }));
  assert.equal(a.confidence, 1);
  assert.equal(b.confidence, 0);
  assert.equal(c.confidence, 0);
});

test('LLM 输出：技术参数只接受 cosmetic / network', () => {
  const a = validateLLMOutput(wrap({ verdict: 'unsure', technique: 'cosmetic' }));
  const b = validateLLMOutput(wrap({ verdict: 'unsure', technique: 'network' }));
  const c = validateLLMOutput(wrap({ verdict: 'unsure', technique: 'run_js' }));
  assert.equal(a.technique, 'cosmetic');
  assert.equal(b.technique, 'network');
  assert.equal(c.technique, null);
});

test('BARE_TAGS 是非空集合，且包含 html/body/div/main', () => {
  assert.ok(BARE_TAGS.size > 0);
  for (const t of ['html', 'body', 'div', 'main']) assert.ok(BARE_TAGS.has(t));
});
