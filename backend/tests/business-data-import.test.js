'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan } = require('../src/scripts/business-import/plan.js');
const { applyPlan } = require('../src/scripts/business-import/apply.js');

const department = {
  id: 31, department_name: 'Engineering', status: 'active', division_id: 21, division_status: 'active',
  buh_id: 11, buh_status: 'Active',
};
const eligibleCenter = { id: 41, cost_center_code: 'CC-ENG', department_id: department.id, status: 'active' };
const subscription = {
  rowNumber: 2, key: 'FIX-SUB', subscriptionName: 'Engineering Tools', vendorName: 'Fixture Vendor',
  productName: 'Fixture Product', scopeType: 'department', scopeName: 'Engineering', billingCycle: 'monthly',
  startDate: '2026-01-01', costCenterCode: 'cc-eng',
};

function snapshot(overrides = {}) {
  return {
    today: '2026-06-01', vendors: [{ id: 1, vendor_name: 'Fixture Vendor', status: 'active' }],
    products: [{ id: 2, vendor_id: 1, product_name: 'Fixture Product', status: 'active', category_name: 'Software' }],
    departments: [department], divisions: [], buhs: [], costCenters: [eligibleCenter], subscriptions: [],
    categories: [], licenseTypes: [], employees: [], users: [], pools: [], allocations: [], invoices: [], rules: [], pricing: [],
    ...overrides,
  };
}

function dryRun(data, overrides) {
  return buildPlan({ data, issues: [] }, snapshot(overrides));
}

test('business import rejects unknown, inactive, archived and wrong-department Cost Center codes', async t => {
  for (const [label, costCenters, message] of [
    ['unknown', [], /not found/],
    ['inactive', [{ ...eligibleCenter, status: 'inactive' }], /active, unarchived/],
    ['archived', [{ ...eligibleCenter, archived_at: '2026-05-01' }], /active, unarchived/],
    ['wrong department', [{ ...eligibleCenter, department_id: 32 }], /different department/],
  ]) {
    await t.test(label, () => {
      const result = dryRun({ subscriptions: [subscription] }, { costCenters });
      assert.equal(result.ready, false);
      assert.equal(result.issues.length, 1);
      assert.equal(result.issues[0].field, 'Cost Center Code');
      assert.match(result.issues[0].message, message);
    });
  }
});

test('business import requires a valid department hierarchy and accepts active workbook centers', () => {
  const blocked = dryRun({ subscriptions: [subscription] }, {
    departments: [{ ...department, division_archived_at: '2026-05-01' }],
  });
  assert.equal(blocked.ready, false);
  assert.match(blocked.issues[0].message, /active Department/);

  const costCenter = {
    rowNumber: 2, costCenterCode: 'CC-ENG', costCenterName: 'Engineering Center', departmentName: 'Engineering', status: 'active',
  };
  const newCenter = dryRun({ costCenters: [costCenter], subscriptions: [subscription] }, { costCenters: [] });
  assert.equal(newCenter.ready, true);
  assert.equal(newCenter.plan.costCenters[0].action, 'create');
  assert.equal(newCenter.plan.subscriptions[0].scopeId, department.id);
});

test('business import keeps an unchanged archived assignment on an existing subscription skip', () => {
  const result = dryRun({ subscriptions: [subscription] }, {
    costCenters: [{ ...eligibleCenter, status: 'inactive', archived_at: '2026-05-01' }],
    subscriptions: [{ id: 51, status: 'draft', subscription_reference_id: subscription.key,
      department_id: department.id, cost_center_id: eligibleCenter.id }],
  });
  assert.equal(result.ready, true);
  assert.equal(result.plan.subscriptions[0].action, 'skip');
});

test('business import refuses an opening purchase with an archived saved Cost Center', () => {
  const result = dryRun({
    subscriptions: [subscription],
    purchases: [{
      rowNumber: 2, key: subscription.key, planName: 'Fixture Plan', licenseTypeCode: 'NAMED', purchasedQuantity: '1',
      pricingModel: 'per_seat', unitPrice: '1.00', currency: 'INR', billingCycle: 'monthly',
      effectiveFrom: '2026-06-01', renewalDate: '2026-07-01', reason: 'Contract verified', verified: 'Yes',
    }],
  }, {
    costCenters: [{ ...eligibleCenter, status: 'inactive', archived_at: '2026-05-01' }],
    licenseTypes: [{ id: 1, code: 'NAMED', name: 'Named Seat', status: 'active' }],
    subscriptions: [{ id: 51, status: 'draft', subscription_reference_id: subscription.key,
      department_id: department.id, cost_center_id: eligibleCenter.id }],
  });
  assert.equal(result.ready, false);
  assert.ok(result.issues.some(issue => issue.sheet === '7 Purchases' && /saved Cost Center/.test(issue.message)));
});

test('business import apply rechecks a supplied code before POST and preserves deliberate omission', async t => {
  for (const [label, code, center, expected] of [
    ['unavailable at apply time', 'cc-eng', undefined, 'failed'],
    ['still available', 'cc-eng', { id: eligibleCenter.id }, 'created as Draft'],
    ['omitted from the workbook', null, undefined, 'created as Draft'],
  ]) {
    await t.test(label, async () => {
      const result = dryRun({ subscriptions: [{ ...subscription, costCenterCode: code }] });
      assert.equal(result.ready, true);
      const lookups = [];
      const db = table => ({
        whereRaw(sql, values) { if (table === 'cost_centers as c') lookups.push({ sql, values }); return this; },
        modify(filter, alias) { assert.equal(filter.name, 'eligibleCostCenter'); assert.equal(alias, 'c'); return this; },
        where(column, value) { assert.equal(column, 'c.department_id'); assert.equal(value, department.id); return this; },
        async first() {
          return { vendors: { id: 1 }, products: { id: 2 }, 'cost_centers as c': center }[table];
        },
      });
      const posted = [];
      const client = { async post(path, body) { posted.push({ path, body }); } };
      const outcome = await applyPlan({ plan: result.plan, db, client });
      assert.equal(outcome.results[0].outcome, expected);
      if (code) assert.deepEqual(lookups, [{ sql: 'TRIM(c.cost_center_code) = ?', values: ['CC-ENG'] }]);
      else assert.equal(lookups.length, 0);
      if (expected === 'failed') {
        assert.deepEqual(posted, []);
        assert.match(outcome.results[0].detail, /Cost Center Code "cc-eng"/);
      } else {
        assert.equal(posted.length, 1);
        assert.equal(posted[0].path, '/subscriptions');
        assert.equal(posted[0].body.costCenterId, center?.id);
        if (!code) assert.equal(Object.hasOwn(posted[0].body, 'costCenterId'), false);
      }
    });
  }
});
