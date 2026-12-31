import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadModel, modelUrl, predict, validateTreeModel } from '../src/treeEval.js';
import { extractFeatures } from '../src/phishScoutFeatures.js';
import { decideNavigation, assess } from '../src/background/phishingDetector.js';

const raw = JSON.parse(fs.readFileSync(new URL('../models/baseline_tree.json', import.meta.url)));
const M = loadModel(raw);
const score = (u) => predict(M, extractFeatures(modelUrl(M, u)));

test('bundled model is valid and canonicalizes URLs', () => {
  assert.ok(validateTreeModel(raw) && raw.canonicalUrl);
});

// 上一版模型把协议当成钓鱼特征：同一网址只改 http/https，判定从 0.3% 变成 80%
test('scheme, www and root slash do not change the score', () => {
  for (const tail of ['example.org/paper/1312.6114.pdf', 'some-shop.com', 'a.github.io/login']) {
    const base = score('https://' + tail);
    for (const v of ['http://' + tail, 'https://www.' + tail]) assert.equal(score(v), base, v);
  }
  assert.equal(score('https://some-shop.com/'), score('http://some-shop.com'));
});

test('calibrated score rules only apply to canonical models', () => {
  const u = 'https://example.org/x';
  const finding = assess(u);
  assert.equal(decideNavigation(u, finding, 0.995).block, false);
  assert.equal(decideNavigation(u, finding, 0.995, true).block, true);
  assert.equal(decideNavigation(u, { ...finding, score: 2 }, 0.6, true).block, true);
  assert.equal(decideNavigation(u, { ...finding, score: 0 }, 0.6, true).block, false);
});

test('a stale cached model never shadows a newer bundled one', async () => {
  const src = fs.readFileSync(new URL('../src/background/phishModelManager.js', import.meta.url), 'utf8');
  const pick = new Function(`${src.slice(src.indexOf('export function pickModel')).replace('export ', '')}; return pickModel;`)();
  const bundled = { trainedAt: '104.20261231.0000' };
  assert.equal(pick({ trainedAt: '104.20261101.0000' }, bundled), bundled);
  assert.equal(pick({}, bundled), bundled);
  const newer = { trainedAt: '104.20270105.0000' };
  assert.equal(pick(newer, bundled), newer);
  assert.equal(pick(undefined, bundled), bundled);
  const fixed = { ...bundled, canonicalUrl: true };
  assert.equal(pick(newer, fixed), fixed); // 旧流水线模型日期更新也不能盖住
  assert.equal(pick({ ...newer, canonicalUrl: true }, fixed).trainedAt, newer.trainedAt);
});
