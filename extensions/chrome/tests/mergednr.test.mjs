import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeDomainRules } from '../../../scripts/merge-dnr.mjs';

const block = (id, urlFilter, extra = {}) => ({ id, priority: 1, action: { type: 'block' }, condition: { urlFilter, ...extra } });

test('merges only rules whose conditions are identical', () => {
  const out = mergeDomainRules([
    block(9, '||a.com^'), block(10, '||b.com^'),
    block(11, '||c.com^', { domainType: 'thirdParty' }), block(12, '||d.com/path'),
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0].condition, { requestDomains: ['a.com', 'b.com'] });
  assert.deepEqual(out[1].condition, { domainType: 'thirdParty', requestDomains: ['c.com'] });
  assert.equal(out[2].condition.urlFilter, '||d.com/path');
  assert.deepEqual(out.map((r) => r.id), [1, 2, 3]);
});
