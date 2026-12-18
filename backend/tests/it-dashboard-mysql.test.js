'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { createAuthRepository } = require('../src/modules/auth/auth.repository.js');
const { createAuthService, hashPassword } = require('../src/modules/auth/auth.service.js');
const { createCostAllocationRepository } = require('../src/modules/cost-allocation/cost-allocation.repository.js');
const { createBusinessDashboardService } = require('../src/modules/dashboard/business-dashboard.service.js');
const { createDashboardRoutes } = require('../src/modules/dashboard/dashboard.routes.js');
const { createDashboardService } = require('../src/modules/dashboard/dashboard.service.js');
const { createLicenseAllocationRepository } = require('../src/modules/licenses/license-allocation.repository.js');
const { createLicenseAllocationRoutes } = require('../src/modules/licenses/license-allocation.routes.js');
const { createLicenseAllocationService } = require('../src/modules/licenses/license-allocation.service.js');
const { createLicenseSetupService } = require('../src/modules/licenses/license-setup.service.js');
const { createOrganizationAccessPolicy } = require('../src/modules/organization-access/organization-access.policy.js');
const { createOrganizationAccessRepository } = require('../src/modules/organization-access/organization-access.repository.js');
const { createRenewalRoutes } = require('../src/modules/renewals/renewal.routes.js');
const { createRenewalService } = require('../src/modules/renewals/renewal.service.js');
const { createReportsRoutes } = require('../src/modules/reports/reports.routes.js');
const { createReportsService } = require('../src/modules/reports/reports.service.js');
const { readFinancialReport } = require('../src/modules/reports/official-expenditure.repository.js');
const { readLicenseReport } = require('../src/modules/reports/license-reports.repository.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionRoutes } = require('../src/modules/subscriptions/subscription.routes.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { createCatalogRoutes } = require('../src/modules/vendors/catalog.routes.js');
const { createCatalogService } = require('../src/modules/vendors/catalog.service.js');

const origin = 'http://localhost:5173';
const apiPath = '/api/v1';

test('workspace access reads fresh grants without loading staff portfolio metrics', async () => {
  const grants = ['dashboard.it_manager.view', 'subscriptions.view', 'licenses.view'];
  const heavyMetrics = () => assert.fail('The access-only workspace queried portfolio metrics.');
  const service = createDashboardService(async () => grants, undefined, heavyMetrics, heavyMetrics, heavyMetrics);
  const session = { user: { id: 1, role: 'it_manager' } };
  const result = await service.getDashboard(session, 'it_manager', { accessOnly: true });
  assert.deepEqual(result, { user: session.user, role: 'it_manager', capabilities: grants });
  grants.shift();
  await assert.rejects(service.getDashboard(session, 'it_manager', { accessOnly: true }), { status: 403 });
});

const dashboardPath = apiPath + '/dashboards';
const shared = 1;
const recurringUsd = 2;
const oneTime = 3;
const expired = 4;
const demonstration = 5;
const archive = 6;
const unapproved = 7;
const laterRenewal = 8;
const domainRegistration = 9;
const north = { id: 1, buh: 'North Unit', division: 'North Division', department: 'North Department' };
const south = { id: 2, buh: 'South Unit', division: 'South Division', department: 'South Department' };
const west = { id: 3, buh: 'West Unit', division: 'West Division', department: 'West Department' };
const roles = [
  { id: 1, code: 'admin', endpoint: 'admin', grants: ['dashboard.admin.view', 'licenses.view'] },
  { id: 2, code: 'it_manager', endpoint: 'it-manager',
    grants: ['dashboard.it_manager.view', 'subscriptions.view', 'licenses.view', 'reports.view'] },
  { id: 3, code: 'business_user', endpoint: 'business-user',
    grants: ['dashboard.business_user.view', 'organization.finance.view'] },
];

function shiftDay(date, amount) {
  const day = new Date(date + 'T00:00:00.000Z');
  day.setUTCDate(day.getUTCDate() + amount);
  return day.toISOString().slice(0, 10);
}

async function migrate(db) {
  const directory = path.join(__dirname, '../database/migrations');
  await db.migrate.latest({ migrationSource: {
    getMigrations: () => readdirSync(directory).filter(name => name.endsWith('.cjs')).sort(),
    getMigrationName: name => name,
    getMigration: name => name === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, name)),
  } });
}

async function seedOrganizations(db) {
  const units = [north, south, west];
  await db('buh_master').insert(units.map(unit => ({ id: unit.id, buh_code: unit.buh })));
  await db('divisions').insert(units.map(unit => ({ id: unit.id, buh_id: unit.id, division_name: unit.division })));
  await db('departments').insert(units.map(unit => ({ id: unit.id, division_id: unit.id, department_name: unit.department })));
  await db('cost_centers').insert({ id: 1, department_id: north.id, cost_center_code: 'FIX-N', cost_center_name: 'North Center' });
  await db('employees').insert(Array.from({ length: 10 }, (_, index) => {
    const id = index + 1;
    return {
      id, department_id: id === 10 ? west.id : south.id, employee_code: 'DASH-FIX-' + id,
      full_name: 'Dashboard Fixture ' + id, work_email: 'dashboard-' + id + '@example.invalid',
    };
  }));
}

async function seedIdentities(db) {
  const secret = 'Dashboard fixture login passphrase!';
  const digest = await hashPassword(secret);
  await db('roles').insert(roles.map(({ id, code }) => ({ id, code, name: code })));
  const permissionCodes = [...new Set(roles.flatMap(role => role.grants))];
  await db('permissions').insert(permissionCodes.map((code, index) => ({ id: index + 1, code })));
  await db('role_permissions').insert(roles.flatMap(role => role.grants
    .map(code => ({ role_id: role.id, permission_id: permissionCodes.indexOf(code) + 1 }))));
  await db('users').insert(roles.map(({ id }) => ({
    id, employee_id: id, role_id: id, status: 'active', password_hash: digest,
  })));
  await db('user_organization_scopes').insert({ user_id: 3, department_id: north.id });
  return secret;
}

