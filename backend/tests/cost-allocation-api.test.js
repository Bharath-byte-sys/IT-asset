'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createCostAllocationRoutes } = require('../src/modules/cost-allocation/cost-allocation.routes.js');
const { createCostAllocationService } = require('../src/modules/cost-allocation/cost-allocation.service.js');
const { readRule } = require('../src/modules/cost-allocation/cost-allocation.validation.js');
const { sampleDataEnabled, setFinancialDataClass } = require('../src/modules/finance/financial-data-class.js');
const { packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');

const origin = 'http://127.0.0.1:5173';
const base = '/api/v1/cost-allocation';
const monthly = '/subscriptions/11/ledger';

test('cost allocation permissions and CSRF separate reading, configuration, and policy-controlled posting', async t => {
  const accounts = [
    ['admin', ['dashboard.admin.view', 'settings.manage']],
    ['admin', ['dashboard.admin.view']],
    ['it_manager', ['subscriptions.view', 'subscriptions.update', 'settings.manage']],
    ['it_manager', ['subscriptions.update']],
    ['business_user', ['subscriptions.view', 'settings.manage']],
    ['admin', ['dashboard.admin.view', 'settings.manage'], true],
  ].map(([role, grants, developmentEmployeeCodeLogin], index) => ({
    token: newAuthToken(), user: { role, id: String(index + 1) }, grants, developmentEmployeeCodeLogin,
  }));
  const csrf = newAuthToken();
  const auth = {
    enabled: true, secureCookies: false, origin,
    service: { async getSession(token) { return accounts.find(account => account.token === token); } },
  };
  const loadPermissions = async (id, _role, codes) => codes.filter(code => accounts[Number(id) - 1].grants.includes(code));
  const policyService = createCostAllocationService({ database: () => assert.fail('Policy must block all database access.') });
  const calls = [];
  const service = {
    async catalog() { return { subscriptions: [], departments: [] }; },
    async rules(id) { calls.push(['rules', id]); return []; },
    overview: policyService.overview,
    async addRule(id, body, actor, audit) { calls.push(['add', id, actor, typeof audit.ipAddress === 'string']); return body; },
    async preview(id, query) { calls.push(['preview', id, query.month]); return { postingStatus: 'approval_required' }; },
    async ledger(id, query, options) {
      calls.push(['ledger', id, query.month, options]);
      return { status: 'unposted', items: [] };
    },
    post: policyService.post,
    close: policyService.close,
  };

  const app = express();
  app.use(express.json());
  app.use(base, createCostAllocationRoutes(auth, loadPermissions, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  function request(path, index, { body, verified = true, requestOrigin = origin, extraHeaders } = {}) {
    const account = accounts[index];
    const headers = { Origin: requestOrigin, ...extraHeaders };
    if (account) headers.Cookie = 'iam_session=' + account.token + '; iam_csrf=' + csrf;
    if (body) {
      headers['Content-Type'] = 'application/json';
      if (verified) headers['X-CSRF-Token'] = csrf;
    }
    return fetch('http://127.0.0.1:' + server.address().port + base + path, {
      headers, ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
  }
  assert.equal((await request('/catalog')).status, 401);
  for (const index of [3, 4, 5]) assert.equal((await request('/catalog', index)).status, 403);
  const admin = await request('/catalog', 0);
  assert.equal(admin.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await admin.json()).actions, { configure: true, post: false, close: false });
  for (const index of [1, 2]) {
    const response = await request('/catalog', index);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).actions, { configure: false, post: false, close: false });
  }
  assert.equal((await request('/overview?month=2026-12', 3)).status, 403);
  const badMonth = await request('/overview?month=2026-13', 2);
  assert.equal(badMonth.status, 400);
  assert.equal((await request('/overview?month=2026-12&extra=1', 0)).status, 400);
  const rule = '/subscriptions/11/rules';
  const body = { method: 'seat_based', effectiveFrom: '2026-11-27', targets: [] };
  assert.equal((await request(rule, 1)).status, 200);
  assert.equal((await request(rule, 1, { body })).status, 403);
  assert.equal((await request(rule, 2, { body })).status, 403);
  assert.equal((await request(rule, 0, { body, requestOrigin: 'https://example.test' })).status, 403);
  assert.equal((await request(rule, 0, { body, verified: false })).status, 403);
  assert.equal((await request(rule, 0, { body })).status, 201);
  assert.equal((await request('/subscriptions/11/preview?month=2026-12&recognitionMethod=calendar_days', 2)).status, 200);
  assert.deepEqual(await (await request(monthly + '?month=2026-12', 2)).json(), { status: 'unposted', items: [] });
  assert.equal((await request(monthly + '?month=2026-12', 4)).status, 403);
  for (const action of ['post', 'close']) {
    const pending = await request(monthly + '/' + action, 0, { body: { month: '2026-12' } });
    assert.equal(pending.status, 409);
    assert.equal((await pending.json()).error.code, 'ACCOUNTING_POLICY_APPROVAL_REQUIRED');
    const injected = await request(monthly + '/' + action, 0, { body: { month: '2026-12', approvalReference: 'client' } });
    assert.equal(injected.status, 400);
  }
  assert.deepEqual(calls, [
    ['rules', '11'], ['add', '11', '1', true], ['preview', '11', '2026-12'],
    ['ledger', '11', '2026-12', { includeActions: true, canManage: false }],
  ]);

  assert.equal((await request('/demo/catalog', 0)).status, 404);
  assert.equal((await request('/subscriptions/48/demo-preview', 0, { body: {} })).status, 404);
});

test('cost allocation overview keeps sample postings and draft estimates outside official totals', async t => {
  const compiler = knex({ client: 'mysql2' });
  const database = table => compiler(table);
  database.raw = (...args) => compiler.raw(...args);
  database.transaction = async (work, options) => {
    assert.deepEqual(options, { readOnly: true });
    return work(database);
  };
  const previouslyEnabled = sampleDataEnabled();
  setFinancialDataClass(true);
  t.after(() => { setFinancialDataClass(previouslyEnabled); return compiler.destroy(); });
  const proposed = { pricingModel: 'fixed', fixedPrice: '4.20', currency: 'USD', verified: true };
  const subscriptions = [
    { id: 11, status: 'draft', billingCycle: 'monthly', internalNotes: packDraftNotes({ purchaseDraft: proposed }, null, {
      workbookSources: [{ sourceKey: 'fixture-source', values: { Renewal: 'Monthly', 'Monthly INR Amount': 48.72 } }],
    }) },
    { id: 12, status: 'draft', billingCycle: 'monthly', internalNotes: packDraftNotes({ purchaseDraft: proposed }, null) },
    { id: 13, status: 'active', billingCycle: 'yearly', isDemo: 1 },
    { id: 14, status: 'draft', billingCycle: 'one_time' },
  ];
  const samplePeriod = (subscriptionId, fields = {}) => ({
    id: 100 + subscriptionId, subscriptionId, isCurrentTerm: 0, billingCycle: 'monthly', currency: 'INR', monthlyEquivalent: '2.50',
    effectiveFrom: '2026-10-01', serviceStart: '2026-10-01', ...fields,
  });
  const controls = [
    { subscriptionId: 12, month: '2026-10', postingId: 2, postedAt: '2026-11-01' },
    { subscriptionId: 11, month: '2026-11', postingId: 3, postedAt: '2026-12-01', closedAt: '2026-12-02' },
  ];
  let sampleReads = 0;
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    if (sql.startsWith('SELECT DATE_FORMAT(UTC_DATE()')) return [[{ today: '2026-12-07' }]];
    if (sql.includes('from `subscriptions` as `s`')) return subscriptions;
    if (sql.includes('from `subscription_financial_history` as `f`')) {
      if (bindings[0] === 'official') {
        assert.deepEqual(bindings.slice(0, 3), ['official', 'official', 13]);
        return [{ ...samplePeriod(13), isCurrentTerm: 1, billingCycle: 'yearly',
          monthlyEquivalent: null, totalAmount: '226560.00', taxAmount: '34560.00' }];
      }
      assert.deepEqual(bindings, ['sample', 'sample', 11, 12, 13, 14, 'sample']);
      return [samplePeriod(11), samplePeriod(12), samplePeriod(12, { id: 120, effectiveFrom: '2026-10-15' }),
        samplePeriod(14, { billingCycle: 'one_time' })];
    }
    if (sql.includes('from `subscription_cost_allocation_months` as `m`')) {
      sampleReads++;
      assert.match(sql, /`l`\.`posting_id` = `m`\.`id` and `l`\.`subscription_id` = `m`\.`subscription_id` and `l`\.`period_month` = `m`\.`period_month`/u);
      assert.match(sql, /`l`\.`data_class` = \? and `m`\.`period_month` = \? where `m`\.`data_class` = \?/u);
      assert.ok(sql.includes('`m`.`posted_at` is not null'));
      assert.deepEqual(bindings, ['sample', sampleReads === 1 ? '2026-11-01' : '2026-12-01', 'sample', 11, 12, 13, 14]);
      if (sampleReads !== 1) return controls;
      return [controls[0], ...['0.01', '1.99'].map((amount, index) => ({
        ...controls[1], lineId: index + 1, amount, currency: 'INR', bucket: 'allocated', departmentId: 4, departmentName: 'Engineering',
      }))];
    }
    assert.match(sql, /^select /u);
    if (sql.includes('from `subscription_cost_allocations` as `line`')) {
      assert.deepEqual(bindings.slice(2, 4), ['sample', 'sample']);
      return [];
    }
    if (sql.includes('subscription_cost_allocations') || sql.includes('subscription_cost_allocation_months')) {
      assert.equal(bindings[0], 'official');
    }
    return [];
  } });
  const service = createCostAllocationService({ database: () => database });
  const november = await service.overview({ month: '2026-11' });
  const december = await service.overview({ month: '2026-12' });
  const item = (overview, id) => overview.items.find(row => row.subscriptionId === id);
  assert.equal(sampleReads, 2);
  for (const overview of [november, december]) {
    assert.deepEqual(overview.sampleMonths, ['2026-10', '2026-11']);
    assert.deepEqual(overview.totals, { estimatedMonthly: [], posted: [], unallocated: [] });
    assert.ok(overview.items.every(row => row.isOfficial === false && row.estimate === null));
    assert.deepEqual(item(overview, 11).sampleMonths, ['2026-11']);
    assert.deepEqual(item(overview, 12).sampleMonths, ['2026-10']);
    assert.deepEqual(item(overview, 11).unverifiedEstimate, { currency: 'INR', amount: '48.72', basis: 'imported_workbook', verified: false });
    assert.deepEqual(item(overview, 12).unverifiedEstimate, { currency: 'USD', amount: '4.20', basis: 'draft_price', verified: true });
    assert.deepEqual(item(overview, 11).sampleEstimate, { currency: 'INR', amount: '2.50' });
    assert.equal(item(overview, 12).sampleEstimate, null);
    assert.deepEqual(item(overview, 13).sampleEstimate, { currency: 'INR', amount: '16000.00' });
    assert.equal(item(overview, 13).sampleEstimateIssue, null);
    assert.equal(item(overview, 14).sampleEstimate, null);
    assert.equal(item(overview, 14).sampleEstimateIssue, 'ONE_TIME_PURCHASE');
  }
  const totals = [{ currency: 'INR', amount: '2.00' }];
  assert.deepEqual(november.sample, { dataClass: 'sample', month: '2026-11', subscriptionMonthCount: 1, lineCount: 2, totals });
  assert.equal(item(november, 11).sample.status, 'closed');
  assert.deepEqual(item(november, 11).sample.amounts, [{ ...totals[0], bucket: 'allocated' }]);
  assert.deepEqual(item(november, 11).sample.departments, [{ ...totals[0], id: 4, name: 'Engineering' }]);
  assert.equal(item(november, 12).sample, null);
  assert.deepEqual(december.sample, { dataClass: 'sample', month: '2026-12', subscriptionMonthCount: 0, lineCount: 0, totals: [] });
  assert.ok(december.items.every(row => row.sample === null));
});

