'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createFinancialReadService, readDashboardFinancialSummary } = require('../src/modules/finance/financial-read.service.js');
const { createLicenseAllocationRoutes } = require('../src/modules/licenses/license-allocation.routes.js');
const { createSubscriptionRoutes } = require('../src/modules/subscriptions/subscription.routes.js');

test('financial routes require staff financial permissions and keep development and BUH access closed', async t => {
  const origin = 'http://127.0.0.1:5173';
  const accounts = [
    ['admin', ['dashboard.admin.view', 'licenses.view']],
    ['it_manager', ['subscriptions.view', 'licenses.view']],
    ['it_manager', ['licenses.view']],
    ['it_manager', ['subscriptions.view']],
    ['business_user', ['subscriptions.view', 'licenses.view']],
    ['it_manager', ['subscriptions.view', 'licenses.view'], true],
  ].map(([role, grants, developmentEmployeeCodeLogin], index) => ({
    token: newAuthToken(), user: { role, id: String(index + 1) }, grants, developmentEmployeeCodeLogin,
  }));
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return accounts.find(account => account.token === token); } },
  };
  const loadPermissions = async (id, _role, requested) => requested.filter(code => accounts[Number(id) - 1].grants.includes(code));
  const finance = {
    subscription: (id, query) => ({ subscriptionId: Number(id), previewMonth: query.month ?? null }),
    pool: id => ({ subscriptionId: 1, poolId: Number(id) }),
  };
  const app = express();
  app.use('/api/v1', createSubscriptionRoutes(auth, loadPermissions, {}, finance));
  app.use('/api/v1', createLicenseAllocationRoutes(auth, loadPermissions, {}, {}, {}, finance));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  function request(path, index) {
    const headers = { Origin: origin };
    if (accounts[index]) headers.Cookie = 'iam_session=' + accounts[index].token;
    return fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + path, { headers });
  }
  const subscriptionPath = '/subscriptions/1/financial';
  const poolPath = '/licenses/pools/2/financial';
  for (const path of [subscriptionPath, poolPath]) {
    assert.equal((await request(path)).status, 401);
    assert.equal((await request(path, 0)).status, 200);
    assert.equal((await request(path, 1)).status, 200);
    assert.equal((await request(path, 2)).status, 403);
    assert.equal((await request(path, 4)).status, 403);
    assert.equal((await request(path, 5)).status, 403);
  }
  assert.equal((await request(subscriptionPath, 3)).status, 200);
  assert.equal((await request(poolPath, 3)).status, 403);
  const preview = await request(subscriptionPath + '?month=2025-04&recognitionMethod=calendar_days', 1);
  assert.equal(preview.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await preview.json(), { subscriptionId: 1, previewMonth: '2025-04' });
  assert.deepEqual(await (await request(poolPath, 0)).json(), { subscriptionId: 1, poolId: 2 });
});

test('invalid financial previews and identifiers fail before a database connection', async () => {
  const service = createFinancialReadService(() => assert.fail('Invalid requests must not open MySQL.'));
  for (const query of [
    { month: '2025-04' }, { month: '2025-13', recognitionMethod: 'calendar_days' },
    { month: ['2025-04', '2025-05'], recognitionMethod: 'calendar_days' },
    { month: '2025-04', recognitionMethod: 'unapproved' },
    { month: '2025-04', recognitionMethod: 'calendar_days', extra: '1' },
  ]) {
    await assert.rejects(service.subscription('1', query), { status: 400, code: 'INVALID_FINANCIAL_PREVIEW' });
  }
  await assert.rejects(service.subscription('0'), { status: 400, code: 'INVALID_SUBSCRIPTION_ID' });
  await assert.rejects(service.pool('4294967296'), { status: 400, code: 'INVALID_LICENSE_ALLOCATION' });
});

