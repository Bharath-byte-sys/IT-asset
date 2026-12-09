'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { calculateDepreciation } = require('../src/modules/physical-assets/asset-depreciation-calculation.js');
const { createAssetDepreciationService, readPolicyInput } = require('../src/modules/physical-assets/asset-depreciation.service.js');
const { createAssetDepreciationRoutes } = require('../src/modules/physical-assets/asset-depreciation.routes.js');

const fixture = Object.freeze({ capitalizedCost: '100000.00', residualValue: '10000.00', life: 60,
  method: 'straight_line', wdvRate: null, frequency: 'monthly', startDate: '2026-04-01', financialYearStartMonth: 4 });

test('straight-line schedule produces the PRD monthly and fiscal year amounts', () => {
  const monthly = calculateDepreciation(fixture);
  assert.equal(monthly.length, 60);
  assert.deepEqual(monthly[0], { periodStart: '2026-04-01', periodEnd: '2026-04-30', financialYear: '2026-27',
    openingBookValue: '100000.00', depreciationAmount: '1500.00', accumulatedDepreciation: '1500.00', closingBookValue: '98500.00' });
  assert.equal(monthly[12].financialYear, '2027-28');
  assert.equal(monthly.at(-1).closingBookValue, '10000.00');
  const annual = calculateDepreciation({ ...fixture, frequency: 'yearly' });
  assert.equal(annual.length, 5);
  assert.equal(annual[0].periodEnd, '2027-03-31');
  assert.equal(annual[0].depreciationAmount, '18000.00');
  assert.equal(annual.at(-1).accumulatedDepreciation, '90000.00');
  const quarterly = calculateDepreciation({ ...fixture, frequency: 'quarterly' });
  assert.equal(quarterly.length, 20);
  assert.equal(quarterly[0].depreciationAmount, '4500.00');
});

test('closed financial periods split mid-month starts and reconcile half-cent rounding to the residual floor', () => {
  const partial = calculateDepreciation({ ...fixture, capitalizedCost: '310.00', residualValue: '0.00',
    life: 1, startDate: '2027-01-16' });
  assert.deepEqual(partial.map(period => [period.periodStart, period.periodEnd, period.depreciationAmount, period.closingBookValue]), [
    ['2027-01-16', '2027-01-31', '160.00', '150.00'],
    ['2027-02-01', '2027-02-15', '150.00', '0.00'],
  ]);
  const fiscal = calculateDepreciation({ ...fixture, frequency: 'yearly', life: 12, startDate: '2026-01-01' });
  assert.deepEqual(fiscal.map(row => [row.financialYear, row.depreciationAmount]), [['2025-26', '22500.00'], ['2026-27', '67500.00']]);
  const pennies = calculateDepreciation({ ...fixture, capitalizedCost: '0.03', residualValue: '0.01', life: 4 });
  assert.deepEqual(pennies.map(period => period.depreciationAmount), ['0.01', '0.00', '0.01', '0.00']);
  assert.equal(pennies.at(-1).closingBookValue, '0.01');
});

test('zero depreciation and large exact decimals never use a fallback amount', () => {
  const zero = calculateDepreciation({ ...fixture, capitalizedCost: '10000.00' })[0];
  assert.equal(zero.depreciationAmount, '0.00');
  assert.equal(zero.accumulatedDepreciation, '0.00');
  assert.equal(zero.closingBookValue, '10000.00');
  const large = calculateDepreciation({ ...fixture, capitalizedCost: '9999999999999999.99', residualValue: '0.01', life: 2 });
  assert.deepEqual(large.map(x => x.depreciationAmount), ['4999999999999999.99', '4999999999999999.99']);
  assert.equal(large[1].closingBookValue, '0.01');
});