test('rule validation rejects duplicate departments, inexact percentage shares, and invalid manual periods', () => {
  const start = { effectiveFrom: '2028-02-01' };
  assert.deepEqual(readRule({ ...start, method: 'percentage', targets: [
    { departmentId: 1, percentage: '33.3333' }, { departmentId: 2, percentage: '66.6667' },
  ] }).targets.map(target => target.percentage), ['33.3333', '66.6667']);
  for (const body of [
    { ...start, method: 'percentage', targets: [{ departmentId: 1, percentage: '40' },
      { departmentId: 2, percentage: '50' }] },
    { ...start, method: 'percentage', targets: [{ departmentId: 1, percentage: '99.9999' }] },
    { ...start, method: 'equal', targets: [{ departmentId: 1 }, { departmentId: 1 }] },
    { ...start, method: 'seat_based', targets: [{ departmentId: 1 }] },
    { ...start, method: 'equal', targets: [{ departmentId: 1, percentage: '100' }] },
    { ...start, method: 'manual', effectiveTo: '2028-02-28', targets: [{ departmentId: 1, amount: '0.01' }] },
    { ...start, method: 'manual', effectiveTo: '2028-02-29', targets: [{ departmentId: 1, amount: 0.01 }] },
  ]) assert.throws(() => readRule(body), { code: 'INVALID_COST_ALLOCATION' });
  assert.equal(readRule({ ...start, method: 'manual', effectiveTo: '2028-02-29',
    targets: [{ departmentId: 1, amount: '123.4' }] }).targets[0].amount, '123.40');
});

