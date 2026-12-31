import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compile, parseRule } from '../../../scripts/build-filterlists.mjs';

test('unsupported modifiers skip the whole rule', () => {
  for (const l of ['||a.com^$redirect-rule=noopjs', '||a.com^$csp=x', '||a.com^$popup', '||a.com^$document',
    '@@||a.com^$elemhide', '||a.com^$domain=~x.*', 'a.com##.ad', '/ads[0-9]+/']) {
    assert.equal(parseRule(l), null, l);
  }
});

test('options map to DNR conditions', () => {
  const r = parseRule('||ads.example.com^$third-party,script,domain=a.com|~b.a.com');
  assert.deepEqual(r.condition, { domainType: 'thirdParty', resourceTypes: ['script'],
    initiatorDomains: ['a.com'], excludedInitiatorDomains: ['b.a.com'] });
});

test('grouping, badfilter, protected domains and exceptions', () => {
  const { rules } = compile(['||x-ads.com^\n||y-ads.com^\n||google.com^\n||z.com^\n||z.com^$badfilter\n@@||ok.com/ad.js'],
    { protectedDomains: new Set(['google.com']) });
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0].condition.requestDomains, ['x-ads.com', 'y-ads.com']);
  assert.equal(rules[1].action.type, 'allow');
  assert.ok(rules[1].priority > rules[0].priority);
});

test('shipped rulesets never block a protected domain unconditionally', () => {
  const protectedDomains = fs.readFileSync(new URL('../../../scripts/protected_domains.txt', import.meta.url), 'utf8')
    .split('\n').filter((l) => l && !l.startsWith('#'));
  for (const f of ['regional', 'ads-extra', 'trackers-extra']) {
    for (const r of JSON.parse(fs.readFileSync(new URL(`../rules/${f}.json`, import.meta.url)))) {
      if (r.action.type !== 'block' || r.condition.initiatorDomains) continue;
      for (const d of r.condition.requestDomains || []) assert.ok(!protectedDomains.includes(d), `${f}: ${d}`);
    }
  }
});