test('written-down value follows the specified annual rate and does not cross the residual', () => {
  const wdv = calculateDepreciation({ ...fixture, method: 'written_down_value', wdvRate: '20.00', frequency: 'yearly' });
  assert.deepEqual(wdv.slice(0, 2).map(period => [period.depreciationAmount, period.closingBookValue]),
    [['20000.00', '80000.00'], ['16000.00', '64000.00']]);
  const floored = calculateDepreciation({ ...fixture, method: 'written_down_value', wdvRate: '100.00', frequency: 'yearly' });
  assert.equal(floored[0].closingBookValue, '10000.00');
  assert.equal(floored[1].depreciationAmount, '0.00');
});

test('missing cost, invalid dates and incomplete finance policy are rejected explicitly', () => {
  assert.throws(() => calculateDepreciation({ ...fixture, capitalizedCost: null }), { status: 400 });
  assert.throws(() => calculateDepreciation({ ...fixture, residualValue: '' }), { status: 400 });
  assert.throws(() => calculateDepreciation({ ...fixture, startDate: '2026-02-31' }), { status: 400 });
  assert.throws(() => calculateDepreciation({ ...fixture, method: 'written_down_value' }), { status: 400 });
  const draft = { name: 'Fixture', method: 'straight_line', usefulLifeMonths: 60, frequency: 'monthly', residualValuePercent: '10',
    financialYearStartMonth: 4, effectiveDate: '2026-04-01' };
  assert.equal(readPolicyInput(draft).row.financial_year_start_month, 4);
  for (const missing of ['effectiveDate', 'financialYearStartMonth', 'residualValuePercent', 'usefulLifeMonths', 'frequency']) {
    assert.throws(() => readPolicyInput({ ...draft, [missing]: null }), { status: 400 });
  }
  assert.throws(() => readPolicyInput({ ...draft, financialYearStartMonth: 0 }), { status: 400 });
  assert.throws(() => readPolicyInput({ ...draft, status: 'active' }), { status: 400 });
});

test('disabled posting refuses to open a transaction even with an otherwise valid request', () => {
  const service = createAssetDepreciationService({ postingEnabled: () => false,
    database() { assert.fail('A disabled posting request reached MySQL.'); } });
  assert.throws(() => service.post('1', { periodStart: '2026-04-01' }, { actorUserId: 1 }),
    { status: 403, code: 'DEPRECIATION_POSTING_DISABLED' });
});