async function createFixtureTables(db) {
  const definitions = [
    ['employees', 'id INT UNSIGNED PRIMARY KEY, full_name VARCHAR(255) NOT NULL'],
    ['users', 'id INT UNSIGNED PRIMARY KEY, employee_id INT UNSIGNED'],
    ['product_categories', 'id INT UNSIGNED PRIMARY KEY, category_name VARCHAR(80) NOT NULL'],
    ['products', 'id INT UNSIGNED PRIMARY KEY, category_id INT UNSIGNED NOT NULL'],
    ['subscriptions', 'id INT UNSIGNED PRIMARY KEY, product_id INT UNSIGNED NOT NULL, subscription_reference_id VARCHAR(100), pricing_model VARCHAR(30), status VARCHAR(30) NOT NULL'],
    ['license_types', 'id INT UNSIGNED PRIMARY KEY, status VARCHAR(30) NOT NULL'],
    ['subscription_license_pools', 'id INT UNSIGNED PRIMARY KEY, subscription_id INT UNSIGNED NOT NULL, license_type_id INT UNSIGNED NOT NULL, purchased_quantity INT UNSIGNED NOT NULL, status VARCHAR(30) NOT NULL'],
    ['license_allocations', 'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, license_pool_id INT UNSIGNED NOT NULL, status VARCHAR(30) NOT NULL, active_seat_number INT UNSIGNED'],
  ];
  for (const [name, columns] of definitions) await db.raw('CREATE TABLE ?? (' + columns + ') ENGINE=InnoDB', [name]);
  const financeMigrations = [
    require('../database/migrations/20261123000006_create_subscription_terms.cjs'),
    require('../database/migrations/20261123000007_create_subscription_financial_history.cjs'),
    require('../database/migrations/20261123000008_create_subscription_invoices.cjs'),
    require('../database/migrations/20261123000009_create_subscription_renewals.cjs'),
    require('../database/migrations/20261127050001_financial_period_inputs.cjs'),
    require('../database/migrations/20261128000002_add_subscription_commercial_fields.cjs'),
  ];
  for (const migration of financeMigrations) await migration.up(db);
}

async function seedFixture(db) {
  const [[{ today, tomorrow }]] = await db.raw("SELECT UTC_DATE() AS today, DATE_ADD(UTC_DATE(), INTERVAL 1 DAY) AS tomorrow");
  await db('employees').insert({ id: 1, full_name: 'Fixture Finance Actor' });
  await db('users').insert({ id: 1, employee_id: 1 });
  await db('product_categories').insert([
    { id: 1, category_name: 'Fixture Software' }, { id: 2, category_name: 'Domain Registration' },
  ]);
  await db('products').insert([{ id: 1, category_id: 1 }, { id: 2, category_id: 2 }]);
  await db('subscriptions').insert([
    { id: 1, pricing_model: 'per_seat' },
    { id: 2, pricing_model: 'fixed' },
    { id: 3, pricing_model: 'fixed' },
    { id: 4 },
    { id: 5, subscription_reference_id: 'DEMO-LICENSE-OLD', status: 'archived' },
    { id: 6, status: 'expired' },
    { id: 7 },
    { id: 8, pricing_model: 'fixed' },
    { id: 9, product_id: 2 },
  ].map(row => ({ product_id: 1, status: 'active', subscription_reference_id: null, pricing_model: null, ...row })));
  await db('subscription_terms').insert([
    { id: 1, subscription_id: 1, status: 'closed', start_date: '2025-04-06', end_date: '2025-04-15',
      purchase_order_number: 'FIRST-PO', maximum_allowed_users: 24 },
    { id: 2, subscription_id: 1, status: ' current ', start_date: '2025-04-16' },
    { id: 3, subscription_id: 2, billing_cycle: 'quarterly' },
    { id: 4, subscription_id: 3, billing_cycle: 'yearly' },
    { id: 5, subscription_id: 4 },
    { id: 6, subscription_id: 8, billing_cycle: 'one_time' },
  ].map(row => ({ billing_cycle: 'monthly', status: 'current', start_date: '2025-01-01', end_date: null, ...row })));
  await db('subscription_financial_history').insert([
    { id: 1, subscription_term_id: 1, quantity: 20, pricing_model: 'per_seat', unit_price: '300.00', total_amount: '6000.00',
      monthly_equivalent: '6000.00', effective_from: '2025-04-01', effective_to: '2025-04-15',
      exchange_currency: 'USD', exchange_rate: '0.010000000000' },
    { id: 2, subscription_term_id: 2, quantity: 30, pricing_model: 'per_seat', unit_price: '400.00', total_amount: '12000.00',
      monthly_equivalent: '12000.00', effective_from: '2025-04-16', exchange_currency: 'USD', exchange_rate: '0.012500000000',
      changed_by: 1, change_reason: 'Fixture pricing revision', created_at: db.raw('FROM_UNIXTIME(?)', [Date.parse('2025-04-16T09:30:00.123Z') / 1000]) },
    { id: 3, subscription_term_id: 3, currency: 'EUR', quantity: 0, pricing_model: 'fixed', unit_price: '30000.00',
      total_amount: '30000.00', monthly_equivalent: '10000.00' },
    { id: 4, subscription_term_id: 4, quantity: 0, pricing_model: 'fixed', unit_price: '120000.00',
      total_amount: '120000.00', monthly_equivalent: '10000.00' },
    { id: 5, subscription_term_id: 5, quantity: 0, unit_price: '0.00', total_amount: '0.00',
      monthly_equivalent: '0.00', change_reason: 'DEMO / NOT REAL PROCUREMENT - fixture' },
    { id: 6, subscription_term_id: 6, pricing_model: 'fixed', unit_price: '800.00', total_amount: '800.00',
      monthly_equivalent: null },
  ].map(row => ({ currency: 'INR', effective_from: '2025-01-01', effective_to: null, quantity: null, unit_price: null,
    pricing_model: null, exchange_currency: null, exchange_rate: null, change_reason: null, ...row })));
  await db('license_types').insert([{ id: 1, status: 'active' }, { id: 2, status: 'active' }]);
  await db('subscription_license_pools').insert([
    { id: 1, subscription_id: 1, license_type_id: 1, purchased_quantity: 20, status: 'active' },
    { id: 2, subscription_id: 1, license_type_id: 2, purchased_quantity: 10, status: 'active' },
  ]);
  await db('license_allocations').insert([
    ...Array.from({ length: 12 }, (_, index) => ({ license_pool_id: 1, active_seat_number: index + 1, status: 'allocated' })),
    ...Array.from({ length: 6 }, (_, index) => ({ license_pool_id: 2, active_seat_number: index + 1, status: 'allocated' })),
    { license_pool_id: 1, active_seat_number: null, status: 'revoked' },
  ]);
  await db('subscription_invoices').insert([
    { subscription_id: 1, invoice_amount: '1200.00', currency: 'INR', invoice_date: today },
    { subscription_id: 1, invoice_amount: '-400.05', currency: 'inr', invoice_date: today },
    { subscription_id: 1, invoice_amount: '100.00', currency: 'USD', invoice_date: today },
    { subscription_id: 1, invoice_amount: '50.00', currency: 'USD', invoice_date: null },
    { subscription_id: 1, invoice_amount: '600.00', currency: 'INR', invoice_date: tomorrow },
    { subscription_id: 4, invoice_amount: '800.00', currency: 'INR', invoice_date: today },
    { subscription_id: 5, invoice_amount: '900.00', currency: 'INR', invoice_date: today },
    { subscription_id: 6, invoice_amount: '125.00', currency: 'EUR', invoice_date: today },
    { subscription_id: 9, invoice_amount: '1100.00', currency: 'INR', invoice_date: today },
  ]);
  await db('subscription_renewals').insert([
    { subscription_term_id: 2, renewal_date: today, expected_renewal_cost: '12500.00', renewal_currency: 'INR', renewal_status: 'pending' },
    { subscription_term_id: 2, renewal_date: today, expected_renewal_cost: '17500.00', renewal_currency: 'INR', renewal_status: 'cancelled' },
  ]);
}