async function seedPortfolio(db, asOf, historicalYear) {
  await db('vendors').insert([
    { id: 1, vendor_name: 'Fixture INR Vendor' },
    { id: 2, vendor_name: 'Fixture USD Vendor' },
    { id: 3, vendor_name: 'Fixture Inactive Vendor', status: 'inactive' },
  ]);
  await db('product_categories').insert([
    { id: 1, category_name: 'Fixture Collaboration' }, { id: 2, category_name: 'Fixture Infrastructure' },
    { id: 3, category_name: 'Domain Registration' },
  ]);
  await db('products').insert([
    { id: 1, vendor_id: 1, category_id: 1, product_name: 'Fixture INR Product' },
    { id: 2, vendor_id: 2, category_id: 2, product_name: 'Fixture USD Product' },
    { id: 3, vendor_id: 2, category_id: 3, product_name: 'Fixture Domain Product' },
  ]);
  const common = { vendor_id: 1, product_id: 1, department_id: south.id, pricing_model: 'fixed', status: 'active' };
  const usdCatalog = { vendor_id: 2, product_id: 2 };
  await db('subscriptions').insert([
    { id: shared, subscription_name: 'Shared contract', pricing_model: 'per_seat', cost_attribution_method: 'seat_based' },
    { id: recurringUsd, subscription_name: 'Moved USD contract', ...usdCatalog },
    { id: oneTime, subscription_name: 'One-time purchase' },
    { id: expired, subscription_name: 'Expired contract', status: 'expired', ...usdCatalog },
    { id: demonstration, subscription_name: 'Simulated contract', subscription_reference_id: 'DEMO-LICENSE-ORIGINAL-9001' },
    { id: archive, subscription_name: 'Archived demonstration', subscription_reference_id: 'DEMO-LICENSE-DOCUSIGN', status: 'archived' },
    { id: unapproved, subscription_name: 'Draft fixture', status: 'draft', department_id: west.id, ...usdCatalog },
    { id: laterRenewal, subscription_name: 'Beyond 30 days', department_id: west.id, ...usdCatalog },
    { id: domainRegistration, subscription_name: 'Domain fixture', department_id: north.id, vendor_id: 2, product_id: 3 },
  ].map(subscription => ({ ...common, ...subscription })));

  const term = (id, details = {}) => ({
    id, subscription_id: id, billing_cycle: 'monthly', start_date: historicalYear + '-01-01', ...details,
  });
  await db('subscription_terms').insert([
    term(shared, { renewal_date: shiftDay(asOf, 30) }),
    term(recurringUsd, { billing_cycle: 'yearly', renewal_date: asOf }),
    term(oneTime, { billing_cycle: 'one_time' }),
    term(expired, { end_date: shiftDay(asOf, -1) }),
    term(demonstration), term(unapproved), term(laterRenewal, { renewal_date: shiftDay(asOf, 31) }),
  ]);

  const period = (id, currency, total, monthly, details = {}) => ({
    id, subscription_term_id: id, currency, total_amount: total, monthly_equivalent: monthly,
    effective_from: historicalYear + '-01-01', pricing_model: 'fixed', ...details,
  });
  await db('subscription_financial_history').insert([
    period(shared, 'INR', '130.00', '110.20', { pricing_model: 'per_seat', quantity: 10 }),
    period(recurringUsd, 'USD', '903.00', '75.25'),
    period(oneTime, 'INR', '250.00', '250.00'),
    period(expired, 'USD', '700.00', '700.00'),
    period(demonstration, 'INR', '999.00', '999.00'),
    period(unapproved, 'USD', '666.00', '666.00'),
  ]);
  const pricedRenewal = (id, days, currency, amount) => ({
    subscription_term_id: id, renewal_date: shiftDay(asOf, days), renewal_status: 'upcoming',
    renewal_currency: currency, expected_renewal_cost: amount,
  });
  await db('subscription_renewals').insert([
    pricedRenewal(shared, 9, 'INR', '700.00'),
    pricedRenewal(shared, 30, 'INR', '131.11'),
    pricedRenewal(recurringUsd, 0, 'USD', '930.10'),
  ]);
  await db('subscription_invoices').insert([
    { subscription_id: shared, currency: 'INR', invoice_amount: '35.60', invoice_date: historicalYear + '-02-20' },
    { subscription_id: recurringUsd, currency: 'USD', invoice_amount: '510.05', invoice_date: historicalYear + '-02-02' },
    { subscription_id: recurringUsd, currency: 'USD', invoice_amount: '100.00', invoice_date: historicalYear + '-01-02' },
    { subscription_id: recurringUsd, currency: 'USD', invoice_amount: '15.00', invoice_date: asOf },
    { subscription_id: demonstration, currency: 'INR', invoice_amount: '999.00', invoice_date: historicalYear + '-02-02' },
  ]);
}

async function seedSeats(db, asOf) {
  await db('license_types').insert([
    { id: 1, code: 'FIX-STANDARD', name: 'Fixture standard', is_exclusive: true },
    { id: 2, code: 'FIX-OTHER', name: 'Fixture other', is_exclusive: false },
    { id: 3, code: 'FIX-DISABLED', name: 'Fixture inactive type', is_exclusive: false, status: 'inactive' },
  ]);
  const pool = (id, subscription, purchased, type = 1, status = 'active') => ({
    id, subscription_id: subscription, license_type_id: type, purchased_quantity: purchased, status,
  });
  await db('subscription_license_pools').insert([
    pool(1, shared, 10), pool(2, recurringUsd, 4), pool(3, demonstration, 2),
    pool(4, shared, 500, 2, 'inactive'), pool(5, shared, 600, 3), pool(6, expired, 700), pool(7, archive, 800),
  ]);
  const assignment = (poolId, subscriptionId, employee, seat, status = 'allocated') => ({
    license_pool_id: poolId, subscription_id: subscriptionId, employee_id: employee, seat_number: seat,
    status, is_exclusive: true, allocated_by_user_id: 1, effective_date: status === 'pending' ? shiftDay(asOf, 15) : asOf,
  });
  await db('license_allocations').insert([
    assignment(1, shared, 4, 1), assignment(1, shared, 5, 2), assignment(1, shared, 6, 3),
    assignment(1, shared, 10, 4, 'pending'),
    assignment(2, recurringUsd, 7, 1), assignment(2, recurringUsd, 8, 2), assignment(2, recurringUsd, 9, 3),
  ]);

  // The original allocation snapshots were saved in South. Baseline history
  // captures the current North membership for two holders of the same pool.
  await db('employees').whereIn('id', [4, 5]).update({ department_id: north.id });
  await db('employee_organization_history').insert([4, 5].map(employeeId => ({
    employee_id: employeeId, department_id: north.id, division_id: north.id, buh_id: north.id,
    department_name: north.department, division_name: north.division, buh_label: north.buh,
    effective_from: asOf, source: 'baseline',
  })));
}