test('depreciation endpoints enforce Admin, financial permissions, and CSRF', async t => {
  const origin = 'http://127.0.0.1:5173';
  const all = ['physical-assets.view', 'physical-assets.masters', 'settings.manage'];
  const accounts = new Map([
    ['admin', 'admin', all], ['adminMasters', 'admin', all.slice(0, 2)], ['adminView', 'admin', all.slice(0, 1)],
    ['manager', 'it_manager', all], ['buh', 'business_user', all],
  ].map(([name, role, grants], index) => [name, { token: newAuthToken(), user: { id: String(index + 1), role }, grants }]));
  const events = [];
  const service = {
    overview: async () => ({ policies: [], postingEnabled: false }),
    addPolicy: async () => ({ id: 5 }),
    decidePolicy: async (id, action) => { events.push([id, action]); return { id: Number(id) }; },
    preview: async () => ({ id: null, status: 'preview' }),
    post: async id => { events.push([id, 'post']); return { item: { id: Number(id) }, alreadyPosted: false }; },
  };
  const auth = { enabled: true, origin, secureCookies: false,
    service: { getSession: async token => [...accounts.values()].find(account => account.token === token) } };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createAssetDepreciationRoutes(auth, async (id, _role, requested) =>
    requested.filter(permission => [...accounts.values()].some(account => account.user.id === id && account.grants.includes(permission))), service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  await once(server, 'listening');

  async function call(path, name, { method = 'GET', csrf = true } = {}) {
    const account = accounts.get(name);
    const proof = newAuthToken();
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/physical-assets/depreciation' + path, {
      method,
      headers: { Origin: origin, ...(account ? { Cookie: 'iam_session=' + account.token + '; iam_csrf=' + proof } : {}),
        ...(csrf ? { 'X-CSRF-Token': proof } : {}), 'Content-Type': 'application/json' },
      ...(method !== 'GET' ? { body: '{}' } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await call('', null)).status, 401);
  assert.equal((await call('', 'manager')).status, 403);
  assert.equal((await call('', 'buh')).status, 403);
  assert.deepEqual((await call('', 'adminMasters')).data.actions, { manage: true, approve: false, post: false });
  assert.equal((await call('/policies', 'adminMasters', { method: 'POST' })).status, 201);
  assert.equal((await call('/policies', 'admin', { method: 'POST', csrf: false })).status, 403);
  assert.equal((await call('/policies/5/approve', 'adminMasters', { method: 'POST' })).status, 403);
  assert.equal((await call('/policies/5/approve', 'admin', { method: 'POST' })).status, 200);
  assert.equal((await call('/preview', 'adminView', { method: 'POST' })).status, 200);
  assert.equal((await call('/schedules/1/post', 'admin', { method: 'POST', csrf: false })).status, 403);
  assert.equal((await call('/schedules/1/post', 'admin', { method: 'POST' })).status, 200);
  assert.deepEqual(events, [['5', 'approve'], ['1', 'post']]);
});


test('an early calendar date keeps a four-digit fiscal year', () => {
  const periods = calculateDepreciation({ ...fixture, startDate: '1000-01-01', life: 1 });
  assert.equal(periods[0].financialYear, '0999-00');
});

test('posting rejects a changed calculated period even when its opening balance still matches', async () => {
  const schedule = {
    id: 5, asset_id: 4, policy_id: 3, method: 'straight_line', depreciable_cost: '100000.00',
    residual_value: '10000.00', useful_life_months: 60, wdv_rate_percent: null,
    frequency: 'monthly', start_date: '2026-04-01', status: 'active',
  };
  const asset = { id: 4, status: 'available', data_class: 'official', capitalization_status: 'capitalized',
    capitalized_cost: '100000.00', currency: 'INR' };
  const calculated = { id: 13, period_start: '2026-04-01', period_end: '2026-04-30', financial_year: '2026-27',
    opening_book_value: '100000.00', depreciation_amount: '1500.00', closing_book_value: '98500.00',
    accumulated_depreciation: '1500.00' };
  for (const changed of [
    { depreciation_amount: '1600.00', closing_book_value: '98400.00' },
    { accumulated_depreciation: '1501.00' },
    { financial_year: '2027-28' },
    { period_end: '2026-05-01' },
  ]) {
    // This transaction double contains no persisted company or financial records.
    const reads = [
      ['asset_depreciation_schedules', schedule], ['physical_assets', asset],
      ['asset_depreciation_schedules', schedule], ['asset_depreciation_entries', null],
      ['asset_depreciation_entries', { ...calculated, ...changed }], ['depreciation_policies', { id: 3, status: 'active' }],
      ['app_settings', { setting_value: { status: 'approved', effectiveDate: '2026-04-01', approvalReference: 'unit-test',
        approvedBy: 1, approvedAt: '2026-04-01' } }],
      ['app_settings', { setting_value: { currency: 'INR', financialYearStartMonth: 4 } }],
      ['asset_depreciation_entries', null], ['asset_depreciation_entries', null], ['asset_depreciation_entries', null],
    ];
    const db = table => ({
      where() { return this; }, whereIn() { return this; }, forUpdate() { return this; }, orderBy() { return this; },
      clone() { return this; },
      first() { return this; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          const [expected, value] = reads.shift();
          assert.equal(table, expected);
          return value;
        }).then(resolve, reject);
      },
      update() { assert.fail('The invalid period reached the posting write.'); },
    });
    db.raw = async () => [[{ utc_today: '2026-12-09' }]];
    db.transaction = async work => work(db);
    const service = createAssetDepreciationService({ database: () => db, postingEnabled: () => true });
    await assert.rejects(service.post('5', { periodStart: '2026-04-01' }, { actorUserId: 1 }),
      { status: 409, code: 'DEPRECIATION_PERIOD_CHANGED' });
    assert.deepEqual(reads, []);
  }
});
