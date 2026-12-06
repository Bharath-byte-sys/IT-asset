'use strict';

// Demo Preview read model: DEMO-labelled, read-only, and filtered to the caller's organization grants.
const assert = require('node:assert/strict');
const test = require('node:test');
const { buildPreview, inScope } = require('../src/modules/demo-preview/demo-preview.service.js');
const { createBusinessDashboardService } = require('../src/modules/dashboard/business-dashboard.service.js');

const departments = {
  1: { departmentId: 1, departmentName: 'Dept A', divisionId: 10, divisionName: 'Div A', buhId: 100, buhName: 'BUH A' },
  2: { departmentId: 2, departmentName: 'Dept B', divisionId: 20, divisionName: 'Div B', buhId: 200, buhName: 'BUH B' },
};
const line = (key, departmentId, amount, currency = 'INR') => ({
  key, departmentId, divisionId: departments[departmentId].divisionId, buhId: departments[departmentId].buhId,
  basis: 'percentage', bucket: 'allocated', amount, currency, isLocked: false, remapped: false,
});
const scenario = (ref, subscriptionId, lines, extra = {}) => ({
  scenarioRef: ref, scenarioName: ref, scenarioStatus: 'active', subscriptionId, organizationSource: 'organization_wide',
  allocationDepartmentId: null, ownerSelectedMatch: false, terms: [{ key: 'T' + subscriptionId }],
  postedMonths: lines.length ? [{ periodMonth: '2026-11', status: 'posted', lines }] : [],
  approvals: [{ key: 'A1', status: 'approved', decidedAt: '2026-11-01', readOnly: true }],
  adjustments: [], licensePools: [{ key: 'P1', assignable: false }], financialHistory: [], invoices: [],
  documents: [{ key: 'D1', originalFilename: 'x.pdf', storageKey: 'secret/path.pdf', sha256: 'a' }],
  allocationRules: [], ...extra,
});
const record = {
  dataClass: 'DEMO', label: 'DEMO', counts: { scenarios: 3 }, totals: { invoiced: { INR: '300.00' } },
  scenarios: [
    scenario('DEMO-SUB-001', 45, [line('L1', 1, '100.00'), line('L2', 2, '50.50')]),
    scenario('DEMO-SUB-002', 40, [line('L3', 2, '25.00', 'USD')]),
    scenario('DEMO-SUB-003', 99, [line('L4', 1, '1.00')]),
  ],
};
const subscriptions = [
  { id: 45, subscriptionName: 'O365', status: 'draft', vendorName: 'V', productName: 'P', departmentId: null },
  { id: 40, subscriptionName: 'Slack', status: 'draft', vendorName: 'V', productName: 'P', departmentId: 2 },
];

// Minimal chainable stand-in for the knex calls the read model makes.
function fakeDb(settingRow = { setting_value: JSON.stringify(record), revision: 3 }) {
  const db = table => {
    const chain = { ids: null };
    for (const method of ['where', 'join', 'leftJoin']) chain[method] = () => chain;
    chain.whereIn = (_column, ids) => { chain.ids = ids.map(Number); return chain; };
    chain.first = async () => (table === 'app_settings' ? settingRow : undefined);
    chain.select = async () => {
      if (table.startsWith('subscriptions')) return subscriptions.filter(row => chain.ids.includes(row.id));
      if (table.startsWith('departments')) return chain.ids.map(id => departments[id]).filter(Boolean);
      throw new Error('unexpected table ' + table);
    };
    return chain;
  };
  db.raw = sql => sql;
  return db;
}

test('inScope applies BUH, division and department grants with OR semantics', () => {
  const org = { buhId: 100, divisionId: 10, departmentId: 1 };
  assert.equal(inScope(null, org), true);
  assert.equal(inScope([{ level: 'buh', id: 100 }], org), true);
  assert.equal(inScope([{ level: 'division', id: 10 }], org), true);
  assert.equal(inScope([{ level: 'department', id: 1 }], org), true);
  assert.equal(inScope([{ level: 'buh', id: 200 }, { level: 'department', id: 2 }], org), false);
});

test('staff preview is DEMO, excluded from official reporting, and reports missing subscriptions', async () => {
  const preview = await buildPreview(fakeDb());
  assert.equal(preview.dataClass, 'DEMO');
  assert.equal(preview.officialReporting, 'excluded');
  assert.equal(preview.scope, 'all');
  assert.deepEqual(preview.scenarios.map(row => row.subscription.id), [45, 40]);
  assert.deepEqual(preview.integrity.issues, ['DEMO-SUB-003: main subscription #99 no longer exists.']);
  assert.deepEqual(preview.totals.posted, [{ currency: 'INR', amount: '150.50' }, { currency: 'USD', amount: '25.00' }]);
  assert.equal(preview.scenarios[0].documents[0].storageKey, undefined, 'storage paths are never exposed');
  assert.equal(preview.scenarios[0].licensePools[0].assignable, false);
  assert.equal(preview.scenarios[0].approvalStatus.readOnly, true);
  assert.equal(preview.scenarios[1].organization.buhId, 200, 'main subscription ownership drives the organization');
});

test('BUH preview contains only lines inside the grant and no document or contract details', async () => {
  const preview = await buildPreview(fakeDb(), { grants: [{ level: 'buh', id: 100 }], includeDetails: false });
  assert.equal(preview.scope, 'authorized_organization');
  assert.equal(preview.counts, undefined);
  assert.equal(preview.totals.invoiced, undefined);
  assert.deepEqual(preview.scenarios.map(row => row.scenarioRef), ['DEMO-SUB-001']);
  assert.deepEqual(preview.scenarios[0].lines.map(row => row.key), ['L1']);
  assert.equal(preview.scenarios[0].documents, undefined);
  assert.deepEqual(preview.totals.posted, [{ currency: 'INR', amount: '100.00' }]);
  assert.deepEqual(preview.breakdown.buhs.map(row => row.id), [100]);

  const other = await buildPreview(fakeDb(), { grants: [{ level: 'buh', id: 200 }], includeDetails: false });
  assert.deepEqual(other.scenarios.map(row => row.scenarioRef), ['DEMO-SUB-001', 'DEMO-SUB-002']);
  assert.deepEqual(other.scenarios.flatMap(row => row.lines).map(row => row.key), ['L2', 'L3']);

  const none = await buildPreview(fakeDb(), { grants: [{ level: 'buh', id: 300 }], includeDetails: false });
  assert.deepEqual(none.scenarios, []);
  assert.deepEqual(none.totals.posted, []);
});

test('missing or non-DEMO record is reported as unavailable', async () => {
  assert.equal((await buildPreview(fakeDb(null))).available, false);
  const official = await buildPreview(fakeDb({ setting_value: JSON.stringify({ ...record, dataClass: 'OFFICIAL' }), revision: 1 }));
  assert.equal(official.available, false);
});

test('BUH dashboard demo preview passes the caller grants and rejects filters', async () => {
  const grants = [{ level: 'buh', id: 100 }];
  const calls = [];
  const access = { withBusinessDashboardAccess: (_session, work) => work('trx', grants) };
  const service = createBusinessDashboardService(access, undefined, undefined, undefined, undefined, undefined, undefined,
    async (transaction, received) => { calls.push([transaction, received]); return { dataClass: 'DEMO' }; });
  assert.deepEqual(await service.getDemoPreview({}, {}), { dataClass: 'DEMO' });
  assert.deepEqual(calls, [['trx', grants]]);
  assert.throws(() => service.getDemoPreview({}, { buhId: '200' }), error => error.status === 400 || /filter/i.test(error.message));
});