async function postExpenditure(db, year) {
  const repository = createCostAllocationRepository(() => db);
  const posting = (id, month, lines) => repository.postMonth(id, year + '-' + month, 1,
    async () => ({ approvalReference: 'Fixture authorized posting', lines }));
  const line = (financialPeriodId, currency, amount, bucket, organization) => ({
    financialPeriodId, currency, amount, bucket, method: organization ? 'seat_based' : 'organization_wide',
    ...(organization && { departmentId: organization.id, divisionId: organization.id, buhId: organization.id,
      departmentName: organization.id === north.id ? 'Previously Named North Department' : organization.department,
      divisionName: organization.id === north.id ? 'Previous North Division' : organization.division,
      buhName: organization.id === north.id ? 'Previous North Unit' : organization.buh }),
  });
  await posting(shared, '02', [
    line(shared, 'INR', '11.11', 'allocated', north), line(shared, 'INR', '22.22', 'allocated', south),
    line(shared, 'INR', '4.44', 'pending'), line(shared, 'INR', '5.55', 'unused'), line(shared, 'INR', '6.66', 'unattributed'),
  ]);
  await repository.closeMonth(shared, year + '-02', 1);
  await posting(recurringUsd, '01', [line(recurringUsd, 'USD', '40.10', 'allocated', north)]);
  await posting(recurringUsd, '02', [line(recurringUsd, 'USD', '70.20', 'allocated', north)]);
  await posting(demonstration, '02', [line(demonstration, 'INR', '999.00', 'allocated', south)]);

  const [building] = await db('subscription_cost_allocation_months').insert({
    subscription_id: unapproved, period_month: year + '-02-01', approval_reference: 'Fixture staging only', posted_by: 1,
  });
  await db('subscription_cost_allocations').insert([
    { subscription_id: unapproved, period_month: year + '-02-01', posting_id: building, financial_period_id: unapproved,
      allocation_basis: 'organization_wide', bucket: 'unattributed', currency: 'USD', amount: '666.00' },
    { subscription_id: expired, period_month: year + '-02-01', allocation_basis: 'organization_wide', amount: '777.00' },
  ]);
}

function grantLoader(db) {
  return (id, role, requested) => db('users as u').join('employees as e', 'e.id', 'u.employee_id')
    .join('roles as r', 'r.id', 'u.role_id').join('role_permissions as rp', 'rp.role_id', 'r.id')
    .join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'u.id': id, 'u.status': 'active', 'e.is_active': true, 'r.code': role })
    .whereIn('p.code', requested).pluck('p.code');
}

function currencyTotals(rows) {
  return Object.fromEntries(rows.map(row => [row.currency, row.amount]));
}

function licenseTotals(metrics) {
  return Object.fromEntries(['purchased', 'assigned', 'available', 'unallocatedPercentage'].map(key => [key, metrics[key]]));
}

function mountDrilldowns(app, auth, loadPermissions, database) {
  const subscriptions = createSubscriptionService(createSubscriptionRepository(database));
  const catalog = createCatalogService(createCatalogRepository(database));
  const licenses = createLicenseAllocationService(createLicenseAllocationRepository(database));
  const pools = createLicenseSetupService(database);
  app.use(apiPath, createSubscriptionRoutes(auth, loadPermissions, subscriptions));
  app.use(apiPath, createCatalogRoutes(auth, loadPermissions, catalog));
  app.use(apiPath, createLicenseAllocationRoutes(auth, loadPermissions, licenses, pools));
  app.use(apiPath + '/renewals', createRenewalRoutes(auth, loadPermissions, createRenewalService({ database })));
  app.use(apiPath + '/reports', createReportsRoutes(auth, loadPermissions, createReportsService({ database })));
}

function poolCounts(metrics) {
  return [metrics.totalPurchased, metrics.totalAssigned, metrics.totalAvailable, metrics.unallocatedPercentage];
}

function dashboardPoolCounts(metrics) {
  return [metrics.purchased, metrics.assigned, metrics.available, metrics.unallocatedPercentage];
}