test('saving Fixed Shared requires confirmed fixed pricing and preserves per-seat eligibility', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const database = table => compiler(table);
  database.raw = (...args) => compiler.raw(...args);
  let pricingModel = null;
  compiler.client.runner = query => ({ async run() {
    const { sql } = query.toSQL();
    if (sql.includes('from `subscriptions` as `s`')) return { id: 21, status: 'active', pricingModel };
    if (sql.includes('from `subscription_financial_history` as `f`')) return [];
    if (sql.includes('from `departments`')) return [{ id: 11 }];
    assert.fail('Unexpected query: ' + sql);
  } });
  const service = createCostAllocationService({ database: () => database, repository: () => ({
    async addRule(id, rule, actor, { validate }) {
      await validate(database, [rule]);
      return rule;
    },
  }) });
  const rule = { method: 'equal', targets: [{ departmentId: 11 }], effectiveFrom: '2026-12-01' };
  await assert.rejects(service.addRule('21', rule, '1'), { code: 'ALLOCATION_PRICING_MODEL_UNCONFIRMED' });
  pricingModel = 'per_seat';
  await assert.rejects(service.addRule('21', rule, '1'), { code: 'INCOMPATIBLE_COST_ALLOCATION_METHOD' });
  const seatRule = await service.addRule('21', { ...rule, method: 'seat_based', targets: [] }, '1');
  assert.equal(seatRule.method, 'seat_based');
  pricingModel = 'fixed';
  assert.equal((await service.addRule('21', rule, '1')).method, 'equal');
});