test('isolated MySQL verifies read-only periods, invoice actuals, quotes, FX, pool usage, and currency-separated dashboards', {
  skip: process.env.PHASE5_READ_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL instance.');
  const schema = 'phase5_read_fixture_' + randomBytes(6).toString('hex');
  const { database: _configuredDatabase, ...connection } = config.connection;
  const admin = knex({ ...config, connection });
  let created = false;
  let db;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await createFixtureTables(db);
    await seedFixture(db);
    const financials = createFinancialReadService(() => db);
    const detail = await financials.subscription('1', { month: '2025-04', recognitionMethod: 'calendar_days' });
    assert.equal(detail.subscriptionId, 1);
    assert.equal(detail.isDemo, false);
    assert.equal(detail.current.contractualRecurringCost, '12000.00');
    assert.equal(detail.current.monthlyEquivalentCost, '12000.00');
    assert.equal(detail.current.annualizedRecurringCost, '144000.00');
    assert.equal(detail.current.monthlyCostPerSeat, '400.00');
    assert.equal(detail.current.allocatedLicenseCost, '7200.00');
    assert.equal(detail.current.unusedLicenseCost, '4800.00');
    assert.equal(detail.current.converted.monthlyEquivalentCost, '150.00');
    assert.equal(detail.current.converted.currency, 'USD');
    assert.equal(detail.history.length, 2);
    assert.equal(detail.history[0].changedBy, 'Fixture Finance Actor');
    assert.equal(detail.history[0].changedById, 1);
    assert.equal(detail.history[0].changedAt, '2025-04-16T09:30:00.123Z');
    assert.equal(detail.history[0].reason, 'Fixture pricing revision');
    assert.equal(detail.history[0].previousValues.unitPrice, '300.00');
    assert.equal(detail.history[0].previousValues.quantity, 20);
    assert.equal(detail.history[0].newValues.unitPrice, '400.00');
    assert.equal(detail.history[0].newValues.quantity, 30);
    assert.equal(detail.history[1].previousValues, null);
    assert.equal(detail.history[1].effectiveTo, '2025-04-15');
    assert.equal(detail.history[1].purchaseOrderNumber, 'FIRST-PO');
    assert.equal(detail.history[1].maximumAllowedUsers, 24);
    assert.equal(detail.current.purchaseOrderNumber, null);
    assert.equal(detail.history[1].monthlyEquivalentCost, '6000.00');
    assert.equal(detail.history[1].converted.monthlyEquivalentCost, '60.00');
    assert.equal(detail.history[1].allocatedLicenseCost, null);
    assert.deepEqual(detail.invoiceTotals, [{ currency: 'INR', amount: '799.95' }, { currency: 'USD', amount: '150.00' }]);
    assert.deepEqual(detail.renewalForecast, { currency: 'INR', amount: '12500.00', renewalDate: detail.asOf });
    assert.deepEqual(detail.recognitionPreview, {
      month: '2025-04', method: 'calendar_days', calendarDays: 30,
      amounts: [{ currency: 'INR', amount: '8000.00' }], unrecognizedPeriodCount: 0,
    });

    const pool = await financials.pool('1');
    assert.deepEqual(pool.seatUsage, { purchasedSeats: 20, allocatedSeats: 12, availableSeats: 8, pendingSeats: 0 });
    assert.equal(pool.current.contractualRecurringCost, '12000.00');
    assert.equal(pool.current.allocatedLicenseCost, '4800.00');
    assert.equal(pool.current.unusedLicenseCost, '3200.00');
    assert.equal(pool.recognitionPreview, undefined);
    await db('license_allocations').insert({ license_pool_id: 2, active_seat_number: 7, status: 'pending' });
    const withPending = await financials.subscription('1');
    assert.equal(withPending.seatUsage.pendingSeats, 1);
    assert.equal(withPending.current.allocatedLicenseCost, '7200.00');
    assert.equal(withPending.current.unusedLicenseCost, '4400.00');

    const quarterly = await financials.subscription('2');
    assert.equal(quarterly.current.fixedPrice, '30000.00');
    assert.equal(quarterly.current.monthlyEquivalentCost, '10000.00');
    assert.equal(quarterly.current.monthlyCostPerSeat, null);
    assert.deepEqual(quarterly.invoiceTotals, []);
    assert.equal(quarterly.renewalForecast, null);
    assert.equal((await financials.subscription('3')).current.monthlyEquivalentCost, '10000.00');
    const demo = await financials.subscription('4');
    assert.equal(demo.isDemo, true);
    assert.equal(demo.current.contractualRecurringCost, '0.00');
    assert.equal(demo.current.monthlyCostPerSeat, null);
    assert.equal((await financials.subscription('5')).isDemo, true);
    assert.equal((await financials.subscription('7')).current, null);
    const oneTime = await financials.subscription('8');
    assert.equal(oneTime.current.oneTimeAmount, '800.00');
    assert.equal(oneTime.current.monthlyEquivalentCost, null);
    const domain = await financials.subscription('9');
    assert.equal(domain.current, null);
    assert.deepEqual(domain.history, []);
    assert.deepEqual(domain.invoiceTotals, [{ currency: 'INR', amount: '1100.00' }]);
    await assert.rejects(financials.pool('99'), { code: 'LICENSE_POOL_NOT_FOUND' });

    assert.deepEqual(await readDashboardFinancialSummary(db), {
      asOf: detail.asOf,
      recurringByCurrency: [
        { currency: 'EUR', monthlyEquivalentCost: '10000.00', annualizedRecurringCost: '120000.00' },
        { currency: 'INR', monthlyEquivalentCost: '22000.00', annualizedRecurringCost: '264000.00' },
      ],
      invoiceByCurrency: [
        { currency: 'EUR', amount: '125.00' }, { currency: 'INR', amount: '799.95' }, { currency: 'USD', amount: '100.00' },
      ],
      missingPeriodCount: 1,
      excludedDemoCount: 1,
    });
  } finally {
    try {
      if (db) await db.destroy();
      if (created) await admin.raw('DROP DATABASE ??', [schema]);
    } finally {
      await admin.destroy();
    }
  }
});
