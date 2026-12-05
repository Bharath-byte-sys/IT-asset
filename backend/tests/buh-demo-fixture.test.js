'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { splitByWeights, readSourceCost, monthRange, scenarios } = require('../src/scripts/setup-buh-demo-fixture.js');
const { readBusinessDemoExpenditure } = require('../src/modules/reports/official-expenditure.repository.js');
const { buhDemoReason, fixtureFinancialReason, buhDemoApprovalReference } = require('../src/config/dashboard-finance-fixture.js');

test('demo allocation splits reconcile exactly to the paisa', () => {
  for (const [amount, weights] of [[1074286_7n, [20n, 10n, 25n, 15n, 12n, 10n, 8n]], [1237600n, [1n, 1n, 1n, 1n, 1n, 1n, 1n]],
    [2383775n, [1n, 1n, 1n, 1n, 1n, 1n, 1n]], [349000n, [1n, 1n, 1n, 1n, 1n, 1n, 1n, 1n]], [1n, [1n, 1n, 1n]]]) {
    const parts = splitByWeights(amount, weights);
    assert.equal(parts.reduce((sum, part) => sum + part, 0n), amount);
    assert.ok(parts.every(part => part >= 0n));
  }
});

test('demo markers are recognised by every official demo exclusion', () => {
  assert.ok(buhDemoReason.startsWith(fixtureFinancialReason));
  assert.ok(buhDemoApprovalReference.startsWith('DASHBOARD-FIXTURE-NOT-ACTUAL-'));
  assert.equal(new Set(scenarios.map(scenario => scenario.key)).size, scenarios.length);
});

test('source prices are read from the Draft notes and months stop before the current month', () => {
  assert.deepEqual(readSourceCost('{"sourceCost":{"currency":"INR","monthlyAmount":"1416.00"}}'), { currency: 'INR', monthlyAmount: '1416.00' });
  assert.equal(readSourceCost('not json'), null);
  assert.deepEqual(monthRange('2026-03'), ['2026-01', '2026-02', '2026-03']);
});

test('the demo reader is unavailable outside the dedicated fixture database', async () => {
  const db = () => assert.fail('The main database must not be queried for demo data.');
  db.raw = () => assert.fail('The main database must not be queried for demo data.');
  assert.equal(await readBusinessDemoExpenditure(db, [], {}), null);
});