test('invalid dates, client policy input, and missing policy stop before any SQL', async () => {
  const service = createCostAllocationService({ database: () => assert.fail('Unexpected database access') });
  await assert.rejects(service.preview('1', { month: '2028-02' }), { code: 'INVALID_COST_ALLOCATION' });
  await assert.rejects(service.preview('1', { month: '2028-19', recognitionMethod: 'calendar_days' }), { code: 'INVALID_COST_ALLOCATION' });
  await assert.rejects(service.post('1', { month: '2028-02' }, '1'), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
  const incompletePolicy = createCostAllocationService({ database: () => assert.fail('Unexpected database access'),
    approvedPolicy: async () => ({ approvalReference: 'TEST-ONLY', recognitionMethod: 'calendar_days' }) });
  await assert.rejects(incompletePolicy.post('1', { month: '2028-02' }, '1'), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
});

test('overview exposes saved financial effective dates for the selected calendar month', async t => {
  const compiler = knex({ client: 'mysql2' });
  const database = table => compiler(table);
  database.raw = (...args) => compiler.raw(...args);
  database.transaction = async (work, options) => {
    assert.deepEqual(options, { readOnly: true });
    return work(database);
  };
  const wasEnabled = sampleDataEnabled();
  setFinancialDataClass(true);
  t.after(() => { setFinancialDataClass(wasEnabled); return compiler.destroy(); });
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    if (sql.startsWith('SELECT DATE_FORMAT(UTC_DATE()')) return [[{ today: '2026-12-10' }]];
    if (sql.includes('from `subscriptions` as `s`')) return [
      { id: 21, status: 'active' }, { id: 22, status: 'archived' },
      { id: 23, status: 'draft' }, { id: 24, status: 'active', isDemo: 1 },
    ];
    if (sql.includes('GREATEST(f.effective_from')) {
      const monthStart = bindings[4];
      const monthEnd = monthStart === '2026-11-01' ? '2026-11-30' : '2026-12-31';
      assert.deepEqual(bindings, ['official', 'official', 21, 22, monthStart, monthStart, monthEnd, monthEnd, monthEnd]);
      assert.match(sql, /LEAST\(COALESCE\(f.effective_to, \?\), COALESCE\(t.end_date, \?\), \?\)/u);
      return monthStart === '2026-11-01'
        ? [{ id: 81, subscriptionId: 21, effectiveFrom: '2026-10-29' }, { id: 82, subscriptionId: 22, effectiveFrom: '2026-11-04' }]
        : [{ id: 83, subscriptionId: 21, effectiveFrom: '2026-12-10' }, { id: 84, subscriptionId: 21, effectiveFrom: '2026-12-24' }];
    }
    assert.match(sql, /^select /u);
    return [];
  } });
  const service = createCostAllocationService({ database: () => database });
  const november = await service.overview({ month: '2026-11' });
  const december = await service.overview({ month: '2026-12' });
  const byId = (result, id) => result.items.find(item => item.subscriptionId === id);
  assert.deepEqual(byId(november, 21).financialPeriods, [{ id: 81, effectiveFrom: '2026-10-29' }]);
  assert.deepEqual(byId(november, 22).financialPeriods, [{ id: 82, effectiveFrom: '2026-11-04' }]);
  assert.equal(byId(november, 22).hasApplicableFinancialPeriod, true);
  assert.deepEqual(byId(december, 21).financialPeriods, [{ id: 83, effectiveFrom: '2026-12-10' }, { id: 84, effectiveFrom: '2026-12-24' }]);
  for (const id of [22, 23, 24]) assert.deepEqual(byId(december, id).financialPeriods, []);
  assert.equal(byId(december, 22).hasApplicableFinancialPeriod, false);
});