test('isolated MySQL staff dashboards keep filtered operations, approved expenditure, and authentication consistent', {
  skip: process.env.IT_DASHBOARD_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Fixture requires local MySQL.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'it_dashboard_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  let server;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const [[selected]] = await db.raw('SELECT DATABASE() AS schemaName');
    assert.equal(selected.schemaName, schema);
    await migrate(db);
    const { asOf } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first();
    const historicalYear = String(Number(asOf.slice(0, 4)) - 1);
    await seedOrganizations(db);
    const fixturePassword = await seedIdentities(db);
    await seedPortfolio(db, asOf, historicalYear);
    await seedSeats(db, asOf);

    const { createItDashboardService } = require('../src/modules/dashboard/it-dashboard.service.js');
    const loadPermissions = grantLoader(db);
    const service = createItDashboardService({ database: () => db, loadPermissions });
    const business = createBusinessDashboardService(createOrganizationAccessPolicy(createOrganizationAccessRepository(() => db)));
    const auth = createAuthService(createAuthRepository(() => db), {});
    const authConfig = { enabled: true, origin, secureCookies: false, service: auth };
    const app = express();
    app.use(dashboardPath, createDashboardRoutes(authConfig, loadPermissions, undefined, undefined, business, undefined,
      undefined, service));
    mountDrilldowns(app, authConfig, loadPermissions, () => db);
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const signedIn = {};
    for (const role of roles) signedIn[role.endpoint] = await auth.login('dashboard-' + role.id + '@example.invalid', fixturePassword);
    async function request(path, { as = 'admin', status = 200, base = dashboardPath } = {}) {
      const headers = { Origin: origin };
      if (as) headers.Cookie = 'iam_session=' + signedIn[as].token;
      const response = await fetch('http://127.0.0.1:' + server.address().port + base + path, { headers });
      const body = await response.json();
      assert.equal(response.status, status, path + ': ' + JSON.stringify(body));
      return body;
    }
    const overview = (filters = {}, requestOptions) =>
      request('/admin/overview?' + new URLSearchParams(filters), requestOptions);
    const drill = (path, filters, as) => request(path + '?' + new URLSearchParams(filters), { base: apiPath, as });
    const feb = { calendarYear: historicalYear, month: 2 };

    await t.test('setup candidate search returns the same saved entitlement and revision as the compatibility read', async () => {
      const setup = createLicenseSetupService(() => db);
      const compatibility = await setup.list({ canCreate: true });
      const saved = compatibility.subscriptions.find(candidate => candidate.id === shared);
      assert.ok(saved?.name);
      const found = await setup.subscriptionOptions({ q: saved.name, page: 1 });
      assert.deepEqual(found, { items: [saved], pagination: { page: 1, hasNext: false } });
      const expiredContract = await db('subscriptions').where('status', 'expired').first('subscription_name as name');
      assert.deepEqual(await setup.subscriptionOptions({ q: expiredContract.name, page: 1 }),
        { items: [], pagination: { page: 1, hasNext: false } });
    });

    await t.test('ten KPI readings and current renewal/seat charts exclude ineligible operational capacity', async () => {
      const dashboard = await overview(feb);
      assert.equal(dashboard.asOf, asOf);
      assert.equal(dashboard.operational.activeVendors, 2);
      assert.equal(dashboard.operational.activeSubscriptions, 5);
      assert.equal(dashboard.operational.renewalsDue30, 2);
      assert.equal(dashboard.operational.expiredSubscriptions, 1);
      assert.deepEqual(dashboard.operational.license,
        { status: 'ready', purchased: 16, assigned: 6, available: 9, unallocatedPercentage: 56.25 });
      const { items, ...utilization } = dashboard.charts.license;
      assert.deepEqual(utilization,
        { status: 'ready', purchased: 16, assigned: 6, pending: 1, available: 9, utilization: 37.5 });
      const bySubscription = Object.fromEntries(items.map(row => [row.subscriptionId, [row.purchased, row.pending]]));
      assert.deepEqual(bySubscription, { [shared]: [10, 1], [recurringUsd]: [4, 0], [demonstration]: [2, 0] });
      assert.equal(dashboard.charts.renewals.status, 'ready');
      assert.deepEqual(dashboard.charts.renewals.items.map(row => [row.subscriptionId, row.termId, row.daysUntilRenewal]),
        [[recurringUsd, recurringUsd, 0], [shared, shared, 30], [laterRenewal, laterRenewal, 31]]);
      assert.equal(dashboard.charts.expenditure.status, 'empty');
      assert.equal(dashboard.charts.expenditure.emptyReason, 'no_approved_postings');
      const beforeFinancialHistory = await overview({ calendarYear: String(Number(historicalYear) - 1), month: 2 });
      assert.equal(beforeFinancialHistory.charts.expenditure.emptyReason, 'no_financial_history');
      for (const dimension of ['monthly', 'buhs', 'divisions', 'departments', 'vendors', 'categories']) {
        assert.deepEqual(dashboard.charts.expenditure[dimension], [], dimension);
      }
    });

    await postExpenditure(db, historicalYear);

    await t.test('staff updates keep recurring KPIs and approved charts while dedicated reports retain financial buckets', async () => {
      const { financial, charts } = await overview(feb);
      assert.deepEqual(financial, {
        status: 'ready', missingPeriodCount: 1, excludedDemoCount: 1,
        eligibleActiveCount: 4, oneTimeCount: 1, draftCount: 1,
        recurringByCurrency: [
          { currency: 'INR', monthlyEquivalentCost: '110.20', annualizedRecurringCost: '1322.40' },
          { currency: 'USD', monthlyEquivalentCost: '75.25', annualizedRecurringCost: '903.00' },
        ],
      });
      const posted = charts.expenditure;
      assert.equal(posted.status, 'ready');
      assert.equal(posted.byCurrency, undefined);
      assert.equal(posted.emptyReason, undefined);
      assert.deepEqual(posted.monthly.map(row => [row.month, row.currency, row.amount]), [
        [historicalYear + '-02', 'INR', '49.98'], [historicalYear + '-02', 'USD', '70.20'],
      ]);
      for (const [dimension, historicalName] of [['buhs', 'Previous North Unit'], ['divisions', 'Previous North Division'],
        ['departments', 'Previously Named North Department']]) {
        assert.ok(posted[dimension].some(row => row.name === historicalName && row.amount === '70.20' && row.currency === 'USD'), dimension);
        assert.ok(posted[dimension].some(row => row.amount === '22.22' && row.currency === 'INR'), dimension);
      }
      for (const dimension of ['vendors', 'categories']) {
        assert.deepEqual(currencyTotals(posted[dimension]), { INR: '49.98', USD: '70.20' }, dimension);
      }
      const report = await readFinancialReport(db, 'monthly-cost-trends',
        { from: historicalYear + '-02-01', to: historicalYear + '-02-28' });
      assert.deepEqual(report.rows, posted.monthly);
      const inr = report.summary.byCurrency.find(item => item.currency === 'INR');
      assert.deepEqual([inr.allocatedAmount, inr.pendingAmount, inr.unusedAmount, inr.unattributedAmount],
        ['33.33', '4.44', '5.55', '6.66']);
    });

    await t.test('date and cascading organization, vendor and status filters act on the proper current and historical sources', async () => {
      const unfiltered = await overview();
      assert.equal(unfiltered.charts.expenditure.status, 'empty');
      assert.equal(unfiltered.filterOptions.financialYearStartMonth, 4);
      const historicalFinancialYear = historicalYear + '-' + String((Number(historicalYear) + 1) % 100).padStart(2, '0');
      assert.ok(unfiltered.filterOptions.financialYears.includes(historicalFinancialYear));
      const fiscal = await overview({ financialYear: historicalFinancialYear });
      assert.equal(fiscal.filters.from, historicalYear + '-04-01');
      assert.ok(unfiltered.filterOptions.calendarYears.map(String).includes(historicalYear));
      assert.ok(unfiltered.filterOptions.buhs.some(item => item.id === north.id));
      assert.ok(unfiltered.filterOptions.divisions.some(item => item.id === north.id && item.buhId === north.id));
      assert.ok(unfiltered.filterOptions.departments.some(item => item.id === north.id && item.divisionId === north.id));
      assert.ok(unfiltered.filterOptions.vendors.some(item => item.id === 2));
      const yearly = await overview({ calendarYear: historicalYear });
      assert.deepEqual(yearly.charts.expenditure.monthly.map(row => [row.month, row.currency, row.amount]), [
        [historicalYear + '-01', 'USD', '40.10'], [historicalYear + '-02', 'INR', '49.98'],
        [historicalYear + '-02', 'USD', '70.20'],
      ]);
      assert.deepEqual(licenseTotals(yearly.operational.license), licenseTotals(unfiltered.operational.license));
      const fullMonth = await overview({ month: historicalYear + '-02' });
      assert.deepEqual(currencyTotals(fullMonth.charts.expenditure.monthly), { INR: '49.98', USD: '70.20' });

      for (const scope of [{ buhId: north.id }, { buhId: north.id, divisionId: north.id },
        { buhId: north.id, divisionId: north.id, departmentId: north.id }]) {
        const scoped = await overview({ ...feb, ...scope });
        assert.deepEqual(currencyTotals(scoped.charts.expenditure.monthly), { INR: '11.11', USD: '70.20' });
        assert.equal(scoped.operational.activeSubscriptions, 1);
        assert.equal(scoped.operational.renewalsDue30, 1);
        assert.equal(scoped.charts.renewals.items[0].subscriptionId, shared);
        const matchesSharedPool = { purchased: 10, assigned: 3, available: 6, unallocatedPercentage: 60 };
        assert.equal(scoped.charts.license.pending, 1);
        assert.deepEqual(licenseTotals(scoped.operational.license), matchesSharedPool);
      }
      const utilization = await readLicenseReport(db, 'license-utilization', { departmentId: north.id });
      assert.equal(utilization.rows.length, 1);
      assert.equal(utilization.rows[0].subscriptionId, shared);
      assert.equal(utilization.rows[0].purchasedSeats, 10);
      assert.equal(utilization.rows[0].pendingSeats, 1);

      const vendorScoped = await overview({ ...feb, vendorId: 2 });
      assert.deepEqual(currencyTotals(vendorScoped.charts.expenditure.monthly), { USD: '70.20' });
      assert.equal(vendorScoped.operational.activeVendors, 1);
      const expiredOnly = await overview({ ...feb, status: 'expired' });
      assert.equal(expiredOnly.operational.activeSubscriptions, 0);
      assert.equal(expiredOnly.operational.expiredSubscriptions, 1);
      assert.equal(expiredOnly.charts.expenditure.status, 'empty');
      const reservationOnly = await overview({ ...feb, departmentId: west.id });
      const zero = { purchased: 0, assigned: 0, available: 0, unallocatedPercentage: null };
      assert.deepEqual(licenseTotals(reservationOnly.operational.license), zero);
      assert.deepEqual(licenseTotals((await overview({ ...feb, vendorId: 2, status: 'draft' })).operational.license), zero);
      for (const filters of [{ financialYear: historicalYear }, { month: 13 }, { calendarYear: '1' },
        { calendarYear: historicalYear, month: String(Number(historicalYear) - 1) + '-02' },
        { status: 'other' }, { vendorId: 99999 }, { buhId: north.id, divisionId: south.id },
        { divisionId: north.id, departmentId: south.id }]) {
        const error = await overview(filters, { status: 400 });
        assert.equal(error.error.code, 'INVALID_DASHBOARD_FILTER');
      }
    });

    await t.test('the existing Business User Dashboard retains its recorded department scope', async () => {
      const endpoint = '/business-user/report?month=' + historicalYear + '-02';
      const scope = await request('/business-user/scope', { as: 'business-user' });
      assert.deepEqual(scope.grants, [{ level: 'department', id: north.id, name: north.department }]);
      const report = await request(endpoint, { as: 'business-user' });
      assert.deepEqual(currencyTotals(report.expenditure.currentMonth), { INR: '11.11', USD: '70.20' });
      assert.deepEqual(report.activeSubscriptions.items.map(item => [item.id, item.categoryName]),
        [[domainRegistration, 'Domain Registration']]);
      assert.equal(report.activeSubscriptions.draftCount, 0);
      await request(endpoint + '&departmentId=' + south.id, { as: 'business-user', status: 403 });
    });

    await t.test('Admin and Manager drill-down APIs preserve current cohorts and approved reporting filters', async () => {
      const activeNorth = { buhId: north.id, vendorId: 1, status: 'active' };
      const { status: subscriptionStatus, ...dimensions } = activeNorth;
      const allocationCohort = { ...dimensions, subscriptionStatus };
      const financialScope = { buhId: north.id, status: 'active' };
      const chartReports = [
        ['monthly', 'monthly-cost-trends'], ['buhs', 'buh-expenditure'], ['divisions', 'division-expenditure'],
        ['departments', 'department-expenditure'], ['vendors', 'vendor-expenditure'], ['categories', 'category-expenditure'],
      ];
      for (const as of ['admin', 'it-manager']) {
        const dashboard = await request('/' + as + '/overview?' + new URLSearchParams({ ...feb, ...activeNorth }), { as });
        const portfolio = dashboard.operational;
        const vendors = await drill('/vendors', { ...allocationCohort, status: 'active' }, as);
        assert.equal(vendors.items.length, portfolio.activeVendors);
        assert.deepEqual(vendors.items.map(row => row.id), [1]);
        const register = await drill('/subscriptions', activeNorth, as);
        assert.equal(register.items.length, portfolio.activeSubscriptions);
        assert.deepEqual(register.items.map(row => row.id), [shared]);
        const northCohort = { buhId: north.id };
        assert.deepEqual((await drill('/vendors', { ...northCohort, subscriptionStatus: 'active', status: 'active' }, as))
          .items.map(row => row.id), [1]);
        assert.deepEqual((await drill('/subscriptions', { ...northCohort, status: 'active' }, as)).items.map(row => row.id), [shared]);

        const allocated = await drill('/licenses/allocations',
          { ...allocationCohort, status: 'allocated', portfolio: true }, as);
        assert.equal(allocated.total, portfolio.license.assigned);
        assert.ok(allocated.items.every(row => row.subscriptionId === shared && row.status === 'allocated'));
        assert.deepEqual(poolCounts(allocated.summary), dashboardPoolCounts(portfolio.license));
        const pools = await drill('/licenses/pools', allocationCohort, as);
        assert.ok(pools.pools.every(row => row.subscriptionId === shared));
        assert.deepEqual(poolCounts(pools.summary), dashboardPoolCounts(portfolio.license));
        const { vendorId: scopeVendorId, ...organization } = dimensions;
        const pagedScope = { ...organization, ...(scopeVendorId && { scopeVendorId }), scopeSubscriptionStatus: subscriptionStatus,
          scopeOperational: 'true', page: 1, pageSize: 1, eligibility: 'eligible', sort: 'pending', direction: 'desc' };
        const poolPage = await drill('/licenses/pools', pagedScope, as);
        assert.deepEqual(poolPage.pagination, { page: 1, pageSize: 1, total: 1, totalPages: 1 });
        assert.deepEqual(poolPage.pools.map(row => [row.subscriptionId, row.purchasedQuantity, row.assignedQuantity,
          row.pendingQuantity, row.reservedQuantity, row.availableQuantity]), [[shared, 10, 3, 1, 4, 6]]);
        assert.deepEqual(poolCounts(poolPage.summary), dashboardPoolCounts(portfolio.license));
        const emptyPage = await drill('/licenses/pools', { ...pagedScope, q: 'No matching pool' }, as);
        assert.equal(emptyPage.pagination.total, 0);
        assert.deepEqual(emptyPage.summary, poolPage.summary);

        const renewals = await drill('/renewals', { ...activeNorth, days: 30, portfolio: true }, as);
        assert.equal(renewals.pagination.total, portfolio.renewalsDue30);
        assert.deepEqual(renewals.items.map(row => row.termId), dashboard.charts.renewals.items.map(row => row.termId));
        const currentPortfolio = await request('/' + as + '/overview', { as });
        const schedule = await drill('/renewals', { status: 'active', portfolio: true }, as);
        assert.deepEqual(schedule.items.map(row => row.termId), currentPortfolio.charts.renewals.items.map(row => row.termId));
        const expiredOnly = await request('/' + as + '/overview?' + new URLSearchParams({ vendorId: 2, status: 'expired' }), { as });
        assert.equal((await drill('/subscriptions', { vendorId: 2, status: 'expired' }, as)).items.length,
          expiredOnly.operational.expiredSubscriptions);

        const licenseReport = await drill('/reports/license-utilization', activeNorth, as);
        assert.equal(licenseReport.summary.purchasedSeats, portfolio.license.purchased);
        assert.equal(licenseReport.summary.pendingSeats, dashboard.charts.license.pending);
        const ledger = await request('/' + as + '/overview?' + new URLSearchParams({ ...feb, ...financialScope }), { as });
        const { from, to } = ledger.filters;
        for (const [chart, report] of chartReports) {
          const response = await drill('/reports/' + report, { ...financialScope, from, to }, as);
          assert.deepEqual(currencyTotals(response.rows), currencyTotals(ledger.charts.expenditure[chart]), report);
        }
      }
    });

    await t.test('shared contracts retain whole-pool capacity in the dashboard, Pool and Allocation views', async () => {
      // Only Pool 1 has assignments in North. Pool 4 is full and belongs to the
      // same subscription, but its assigned employees are both in South.
      await db('subscription_license_pools').where('id', 4).update({ status: 'active', purchased_quantity: 2 });
      await db('license_allocations').insert([7, 8].map((employeeId, index) => ({
        license_pool_id: 4, subscription_id: shared, employee_id: employeeId, seat_number: index + 1,
        status: 'allocated', is_exclusive: false, allocated_by_user_id: 1, effective_date: asOf,
      })));
      try {
        const scope = { buhId: north.id, vendorId: 1 };
        const dashboard = await overview({ ...scope, status: 'active' });
        const license = dashboard.operational.license;
        const roster = await drill('/licenses/allocations', { ...scope, subscriptionStatus: 'active',
          portfolio: true, status: 'allocated' }, 'admin');
        const pools = await drill('/licenses/pools', { ...scope, subscriptionStatus: 'active' }, 'admin');
        assert.equal(license.purchased, 12);
        assert.equal(roster.total, license.assigned);
        assert.deepEqual(poolCounts(roster.summary), dashboardPoolCounts(license));
        assert.deepEqual(poolCounts(pools.summary), dashboardPoolCounts(license));
        assert.deepEqual(pools.pools.filter(row => row.subscriptionStatus === 'active' &&
          row.poolStatus === 'active' && row.licenseTypeStatus === 'active').map(row => row.id).sort((a, b) => a - b), [1, 4]);
        const individualPools = await drill('/reports/license-utilization', { ...scope, status: 'active' }, 'admin');
        assert.equal(individualPools.summary.purchasedSeats, 10);

        const southScope = { buhId: south.id, vendorId: 1 };
        const southDashboard = await overview({ ...southScope, status: 'active' });
        const southPools = await drill('/licenses/pools', { ...southScope, subscriptionStatus: 'active' }, 'admin');
        assert.equal(southPools.pools.find(row => row.id === 4)?.eligibility.code, 'pool_full');
        assert.equal(southDashboard.operational.license.purchased, 14);
        assert.deepEqual(poolCounts(southPools.summary), dashboardPoolCounts(southDashboard.operational.license));
      } finally {
        await db('subscription_license_pools').where('id', 4).update({ status: 'inactive' });
      }
    });

    await t.test('recurring KPIs normalize recorded billing cycles without posted expenditure and keep empty states distinct', async () => {
      const stop = new Error('Discard temporary recurring KPI rows');
      await assert.rejects(db.transaction(async fixture => {
        const organizationId = 90;
        const effective = shiftDay(asOf, -1);
        const entries = [
          { id: 90, cycle: 'yearly', total: '120000.00' },
          { id: 91, cycle: 'quarterly', total: '30000.00' },
          { id: 92, cycle: 'half_yearly', total: '60000.00' },
          { id: 93, cycle: 'two_year', total: '283200.00', tax: '43200.00' },
          { id: 94, cycle: 'other_multi_year', total: '480000.00', months: 48, currency: 'USD' },
          { id: 95, cycle: 'monthly', total: '0.00', monthly: '0.00', currency: 'EUR' },
          { id: 96, cycle: 'monthly', total: '999999.00', demo: true },
          { id: 97, cycle: 'one_time', total: '50000.00', monthly: '50000.00' },
          { id: 98, cycle: 'other_multi_year', total: '480000.00' },
          { id: 99, status: 'draft' },
        ];
        await fixture('buh_master').insert({ id: organizationId, buh_code: 'Fixture Cost Unit' });
        await fixture('divisions').insert({ id: organizationId, buh_id: organizationId, division_name: 'Fixture Cost Division' });
        await fixture('departments').insert({
          id: organizationId, division_id: organizationId, department_name: 'Fixture Cost Department',
        });
        await fixture('vendors').insert(entries.map(({ id }) => ({ id, vendor_name: 'Fixture Cost Vendor ' + id })));
        await fixture('products').insert(entries.map(({ id }) => ({
          id, vendor_id: id, category_id: 1, product_name: 'Fixture Cost Product ' + id,
        })));
        await fixture('subscriptions').insert(entries.map(({ id, status, demo }) => ({
          id, vendor_id: id, product_id: id, department_id: organizationId, pricing_model: 'fixed',
          status: status ?? 'active', subscription_name: 'Fixture Recorded Cost ' + id,
          subscription_reference_id: demo ? 'DEMO-LICENSE-COST-FIXTURE' : null,
        })));
        const priced = entries.filter(row => row.cycle);
        await fixture('subscription_terms').insert(priced.map(({ id, cycle }) => ({
          id, subscription_id: id, billing_cycle: cycle, start_date: effective,
        })));
        await fixture('subscription_financial_history').insert(priced.map(({ id, total, tax, monthly, months, currency }) => ({
          id, subscription_term_id: id, currency: currency ?? 'INR', pricing_model: 'fixed', total_amount: total,
          tax_amount: tax ?? null, billing_months: months ?? null, monthly_equivalent: monthly ?? null, effective_from: effective,
        })));

        const recurringDashboard = createItDashboardService({ database: () => fixture, loadPermissions });
        const read = (role, query) => recurringDashboard.getOverview({ user: {
          id: role === 'admin' ? 1 : 2, role,
        } }, role, query);
        const expected = (currency, monthlyEquivalentCost, annualizedRecurringCost) =>
          ({ currency, monthlyEquivalentCost, annualizedRecurringCost });

        for (const role of ['admin', 'it_manager']) {
          const source = await read(role, { departmentId: String(organizationId) });
          assert.equal(source.charts.expenditure.status, 'empty');
          assert.deepEqual(source.financial, {
            status: 'ready', eligibleActiveCount: 8, oneTimeCount: 1, missingPeriodCount: 1,
            excludedDemoCount: 1, draftCount: 1,
            recurringByCurrency: [
              expected('EUR', '0.00', '0.00'), expected('INR', '40000.00', '480000.00'),
              expected('USD', '10000.00', '120000.00'),
            ],
          });
          for (const id of [90, 91, 92, 93]) {
            const view = await read(role, { vendorId: String(id) });
            assert.deepEqual(view.financial.recurringByCurrency, [expected('INR', '10000.00', '120000.00')]);
          }
          const zero = await read(role, { vendorId: '95' });
          assert.equal(zero.financial.status, 'ready');
          assert.deepEqual(zero.financial.recurringByCurrency, [expected('EUR', '0.00', '0.00')]);
          const empty = { status: 'empty', recurringByCurrency: [], eligibleActiveCount: 0, oneTimeCount: 0,
            missingPeriodCount: 0, excludedDemoCount: 0, draftCount: 0 };
          const demo = await read(role, { vendorId: '96' });
          assert.deepEqual(demo.financial, { ...empty, excludedDemoCount: 1 });
          const oneTimeOnly = await read(role, { vendorId: '97' });
          assert.deepEqual(oneTimeOnly.financial, { ...empty, eligibleActiveCount: 1, oneTimeCount: 1 });
          const missing = await read(role, { vendorId: '98' });
          assert.deepEqual(missing.financial, { ...empty, eligibleActiveCount: 1, missingPeriodCount: 1 });
          const draft = await read(role, { vendorId: '99', status: 'draft' });
          assert.deepEqual(draft.financial, { ...empty, draftCount: 1 });
        }
        throw stop;
      }), error => error === stop);
    });

    await t.test('approved department allocations without recorded parents reconcile in staff charts and reports', async () => {
      const [legacyDepartment] = await db('departments').insert({ department_name: 'Fixture Department Without Parents' });
      const repository = createCostAllocationRepository(() => db);
      const month = historicalYear + '-03';
      const from = month + '-01';
      const to = month + '-31';
      await repository.postMonth(shared, month, 1, async () => ({
        approvalReference: 'Fixture posting with historical department only',
        lines: [
          { financialPeriodId: shared, currency: 'INR', amount: '42.00', bucket: 'allocated', method: 'seat_based',
            departmentId: legacyDepartment, departmentName: 'Fixture Department Without Parents' },
          { financialPeriodId: shared, currency: 'INR', amount: '8.00', bucket: 'pending', method: 'seat_based' },
          { financialPeriodId: shared, currency: 'INR', amount: '10.00', bucket: 'unused', method: 'seat_based' },
          { financialPeriodId: shared, currency: 'INR', amount: '5.00', bucket: 'unattributed', method: 'seat_based' },
        ],
      }));
      const selected = { calendarYear: historicalYear, month: 3 };
      const dashboard = await overview(selected);
      const manager = await request('/it-manager/overview?' + new URLSearchParams(selected), { as: 'it-manager' });
      const expenditure = dashboard.charts.expenditure;
      assert.deepEqual(manager.charts.expenditure, expenditure);
      assert.deepEqual(expenditure.monthly, [{ month, currency: 'INR', amount: '65.00' }]);
      for (const [series, type, group, name, id] of [
        ['departments', 'department-expenditure', 'department', 'Fixture Department Without Parents', legacyDepartment],
        ['divisions', 'division-expenditure', 'division', 'Division not recorded', null],
        ['buhs', 'buh-expenditure', 'buh', 'BUH not recorded', null],
      ]) {
        assert.deepEqual(expenditure[series], [{ id, name, currency: 'INR', amount: '42.00' }]);
        const report = await drill('/reports/' + type, { from, to }, 'admin');
        assert.deepEqual(report.rows.map(row => [row[group + 'Id'], row[group + 'Name'], row.currency, row.amount]),
          [[id, name, 'INR', '42.00']]);
        assert.deepEqual(currencyTotals(report.summary.byCurrency), { INR: '42.00' });
      }
      const scoped = await overview({ ...selected, departmentId: legacyDepartment });
      assert.deepEqual(scoped.charts.expenditure.divisions, expenditure.divisions);
      assert.deepEqual(scoped.charts.expenditure.monthly, [{ month, currency: 'INR', amount: '42.00' }]);
      const division = await overview({ ...selected, divisionId: north.id });
      const buh = await overview({ ...selected, buhId: north.id });
      assert.equal(division.charts.expenditure.status, 'empty');
      assert.equal(buh.charts.expenditure.status, 'empty');
      for (const key of ['vendors', 'categories']) {
        assert.deepEqual(currencyTotals(expenditure[key]), { INR: '65.00' });
      }
    });

    await t.test('staff charts fall back to classified SAMPLE rows with the selected filters and keep official reports separate', async () => {
      const { detectFinancialDataClass } = require('../src/modules/finance/financial-data-class.js');
      const { readMoney, decimalText } = require('../src/modules/finance/cost-calculation.service.js');
      const { SAMPLE_CLEANUP_ANCHORS } = require('../database/migrations/20261208000001_add_financial_sample_data_class.cjs');
      assert.equal(await detectFinancialDataClass(db), true);
      if (SAMPLE_CLEANUP_ANCHORS?.length) {
        await db('app_settings').insert(SAMPLE_CLEANUP_ANCHORS.map(([table, key]) => ({
          setting_key: key, setting_value: JSON.stringify({ table }), updated_by: 1, updated_at: db.fn.now(3), revision: 1,
        })));
      }
      const sampleYear = String(Number(historicalYear) - 1);
      for (const [subscriptionId, currency] of [[shared, 'INR'], [recurringUsd, 'USD']]) {
        const [term] = await db('subscription_terms').insert({ subscription_id: subscriptionId,
          billing_cycle: 'monthly', start_date: sampleYear + '-01-01', status: 'sample', data_class: 'sample' });
        const [period] = await db('subscription_financial_history').insert({ subscription_term_id: term,
          currency, total_amount: '35.00', monthly_equivalent: '35.00', effective_from: sampleYear + '-01-01',
          pricing_model: 'fixed', data_class: 'sample' });
        for (const year of [sampleYear, historicalYear]) {
          const date = year + '-02-01';
          const [month] = await db('subscription_cost_allocation_months').insert({ subscription_id: subscriptionId,
            period_month: date, approval_reference: 'SAMPLE dashboard fixture', posted_by: 1, data_class: 'sample' });
          const line = { subscription_id: subscriptionId, posting_id: month, period_month: date, financial_period_id: period,
            currency, data_class: 'sample' };
          await db('subscription_cost_allocations').insert([
            { ...line, allocation_basis: 'dedicated', bucket: 'allocated', amount: currency === 'INR' ? '30.00' : '7.50',
              department_id: north.id, division_id: north.id, buh_id: north.id, department_name: north.department,
              division_name: north.division, buh_name: north.buh },
            ...(currency === 'INR' ? [{ ...line, allocation_basis: 'organization_wide', bucket: 'unused', amount: '5.00' }] : []),
          ]);
          await db('subscription_cost_allocation_months').where('id', month).update({ posted_at: db.fn.now(3) });
        }
      }
      const expected = { INR: '35.00', USD: '7.50' };
      const sumRows = rows => Object.fromEntries(Object.keys(expected).map(currency => [currency,
        decimalText(rows.filter(row => row.currency === currency).reduce((sum, row) => sum + readMoney(row.amount), 0n))]));
      const filters = { calendarYear: sampleYear, month: 2 };
      assert.ok((await overview()).filterOptions.calendarYears.map(String).includes(sampleYear));
      for (const as of ['admin', 'it-manager']) {
        const dashboard = query => request('/' + as + '/overview?' + new URLSearchParams(query), { as });
        const { charts, financial, operational } = await dashboard(filters);
        const { expenditure } = charts;
        assert.equal(expenditure.source, 'sample');
        assert.equal(expenditure.status, 'ready');
        for (const key of ['monthly', 'departments', 'divisions', 'buhs', 'vendors', 'categories']) {
          assert.deepEqual(sumRows(expenditure[key]), expected, key);
        }
        assert.ok(expenditure.departments.some(row => row.id === null && row.amount === '5.00'));
        const scoped = await dashboard({ ...filters, departmentId: north.id, vendorId: 1 });
        assert.deepEqual(currencyTotals(scoped.charts.expenditure.monthly), { INR: '30.00' });
        const noPosting = await dashboard({ ...filters, month: 3 });
        assert.equal(noPosting.charts.expenditure.status, 'empty');
        assert.equal(noPosting.charts.expenditure.source, undefined);
        assert.deepEqual(financial, noPosting.financial);
        assert.deepEqual(operational, noPosting.operational);
        assert.deepEqual(charts.license, noPosting.charts.license);
        assert.deepEqual(charts.renewals, noPosting.charts.renewals);
        const official = (await dashboard(feb)).charts.expenditure;
        assert.equal(official.source, undefined);
        assert.deepEqual(currencyTotals(official.monthly), { INR: '49.98', USD: '70.20' });
      }
      const report = await readFinancialReport(db, 'monthly-cost-trends', { from: sampleYear + '-02-01', to: sampleYear + '-02-28' });
      assert.deepEqual(report.rows, []);
    });

    await t.test('staff vendor charts preserve billing history and exclude subscription duplicates', async () => {
      const [vendorId] = await db('vendors').insert({ vendor_name: 'Direct billing fixture', status: 'active' });
      const [usdVendorId] = await db('vendors').insert({ vendor_name: 'Direct USD fixture', status: 'active' });
      await db('vendor_billing_periods').insert([
        { vendor_id: vendorId, billing_cycle: 'yearly', currency: 'INR', amount: '120.00',
          effective_from: historicalYear + '-02-01 00:00:00', effective_to: historicalYear + '-03-01 00:00:00', changed_by: 1 },
        { vendor_id: vendorId, billing_cycle: 'every_two_months', currency: 'GBP', amount: '240.00',
          effective_from: historicalYear + '-03-01 00:00:00', changed_by: 1 },
        { vendor_id: usdVendorId, billing_cycle: 'quarterly', currency: 'USD', amount: '300.00',
          effective_from: asOf + ' 00:00:00', changed_by: 1 },
        { vendor_id: 1, billing_cycle: 'monthly', currency: 'GBP', amount: '999.00',
          effective_from: historicalYear + '-02-01 00:00:00', changed_by: 1 },
      ]);
      const portfolio = await overview();
      assert.deepEqual(portfolio.financial.recurringByCurrency, [
        { currency: 'GBP', monthlyEquivalentCost: '120.00', annualizedRecurringCost: '1440.00' },
        { currency: 'INR', monthlyEquivalentCost: '110.20', annualizedRecurringCost: '1322.40' },
        { currency: 'USD', monthlyEquivalentCost: '175.25', annualizedRecurringCost: '2103.00' },
      ]);
      assert.equal(portfolio.financial.directVendorCount, 2);
      const february = await overview(feb);
      const previousBilling = [{ id: vendorId, name: 'Direct billing fixture', currency: 'INR', amount: '10.00' }];
      assert.deepEqual(february.charts.expenditure.directVendors, previousBilling);
      assert.deepEqual(currencyTotals(february.charts.expenditure.monthly), { INR: '49.98', USD: '70.20' });
      const march = await overview({ ...feb, month: 3, vendorId });
      assert.deepEqual(march.charts.expenditure.directVendors, [
        { id: vendorId, name: 'Direct billing fixture', currency: 'GBP', amount: '120.00' },
      ]);
      assert.equal((await overview({ ...feb, vendorId, status: 'active' })).financial.directVendorCount, undefined);
      assert.equal((await overview({ ...feb, departmentId: north.id })).charts.expenditure.directVendors, undefined);
      const official = await readFinancialReport(db, 'vendor-expenditure', { vendorId });
      assert.deepEqual(official.rows, []);
      await db('vendors').where('id', vendorId).update({ status: 'inactive' });
      const inactive = await overview({ ...feb, vendorId });
      assert.deepEqual(inactive.charts.expenditure.directVendors, previousBilling);
      assert.deepEqual(inactive.financial.recurringByCurrency, []);
    });

    await t.test('the live grants on the existing session gate portfolio, expenditure and license visibility', async () => {
      const path = '/it-manager/overview?' + new URLSearchParams(feb);
      await request(path, { as: null, status: 401 });
      await request(path, { as: 'admin', status: 403 });
      await request(path, { as: 'business-user', status: 403 });
      await overview(feb, { as: 'business-user', status: 403 });
      const manager = await request(path, { as: 'it-manager' });
      const adminView = await overview(feb);
      assert.deepEqual(manager.operational, adminView.operational);
      assert.deepEqual(manager.charts, adminView.charts);
      assert.equal(adminView.actions, undefined);
      assert.equal(manager.actions, undefined);
      assert.equal(manager.mode, undefined);

      async function revoke(code) {
        const { id } = await db('permissions').where('code', code).first('id');
        await db('role_permissions').where({ role_id: 2, permission_id: id }).del();
      }
      await revoke('reports.view');
      const withoutReports = await request(path, { as: 'it-manager' });
      assert.equal(withoutReports.actions, undefined);
      assert.equal(withoutReports.charts.expenditure.status, 'forbidden');
      assert.equal(withoutReports.charts.expenditure.emptyReason, undefined);
      assert.equal(withoutReports.operational.license.purchased, 16);
      assert.ok(!JSON.stringify(withoutReports.charts).includes('70.20'));
      await revoke('licenses.view');
      const withoutLicenses = await request(path, { as: 'it-manager' });
      assert.equal(withoutLicenses.charts.license.status, 'forbidden');
      assert.equal(withoutLicenses.operational.license, undefined);
      assert.deepEqual(withoutLicenses.financial, adminView.financial);
      await revoke('subscriptions.view');
      const withoutSubscriptions = await request(path, { as: 'it-manager' });
      assert.equal(withoutSubscriptions.operational.status, 'forbidden');
      assert.equal(withoutSubscriptions.financial.status, 'forbidden');
      assert.equal(withoutSubscriptions.charts.renewals.status, 'forbidden');
      await revoke('dashboard.it_manager.view');
      await request(path, { as: 'it-manager', status: 403 });
    });
  } finally {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
