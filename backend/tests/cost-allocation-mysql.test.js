'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createCostAllocationRoutes } = require('../src/modules/cost-allocation/cost-allocation.routes.js');
const { createCostAllocationRepository } = require('../src/modules/cost-allocation/cost-allocation.repository.js');
const { createCostAllocationService } = require('../src/modules/cost-allocation/cost-allocation.service.js');
const { packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const terms = require('../database/migrations/20261123000006_create_subscription_terms.cjs');
const periods = require('../database/migrations/20261123000007_create_subscription_financial_history.cjs');
const rules = require('../database/migrations/20261123000010_create_subscription_cost_allocation_rules.cjs');
const ledger = require('../database/migrations/20261123000011_create_subscription_cost_allocations.cjs');
const costCenters = require('../database/migrations/20261127030001_add_cost_centers.cjs');
const financeInputs = require('../database/migrations/20261127050001_financial_period_inputs.cjs');
const version = require('../database/migrations/20261127060001_cost_allocation_engine.cjs');
const commercialTerms = require('../database/migrations/20261128000002_add_subscription_commercial_fields.cjs');

const rulesTable = 'subscription_cost_allocation_rules';
const ledgerTable = 'subscription_cost_allocations';
const monthsTable = 'subscription_cost_allocation_months';

async function runCostAllocationBrowserTest(db, service) {
  const [[{ fixtureSchema: schema }]] = await db.raw('SELECT DATABASE() AS fixtureSchema');
  assert.match(schema, /^cost_allocation_fixture_[a-f0-9]{12}$/u);
  const origin = 'http://127.0.0.1:5176';
  const cookie = newAuthToken();
  const nonce = newAuthToken();
  const csrf = newAuthToken();
  const user = { id: '1', role: 'admin' };
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return token === cookie ? { user, passwordChangeRequired: false } : null; } },
  };
  const grants = ['dashboard.admin.view', 'settings.manage'];
  const app = express();
  app.get('/fixture-identity', (_request, response) => response.json({ nonce, schema }));
  app.use('/api/v1/cost-allocation', express.json(), createCostAllocationRoutes(auth,
    async (id, role, requested) => id === user.id && role === user.role
      ? requested.filter(code => grants.includes(code)) : [], service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const frontend = path.resolve(__dirname, '../../frontend');
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('DB_')));
    const { stdout } = await promisify(execFile)(process.execPath, [
      path.join(frontend, 'node_modules/@playwright/test/cli.js'), 'test',
      '--config', 'playwright.directory.config.js', 'cost-allocation.spec.js',
      '--grep', 'approved allocation posts and closes in isolated MySQL',
    ], {
      cwd: frontend,
      env: {
        ...env, COST_ALLOCATION_FIXTURE_ORIGIN: origin,
        COST_ALLOCATION_FIXTURE_API: 'http://127.0.0.1:' + server.address().port,
        COST_ALLOCATION_FIXTURE_NONCE: nonce, COST_ALLOCATION_FIXTURE_SESSION: cookie, COST_ALLOCATION_FIXTURE_CSRF: csrf,
      },
      timeout: 90_000,
    });
    console.log(stdout.trim());
  } catch (error) {
    throw new Error('Isolated Cost Allocation browser test failed.\n' + (error.stdout ?? ''));
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
}

async function seedSchema(db) {
  const sourceColumns = {
    users: ', employee_id INT UNSIGNED, role_id INT UNSIGNED, status VARCHAR(30), ' +
      'password_change_required BOOLEAN DEFAULT FALSE, temporary_password_expires_at TIMESTAMP NULL',
    buh_master: ', buh_code VARCHAR(60), buh_name VARCHAR(150) NULL, head_employee_id INT UNSIGNED, status VARCHAR(8) DEFAULT \'Active\', ' +
      'archived_at DATETIME(3) NULL',
    divisions: ', buh_id INT UNSIGNED, division_name VARCHAR(150), status VARCHAR(8) DEFAULT \'active\', archived_at DATETIME(3) NULL',
    departments: ', division_id INT UNSIGNED, department_name VARCHAR(150), status VARCHAR(20) DEFAULT \'active\', ' +
      'archived_at DATETIME(3) NULL',
    subscriptions: ', department_id INT UNSIGNED, division_id INT UNSIGNED, buh_id INT UNSIGNED, ' +
      'product_id INT UNSIGNED, vendor_id INT UNSIGNED, ' +
      'subscription_reference_id VARCHAR(100), subscription_name VARCHAR(255), status VARCHAR(30), pricing_model VARCHAR(30), internal_notes TEXT',
    employees: ', employee_code VARCHAR(80), full_name VARCHAR(200), department_id INT UNSIGNED, is_active BOOLEAN DEFAULT TRUE, exit_date DATE NULL',
    products: ', category_id INT UNSIGNED, vendor_id INT UNSIGNED, product_name VARCHAR(255)',
    vendors: ', vendor_name VARCHAR(255)',
    product_categories: ', category_name VARCHAR(100)',
  };
  for (const [table, columns] of Object.entries(sourceColumns)) {
    await db.raw('CREATE TABLE ?? (id INT UNSIGNED PRIMARY KEY' + columns + ') ENGINE=InnoDB', [table]);
  }
  for (const migration of [terms, periods, rules, ledger, costCenters, financeInputs, commercialTerms]) await migration.up(db);
  const seatAndGovernanceMigrations = [
    '20261123000008_create_subscription_invoices',
    '20261123000009_create_subscription_renewals',
    '20261125000002_create_license_types',
    '20261125000003_create_subscription_license_pools',
    '20261125000004_create_license_allocations',
    '20261125000005_create_license_allocation_history',
    '20261126000002_add_subscription_license_pool_status',
    '20261126000003_add_license_allocation_lifecycle',
    '20261126000004_extend_license_history_events',
    '20261127010002_structure_license_allocation_history',
    '20261127020001_create_employee_organization_history',
    '20261127090001_expand_subscription_renewal_workflow',
    '20261127110001_create_approval_workflow',
    '20261127130001_extend_central_audit_log',
  ];
  for (const migration of seatAndGovernanceMigrations) await require('../database/migrations/' + migration + '.cjs').up(db);
  const dimensions = [1, 2, 3];
  await db('users').insert(dimensions.map(id => ({ id })));
  await db('buh_master').insert(dimensions.map(id => ({ id, buh_code: 'BUH ' + id })));
  await db('divisions').insert(dimensions.map(id => ({ id, buh_id: id, division_name: 'Division ' + id })));
  await db('departments').insert(['Engineering', 'IT', 'Operations'].map((name, index) => ({
    id: index + 1, division_id: index + 1, department_name: name,
  })));
  await db('product_categories').insert({ id: 1, category_name: 'Software' });
  await db('products').insert({ id: 1, category_id: 1 });
  await db('subscriptions').insert([1, 2, 3, 4].map(id => ({ id, product_id: 1, status: 'active', pricing_model: 'fixed' })));
  await db('cost_centers').insert({ id: 1, department_id: 1, cost_center_code: 'FIX', cost_center_name: 'Fixture' });
  await db('subscriptions').whereIn('id', [1, 4]).update({ cost_center_id: 1, department_id: 1 });
  await db('subscription_terms').insert([
    { id: 1, subscription_id: 1, billing_cycle: 'monthly' },
    { id: 2, subscription_id: 2, billing_cycle: 'monthly' },
    { id: 3, subscription_id: 4, billing_cycle: 'yearly' },
  ]);
  await db('subscription_financial_history').insert([
    { id: 1, subscription_term_id: 1, currency: 'INR', total_amount: '10000.00', effective_from: '2025-01-01' },
    { id: 2, subscription_term_id: 2, currency: 'INR', total_amount: '9999.00', effective_from: '2025-01-01' },
    { id: 3, subscription_term_id: 3, currency: 'INR', total_amount: '120000.00', effective_from: '2025-01-01',
      pricing_model: 'fixed', monthly_equivalent: '10000.00' },
  ]);
  await db(rulesTable).insert({ subscription_id: 3, allocation_method: 'organization_wide', effective_from: '2025-01-01' });
  await db(ledgerTable).insert({
    subscription_id: 3, period_month: '2025-04-01', allocation_basis: 'organization_wide', amount: '35.78', is_locked: true,
  });
}

async function seedDemoFixture(db) {
  await db('vendors').insert({ id: 3, vendor_name: 'QUADRASYSTEMS.NET INDIA PRIVATE LIMITED' });
  await db('products').insert({ id: 15, vendor_id: 3, category_id: 1, product_name: 'Microsoft 365' });
  await db('subscriptions').insert({
    id: 48, vendor_id: 3, product_id: 15, status: 'active',
    subscription_reference_id: 'DEMO-LICENSE-ORIGINAL-48',
    subscription_name: 'Microsoft 365 - Quadra Service Review', department_id: 1, cost_center_id: 1,
  });
  await db('subscription_terms').insert({ id: 7, subscription_id: 48, billing_cycle: 'yearly' });
  const { today, yesterday, tomorrow } = await db.select(db.raw(
    "DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
    "DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 1 DAY), '%Y-%m-%d') AS yesterday, " +
    "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 1 DAY), '%Y-%m-%d') AS tomorrow",
  )).first();
  await db('subscription_financial_history').insert({
    id: 7, subscription_term_id: 7, currency: 'INR', quantity: 30, unit_price: '0.00', total_amount: '0.00',
    monthly_equivalent: '0.00', discount_amount: '0.00', tax_percentage: '0.0000', tax_amount: '0.00',
    effective_from: yesterday, change_reason: 'DEMO / NOT REAL PROCUREMENT - license entitlement activation (zero cost)',
  });
  await db('employees').insert(Array.from({ length: 18 }, (_, i) => ({
    id: 101 + i, employee_code: 'FIX-SNAPSHOT-' + i, full_name: 'Snapshot Fixture ' + i,
    department_id: i < 10 ? 1 : 2,
  })));
  await db.transaction(async fixture => {
    const memberships = await fixture('employees as e')
      .join('departments as d', 'd.id', 'e.department_id').join('divisions as v', 'v.id', 'd.division_id')
      .join('buh_master as b', 'b.id', 'v.buh_id').whereBetween('e.id', [101, 118])
      .select('e.id as employee_id', 'd.id as department_id', 'v.id as division_id', 'b.id as buh_id',
        'd.department_name', 'v.division_name', 'b.buh_code as buh_label');
    await fixture.raw('SET timestamp = ?', [Date.parse(yesterday + 'T13:00:00Z') / 1000]);
    try {
      await fixture('employee_organization_history').insert(memberships.map(membership => ({
        ...membership, effective_from: yesterday, source: 'baseline',
      })));
    } finally {
      await fixture.raw('SET timestamp = DEFAULT');
    }
  });
  await db('license_types').insert({ id: 1, code: 'DEMO-NAMED-SEAT', name: 'Microsoft 365 fixture', is_exclusive: true });
  await db('subscription_license_pools').insert({ id: 7, subscription_id: 48, license_type_id: 1, purchased_quantity: 30 });
  await db('license_allocations').insert(Array.from({ length: 18 }, (_, i) => ({
    license_pool_id: 7, subscription_id: 48, employee_id: 101 + i, seat_number: i + 1, is_exclusive: true,
    allocated_at: yesterday + ' 00:00:00.000', effective_date: yesterday, allocated_by_user_id: 1,
  })));
  return { today, tomorrow };
}

async function allocationSnapshot(db) {
  const tables = [
    'subscriptions', 'subscription_terms', 'subscription_financial_history', 'subscription_invoices', rulesTable,
    ledgerTable, monthsTable, 'license_allocations', 'subscription_license_pools', 'employee_organization_history',
    'cost_centers',
  ];
  return Promise.all(tables.map(table => db(table).select('*').orderBy('id')));
}

async function seedReportingFixture(db) {
  const accessMigrations = [
    '20261118000002_create_roles',
    '20261118000003_create_permissions',
    '20261118000004_create_role_permissions',
    '20261119000003_create_user_organization_scopes',
  ];
  for (const migration of accessMigrations) await require('../database/migrations/' + migration + '.cjs').up(db);
  await db('roles').insert({ id: 1, name: 'Fixture Business User', code: 'business_user' });
  await db('permissions').insert({ id: 1, code: 'organization.finance.view' });
  await db('role_permissions').insert({ role_id: 1, permission_id: 1 });
  for (const id of [1, 2]) {
    const employeeId = 300 + id;
    await db('employees').insert({ id: employeeId, employee_code: 'FIX-SCOPE-' + id, full_name: 'Fixture Head ' + id });
    await db('users').where({ id }).update({ employee_id: employeeId, role_id: 1, status: 'active' });
    await db('buh_master').where({ id }).update({ head_employee_id: employeeId });
    await db('user_organization_scopes').insert({ user_id: id, buh_id: id });
  }
  await db('employees').insert({ id: 303, employee_code: 'FIX-SCOPE-3', full_name: 'Fixture Scoped Business User' });
  await db('users').where({ id: 3 }).update({ employee_id: 303, role_id: 1, status: 'active' });
  await db('vendors').insert({ id: 1, vendor_name: 'Reporting Fixture Vendor' });
  await db('product_categories').insert({ id: 2, category_name: 'Reporting Fixture Category' });
  await db('products').insert({ id: 71, vendor_id: 1, category_id: 2, product_name: 'Reporting Fixture Product' });
  await db('subscriptions').insert([
    { id: 51, subscription_name: 'Report A', department_id: 1, buh_id: 2 },
    { id: 52, subscription_name: 'Report B', department_id: 2, buh_id: 1 },
    { id: 53, subscription_name: 'Report demo', department_id: 1 },
    { id: 54, subscription_name: 'Report legacy unapproved', department_id: 1 },
    { id: 55, subscription_name: 'Report owned directly', buh_id: 1 },
    { id: 56, subscription_name: 'Report unfinished', department_id: 1 },
    { id: 57, subscription_name: 'Report USD expired', department_id: 1, status: 'expired' },
    { id: 58, subscription_name: 'Report unassigned' },
  ].map(row => ({ vendor_id: 1, product_id: 71, status: 'active', department_id: null, buh_id: null, ...row })));
  const sourceIds = [51, 52, 53, 56, 57];
  await db('subscription_terms').insert(sourceIds.map(id => ({ id, subscription_id: id, billing_cycle: 'monthly' })));
  await db('subscription_financial_history').insert(sourceIds.map(id => ({
    id, subscription_term_id: id, currency: id === 57 ? 'USD' : 'INR', total_amount: '0.00',
    effective_from: '2024-01-01', change_reason: id === 53 ? 'DEMO / NOT REAL PROCUREMENT - historical fixture' : null,
  })));
  const repository = createCostAllocationRepository(() => db);
  function departmentLine(subscriptionId, organizationId, departmentName, amount) {
    return {
      financialPeriodId: subscriptionId, method: 'dedicated', bucket: 'allocated', amount,
      currency: subscriptionId === 57 ? 'USD' : 'INR', departmentId: organizationId, divisionId: organizationId,
      buhId: organizationId, departmentName, divisionName: 'Division ' + organizationId,
      buhName: 'Historical FIX-SCOPE-' + organizationId,
    };
  }
  const references = [
    [51, '2025-01', [departmentLine(51, 1, 'Engineering archived snapshot', '100.00')]],
    [51, '2025-02', [departmentLine(51, 1, 'Engineering recorded February', '200.00'),
      { financialPeriodId: 51, method: 'seat_based', bucket: 'unused', amount: '40.00', currency: 'INR' }]],
    [52, '2025-02', [departmentLine(52, 2, 'IT', '900.00')]],
    [53, '2025-02', [departmentLine(53, 1, 'Demo', '999.99')]],
    [57, '2025-01', [departmentLine(57, 1, 'Engineering archived snapshot', '70.00')]],
    [57, '2025-02', [departmentLine(57, 1, 'Engineering recorded February', '50.00')]],
  ];
  for (const [subscriptionId, month, lines] of references) {
    await repository.postMonth(subscriptionId, month, 1, async () => ({ approvalReference: 'isolated reporting approval', lines }));
  }
  await repository.closeMonth(51, '2025-02', 1);
  await db(ledgerTable).insert({
    subscription_id: 54, period_month: '2025-02-01', allocation_basis: 'dedicated',
    amount: '888.00', buh_id: 1, division_id: 1, department_id: 1,
  });
  const [building] = await db(monthsTable).insert({
    subscription_id: 56, period_month: '2025-02-01', approval_reference: 'fixture unfinished staging', posted_by: 1,
  });
  await db(ledgerTable).insert({
    subscription_id: 56, period_month: '2025-02-01', posting_id: building, financial_period_id: 56,
    allocation_basis: 'dedicated', bucket: 'allocated', currency: 'INR', amount: '666.00',
    buh_id: 1, division_id: 1, department_id: 1,
  });
}

function approval() {
  const line = (bucket, amount, departmentId, departmentName) => ({
    financialPeriodId: 1, bucket, currency: 'INR', amount, method: 'seat_based',
    departmentId: departmentId ?? null, departmentName: departmentName ?? null,
    divisionId: departmentId ?? null, divisionName: departmentId ? 'Division ' + departmentId : null,
    buhId: departmentId === 3 ? null : departmentId ?? null,
    buhName: departmentId && departmentId !== 3 ? 'BUH ' + departmentId : null,
    costCenterId: departmentId === 1 ? 1 : null,
  });
  return {
    approvalReference: 'fixture approval only',
    lines: [
      line('allocated', '4000.00', 1, 'Engineering'), line('allocated', '2500.00', 2, 'IT'),
      line('allocated', '2000.00', 3, 'Operations'), line('unused', '1000.00'), line('pending', '500.00'),
    ],
  };
}

test('isolated MySQL preserves legacy allocations and enforces transactional versioning, postings and close', {
  skip: process.env.COST_ALLOCATION_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL server.');
  const { database: _configuredDatabase, ...connection } = config.connection;
  const schema = 'cost_allocation_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  let created = false;
  let db;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await seedSchema(db);
    await version.up(db);
    await version.down(db);
    assert.equal((await db(ledgerTable).where({ subscription_id: 3 }).first()).amount, '35.78');
    await assert.rejects(db(ledgerTable).where({ subscription_id: 3 }).delete(), /Locked subscription cost allocations/);
    await version.up(db);

    const repository = createCostAllocationRepository(() => db);
    const baseRule = await repository.addRule(1, {
      method: 'seat_based', effectiveFrom: '2025-01-01', effectiveTo: null, targets: [],
    }, 1);
    const { createdAt, updatedAt, ...baseRuleValues } = baseRule;
    assert.ok(createdAt instanceof Date);
    assert.deepEqual(updatedAt, createdAt);
    assert.deepEqual(baseRuleValues, {
      id: baseRule.id, method: 'seat_based', effectiveFrom: '2025-01-01', effectiveTo: null, currency: null,
      createdBy: 1, targets: [],
    });
    const proposedRule = {
      method: 'percentage', effectiveFrom: '2025-05-16', effectiveTo: null,
      targets: [{ departmentId: 1, percentage: '60.0000' }, { departmentId: 2, percentage: '40.0000' }],
    };
    await assert.rejects(repository.addRule(1, proposedRule, 1), { code: 'COST_ALLOCATION_RULE_OVERLAP' });
    const periodsWithoutSave = { ...proposedRule, supersedeCurrent: true };
    await assert.rejects(repository.addRule(1, periodsWithoutSave, 1, {
      validate: async () => { throw new Error('fixture validation rollback'); },
    }), /fixture validation rollback/);
    assert.equal((await repository.listRules(1))[0].effectiveTo, null);
    const nextRule = await repository.addRule(1, periodsWithoutSave, 1, {
      async validate(trx, proposal) {
        assert.ok(trx.isTransaction);
        assert.equal(proposal.find(row => row.id === baseRule.id).effectiveTo, '2025-05-15');
        assert.equal(proposal.find(row => row.method === 'percentage').targets.length, 2);
      },
    });
    assert.deepEqual(nextRule.targets, [
      { departmentId: 1, percentage: '60.0000', amount: null }, { departmentId: 2, percentage: '40.0000', amount: null },
    ]);
    assert.equal((await repository.listRules(1)).find(row => row.id === baseRule.id).effectiveTo, '2025-05-15');
    await assert.rejects(db(rulesTable).where({ rule_set_id: baseRule.id }).delete(), /Saved allocation rules cannot be deleted/);
    await assert.rejects(repository.addRule(3, periodsWithoutSave, 1), { code: 'COST_ALLOCATION_RULE_OVERLAP' });

    const manualRule = await repository.addRule(2, {
      method: 'manual', effectiveFrom: '2025-06-01', effectiveTo: '2025-06-30',
      targets: [{ departmentId: 2, amount: '9999.00' }],
    }, 1, { async validate() { return { currency: 'INR' }; } });
    assert.equal(manualRule.currency, 'INR');
    assert.deepEqual(manualRule.targets, [{ departmentId: 2, percentage: null, amount: '9999.00' }]);
    const ruleAudits = await db('audit_logs').where({ module: 'cost_allocation' }).orderBy('id');
    assert.deepEqual(ruleAudits.map(row => row.action), ['rule_created', 'rule_superseded', 'rule_created']);
    const supersededAudit = ruleAudits[1];
    const previousRule = typeof supersededAudit.previous_values === 'string'
      ? JSON.parse(supersededAudit.previous_values) : supersededAudit.previous_values;
    const nextRules = typeof supersededAudit.new_values === 'string'
      ? JSON.parse(supersededAudit.new_values) : supersededAudit.new_values;
    assert.equal(previousRule.rule.id, baseRule.id);
    assert.equal(previousRule.rule.effectiveTo, null);
    assert.equal(nextRules.supersededRule.effectiveTo, '2025-05-15');
    assert.equal(nextRules.rule.id, nextRule.id);

    const legacy = await repository.readMonth(3, '2025-04');
    assert.equal(legacy.legacy, true);
    assert.equal(legacy.status, 'closed');
    assert.equal(legacy.items[0].amount, '35.78');
    await assert.rejects(repository.postMonth(3, '2025-04', 1, approval), { code: 'COST_ALLOCATION_MONTH_EXISTS' });

    let callbacks = 0;
    const buildPosting = async trx => {
      callbacks += 1;
      assert.ok(trx.isTransaction);
      return approval();
    };
    const competing = await Promise.allSettled([
      repository.postMonth(1, '2025-04', 1, buildPosting), repository.postMonth(1, '2025-04', 2, buildPosting),
    ]);
    const posted = competing.find(result => result.status === 'fulfilled').value;
    const rejected = competing.find(result => result.status === 'rejected').reason;
    assert.equal(rejected.code, 'COST_ALLOCATION_MONTH_EXISTS');
    assert.equal(callbacks, 1);
    assert.equal(posted.status, 'posted');
    assert.equal(posted.approvalReference, 'fixture approval only');
    assert.deepEqual(posted.items.map(row => [row.bucket, row.departmentName, row.amount]), [
      ['allocated', 'Engineering', '4000.00'], ['allocated', 'IT', '2500.00'],
      ['allocated', 'Operations', '2000.00'], ['pending', null, '500.00'], ['unused', null, '1000.00'],
    ]);
    assert.equal(posted.items[0].costCenterId, 1);
    assert.equal(posted.items[2].buhId, null);
    assert.ok(posted.items.every(row => !row.isLocked && row.financialPeriodId === 1));
    await assert.rejects(db(ledgerTable).where({ id: posted.items[0].id }).update({ amount: '1.00' }),
      /Posted ledger entries can only be locked/);
    await assert.rejects(db(ledgerTable).where({ id: posted.items[0].id }).delete(), /Posted ledger entries cannot be deleted/);
    await assert.rejects(db(ledgerTable).insert({
      subscription_id: 1, period_month: '2025-04-01', allocation_basis: 'organization_wide', amount: '1.00',
    }), /protected posting/);

    const [unlockedLegacyId] = await db(ledgerTable).insert({
      subscription_id: 2, period_month: '2025-03-01', allocation_basis: 'organization_wide', amount: '1.00',
    });
    await assert.rejects(db(ledgerTable).where({ id: unlockedLegacyId })
      .update({ subscription_id: 1, period_month: '2025-04-01' }), /protected posting/);
    assert.equal((await db(ledgerTable).where({ id: unlockedLegacyId }).first()).subscription_id, 2);

    const closed = await repository.closeMonth(1, '2025-04', 2);
    assert.equal(closed.status, 'closed');
    assert.equal(closed.closedBy, 2);
    assert.ok(closed.items.every(row => row.isLocked));
    await assert.rejects(repository.closeMonth(1, '2025-04', 2), { code: 'COST_ALLOCATION_MONTH_NOT_CLOSABLE' });
    await assert.rejects(db(monthsTable).where({ id: posted.postingId }).update({ closed_at: null, closed_by: null }),
      /can only advance/);
    await assert.rejects(db(ledgerTable).where({ id: posted.items[0].id }).update({ department_name: 'Changed' }),
      /Locked subscription cost allocations/);

    const { currentMonth } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m') AS currentMonth")).first();
    await assert.rejects(repository.postMonth(1, currentMonth, 1, approval), { code: 'COST_ALLOCATION_MONTH_IN_PROGRESS' });
    await repository.postMonth(1, '2025-06', 1, approval);
    await assert.rejects(repository.addRule(1, {
      method: 'equal', effectiveFrom: '2025-06-15', effectiveTo: null, targets: [{ departmentId: 2 }],
      supersedeCurrent: true,
    }, 1), { code: 'COST_ALLOCATION_RULE_POSTED' });

    await assert.rejects(repository.postMonth(2, '2025-04', 1, approval), /matching posted financial period/);
    assert.equal((await repository.readMonth(2, '2025-04')).status, 'unposted');
    assert.equal(await db(monthsTable).where({ subscription_id: 2 }).first('id'), undefined);

    await t.test('manual rule save, preview, policy gating, posting and close use the real service and calculator', async () => {
      const unapproved = createCostAllocationService({ database: () => db });
      const month = '2025-04';
      const body = { month };
      const rule = {
        method: 'manual', effectiveFrom: month + '-01', effectiveTo: month + '-30',
        targets: [{ departmentId: 1, amount: '6250.00' }, { departmentId: 2, amount: '3750.00' }],
      };
      await assert.rejects(unapproved.addRule('4', {
        ...rule, targets: [{ departmentId: 1, amount: '9999.99' }],
      }, '1'), { code: 'MANUAL_COST_NOT_RECONCILED' });
      assert.deepEqual(await unapproved.rules('4'), []);
      const saved = await unapproved.addRule('4', rule, '1');
      assert.equal(saved.currency, 'INR');
      const preview = await unapproved.preview('4', { month, recognitionMethod: 'calendar_days' });
      assert.equal(preview.postingStatus, 'approval_required');
      assert.deepEqual(preview.issues, []);
      assert.deepEqual(preview.totals, [{
        currency: 'INR', recognizedAmount: '10000.00', allocatedAmount: '10000.00',
        unusedAmount: '0.00', pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true,
      }]);
      assert.deepEqual(preview.lines.map(row => [row.departmentName, row.costCenterId, row.amount]), [
        ['Engineering', 1, '6250.00'], ['IT', null, '3750.00'],
      ]);
      assert.deepEqual(preview.rollups.costCenters, [{ id: 1, name: 'Fixture', currency: 'INR', amount: '6250.00' }]);
      assert.equal(preview.seatSnapshot.poolCount, 0);
      assert.equal(preview.seatSnapshot.available, 0);
      assert.deepEqual(preview.seatSnapshot.pools, []);
      assert.equal((await unapproved.preview('3', { month, recognitionMethod: 'calendar_days' })).issues[0].code,
        'SUBSCRIPTION_TERM_REQUIRED');
      await assert.rejects(unapproved.post('4', body, '1'), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
      await assert.rejects(unapproved.close('4', body, '1'), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
      assert.equal((await unapproved.ledger('4', body)).status, 'unposted');
      const pending = await unapproved.ledger('4', body, { includeActions: true, canManage: false });
      assert.deepEqual([pending.actions.post, pending.actions.close, pending.actions.reasonCode],
        [false, false, 'ACCOUNTING_POLICY_APPROVAL_REQUIRED']);

      const isolatedApproval = createCostAllocationService({
        database: () => db,
        async approvedPolicy(id, selectedMonth) {
          assert.equal(id, 4);
          assert.equal(selectedMonth, month);
          return { ...preview.assumptions, closingMethod: 'completed_month', approvalReference: 'isolated manual fixture' };
        },
      });
      assert.deepEqual((await isolatedApproval.ledger('4', body, { includeActions: true })).actions,
        { post: true, close: false });
      assert.deepEqual((await isolatedApproval.ledger('4', body, { includeActions: true, canManage: false })).actions,
        { post: false, close: false });
      const manualPosted = await isolatedApproval.post('4', body, '1');
      assert.equal(manualPosted.status, 'posted');
      assert.equal(manualPosted.postedBy, 1);
      assert.ok(manualPosted.items.every(row => row.calculatedAt instanceof Date));
      assert.deepEqual(manualPosted.items.map(row => [row.financialPeriodId, row.amount]), [[3, '6250.00'], [3, '3750.00']]);
      assert.deepEqual((await isolatedApproval.ledger('4', body, { includeActions: true })).actions,
        { post: false, close: true });
      const manualClosed = await isolatedApproval.close('4', body, '2');
      assert.equal(manualClosed.status, 'closed');
      assert.equal(manualClosed.closedBy, 2);
      assert.ok(manualClosed.items.every(row => row.isLocked));
      const auditRows = await db('audit_logs').where({ module: 'cost_allocation', record_id: 4 })
        .whereIn('action', ['month_posted', 'month_closed']).orderBy('id').select('action', 'actor_user_id');
      assert.deepEqual(auditRows, [
        { action: 'month_posted', actor_user_id: 1 }, { action: 'month_closed', actor_user_id: 2 },
      ]);
      await db('departments').where({ id: 1 }).update({ department_name: 'Fixture department renamed' });
      assert.equal((await unapproved.ledger('4', body)).items[0].departmentName, 'Engineering');

      if (process.env.COST_ALLOCATION_BROWSER_TEST === '1') {
        const service = createCostAllocationService({
          database: () => db,
          async approvedPolicy(id, selectedMonth) {
            if (id !== 4 || selectedMonth !== '2025-05') return null;
            return { ...preview.assumptions, closingMethod: 'completed_month', approvalReference: 'isolated browser policy' };
          },
        });
        const month = '2025-05-01';
        await runCostAllocationBrowserTest(db, service);
        const control = await db(monthsTable).where({ subscription_id: 4, period_month: month }).first();
        assert.equal(control.approval_reference, 'isolated browser policy');
        assert.equal(control.posted_by, 1);
        assert.equal(control.closed_by, 1);
        assert.ok(control.posted_at && control.closed_at);
        const lines = await db(ledgerTable).where({ posting_id: control.id }).orderBy('department_id');
        assert.deepEqual(lines.map(line => [line.department_id, line.financial_period_id, line.amount, Boolean(line.is_locked)]),
          [[1, 3, '6000.00', true], [2, 3, '4000.00', true]]);
        await assert.rejects(service.post('4', { month: month.slice(0, 7) }, '1'), { code: 'COST_ALLOCATION_MONTH_EXISTS' });
      }
    });

    await t.test('read-only demo uses a real MySQL pool, membership history and organization joins', async () => {
      const { createCostAllocationDemoService } = require('../src/modules/cost-allocation/cost-allocation-demo.service.js');
      const { today, tomorrow } = await seedDemoFixture(db);
      const demo = createCostAllocationDemoService({ database: () => db });
      const before = await allocationSnapshot(db);

      const catalog = await demo.catalog();
      assert.deepEqual(catalog.subscriptions.map(row => row.id), [48]);
      assert.equal(catalog.unavailableIds.length, 5);
      assert.equal(catalog.subscriptions[0].defaultMonthlyCost, '12000.00');
      const preview = await demo.preview('48', {});
      assert.equal(preview.mode, 'demo_snapshot');
      assert.equal(preview.posted, false);
      assert.equal(preview.postingStatus, 'demo_only');
      assert.deepEqual(preview.financialPeriodIds, []);
      assert.equal(preview.asOf, today);
      assert.equal(preview.month, today.slice(0, 7));
      assert.equal(preview.method, 'seat_based');
      assert.deepEqual(preview.seats, { purchased: 30, allocated: 18, available: 12, pending: 0, unattributed: 0 });
      assert.equal(preview.metrics.monthlyCostPerSeat, '400.00');
      assert.equal(preview.metrics.annualizedRecurringCost, '144000.00');
      const total = {
        currency: 'INR', recognizedAmount: '12000.00', allocatedAmount: '7200.00',
        unusedAmount: '4800.00', pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true,
      };
      assert.deepEqual(preview.totals, [total]);
      const selectedMonth = today.startsWith('2030-02') ? '2030-03' : '2030-02';
      const adjustedMonth = await demo.preview('48', { month: selectedMonth });
      assert.equal(adjustedMonth.month, selectedMonth);
      assert.equal(adjustedMonth.asOf, today);
      assert.deepEqual(adjustedMonth.totals, [total]);
      assert.deepEqual(adjustedMonth.seats, preview.seats);
      assert.deepEqual(adjustedMonth.financialPeriodIds, []);
      assert.equal(adjustedMonth.posted, false);
      function assignedAmounts(result) {
        return result.lines.filter(row => row.bucket === 'allocated')
          .map(row => [row.departmentId, row.amount]).sort(([a], [b]) => a - b);
      }
      assert.deepEqual(assignedAmounts(preview), [[1, '4000.00'], [2, '3200.00']]);
      assert.equal(preview.lines.find(row => row.departmentId === 1).costCenterId, 1);
      assert.equal(preview.lines.find(row => row.departmentId === 2).costCenterId, null);
      for (const level of ['departments', 'divisions', 'buhs']) {
        assert.deepEqual(preview.rollups[level].map(row => [row.id, row.amount]).sort(([a], [b]) => a - b),
          [[1, '4000.00'], [2, '3200.00']]);
      }

      const methods = [
        ['dedicated', [], [[1, '12000.00']]],
        ['equal', [{ departmentId: 1 }, { departmentId: 2 }], [[1, '6000.00'], [2, '6000.00']]],
        ['license_based', [{ departmentId: 1 }, { departmentId: 2 }], [[1, '6666.67'], [2, '5333.33']]],
        ['percentage', [{ departmentId: 1, percentage: '60' }, { departmentId: 2, percentage: '40' }],
          [[1, '7200.00'], [2, '4800.00']]],
        ['manual', [{ departmentId: 1, amount: '6250.00' }, { departmentId: 2, amount: '5750.00' }],
          [[1, '6250.00'], [2, '5750.00']]],
      ];
      for (const [method, targets, expected] of methods) {
        const result = await demo.preview('48', { monthlyCost: '12000.00', method, targets });
        assert.deepEqual(assignedAmounts(result), expected, method);
        assert.equal(result.totals[0].reconciled, true, method);
      }
      await assert.rejects(demo.preview('48', {
        method: 'manual', targets: [{ departmentId: 1, amount: '11999.99' }],
      }), { status: 400, code: 'INVALID_COST_ALLOCATION_DEMO' });
      await assert.rejects(demo.preview('48', {
        method: 'percentage', targets: [{ departmentId: 1, percentage: '99.99' }],
      }), { status: 400, code: 'INVALID_COST_ALLOCATION' });
      await assert.rejects(demo.preview('1', {}), { status: 404, code: 'COST_ALLOCATION_DEMO_NOT_FOUND' });
      assert.deepEqual(await allocationSnapshot(db), before);

      await assert.rejects(db('subscriptions').where({ id: 48 }).update({ department_id: 2 }),
        { code: 'ER_NO_REFERENCED_ROW_2' });
      await db('subscription_license_pools').where({ id: 7 }).update({ purchased_quantity: 31 });
      await assert.rejects(demo.preview('48', {}), { status: 409, code: 'COST_ALLOCATION_DEMO_UNAVAILABLE' });
      assert.ok((await demo.catalog()).unavailableIds.includes(48));
      await db('subscription_license_pools').where({ id: 7 }).update({ purchased_quantity: 30 });
      await db('subscriptions').where({ id: 48 }).update({ cost_center_id: null });
      await db('employees').insert([
        { id: 200, employee_code: 'FIX-NO-HISTORY', full_name: 'Fixture without history', department_id: 1 },
        { id: 201, employee_code: 'FIX-PENDING', full_name: 'Pending fixture', department_id: 2 },
      ]);
      await db('license_allocations').insert([
        { license_pool_id: 7, subscription_id: 48, employee_id: 200, seat_number: 19, is_exclusive: true,
          effective_date: today, status: 'allocated', allocated_by_user_id: 1 },
        { license_pool_id: 7, subscription_id: 48, employee_id: 201, seat_number: 20, is_exclusive: true,
          effective_date: tomorrow, status: 'pending', allocated_by_user_id: 1 },
      ]);
      const beforeWithGap = await allocationSnapshot(db);
      const withGap = await demo.preview('48', {});
      assert.deepEqual(withGap.seats, { purchased: 30, allocated: 19, available: 10, pending: 1, unattributed: 1 });
      assert.deepEqual(withGap.totals, [{
        ...total, unusedAmount: '4000.00', pendingAmount: '400.00', unattributedAmount: '400.00',
      }]);
      assert.ok(withGap.lines.every(row => row.costCenterId == null));
      assert.ok(withGap.lines.filter(row => ['pending', 'unattributed'].includes(row.bucket))
        .every(row => row.departmentId == null));
      assert.deepEqual(await allocationSnapshot(db), beforeWithGap);
    });

    await t.test('recorded multi-pool seats reconcile independently of price, current occupancy and inactive pools', async () =>
      db.transaction(async fixture => {
        const setClock = date => fixture.raw('SET timestamp = ?', [Date.parse(date + 'T13:00:00Z') / 1000]);
        try {
          await setClock('2026-12-01');
          await fixture('subscriptions').insert({
            id: 401, product_id: 1, status: 'active', pricing_model: 'per_seat',
            subscription_name: 'Two-pool recorded fixture', department_id: 1, cost_center_id: 1,
          });
          await fixture('subscription_terms').insert({ id: 401, subscription_id: 401, billing_cycle: 'monthly' });
          const finance = { subscription_term_id: 401, currency: 'INR', pricing_model: 'per_seat' };
          await fixture('subscription_financial_history').insert([
            { ...finance, id: 401, quantity: 3, unit_price: '100.00', total_amount: '300.00', monthly_equivalent: '300.00',
              effective_from: '2026-12-01', effective_to: '2026-12-31' },
            { ...finance, id: 402, quantity: 7, unit_price: '100.00', total_amount: '700.00', monthly_equivalent: '700.00',
              effective_from: '2027-01-01', effective_to: '2027-01-15' },
            { ...finance, id: 403, quantity: 7, unit_price: '200.00', total_amount: '1400.00', monthly_equivalent: '1400.00',
              effective_from: '2027-01-16' },
          ]);
          await fixture('license_types').insert([
            { id: 401, name: 'Fixture named team', code: 'FIX-MULTI-NAMED', is_exclusive: false },
            { id: 402, name: 'Fixture shared team', code: 'FIX-MULTI-SHARED', is_exclusive: false },
            { id: 403, name: 'Fixture inactive seats', code: 'FIX-MULTI-INACTIVE', is_exclusive: false },
          ]);
          await fixture('subscription_license_pools').insert([
            { id: 401, subscription_id: 401, license_type_id: 401, purchased_quantity: 3 },
            { id: 402, subscription_id: 401, license_type_id: 402, purchased_quantity: 4 },
            { id: 403, subscription_id: 401, license_type_id: 403, purchased_quantity: 5, status: 'inactive' },
          ]);
          await fixture('employees').insert(Array.from({ length: 7 }, (_, index) => ({
            id: 401 + index, employee_code: 'FIX-MULTI-' + index,
            full_name: 'Multi-pool employee ' + index, department_id: index < 2 || index === 4 ? 1 : 2,
          })));
          await fixture('employee_organization_history').insert(Array.from({ length: 7 }, (_, index) => {
            const departmentId = index < 2 || index === 4 ? 1 : 2;
            return {
              employee_id: 401 + index, department_id: departmentId, division_id: departmentId, buh_id: departmentId,
              department_name: departmentId === 1 ? 'Engineering' : 'IT',
              division_name: 'Division ' + departmentId, buh_label: 'BUH ' + departmentId,
              effective_from: '2026-12-01', source: 'baseline',
            };
          }));
          const allocation = (poolId, employeeId, seatNumber, date, status = 'allocated') => ({
            license_pool_id: poolId, subscription_id: 401, employee_id: employeeId, seat_number: seatNumber,
            is_exclusive: false, allocated_by_user_id: 1, effective_date: date, status,
          });
          async function saveAllocations(allocations) {
            for (const row of allocations) {
              const [id] = await fixture('license_allocations').insert(row);
              await fixture('license_allocation_history').insert({
                license_allocation_id: id, actor_user_id: 1, new_status: row.status,
                event_type: row.status === 'pending' ? 'reserved' : 'allocated',
              });
            }
          }
          await saveAllocations([
            allocation(401, 401, 1, '2026-12-01'), allocation(401, 402, 2, '2026-12-01'),
            allocation(402, 403, 1, '2026-12-01'), allocation(402, 404, 2, '2026-12-01'),
          ]);
          await assert.rejects(fixture('license_allocations').insert(allocation(403, 405, 1, '2026-12-01')),
            /Allocation requires an active license pool/);

          const recorded = createCostAllocationService({ database: () => fixture });
          await recorded.addRule('401', { method: 'dedicated', targets: [],
            effectiveFrom: '2026-12-01', effectiveTo: '2026-12-31' }, '1');
          await recorded.addRule('401', { method: 'seat_based', targets: [],
            effectiveFrom: '2027-01-01' }, '1');
          const preview = month => recorded.preview('401', { month, recognitionMethod: 'calendar_days' });
          function evidence(result) {
            const row = result.seatSnapshot;
            return [row.asOf, row.poolCount, row.purchased, row.allocated, row.pending, row.occupied, row.available];
          }
          const poolValues = row => [
            row.poolId, row.licenseType, row.purchased, row.assigned, row.pending, row.occupied, row.available,
          ];
          await setClock('2026-12-31');
          const before = await preview('2026-12');
          assert.deepEqual(evidence(before), ['2026-12-31', 2, 7, 4, 0, 4, 3]);
          assert.deepEqual(before.seatSnapshot.pools.map(poolValues), [
            [401, 'Fixture named team', 3, 2, 0, 2, 1], [402, 'Fixture shared team', 4, 2, 0, 2, 2],
          ]);
          assert.deepEqual(before.totals, [{ currency: 'INR', recognizedAmount: '300.00', allocatedAmount: '300.00',
            unusedAmount: '0.00', pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true }]);
          for (const level of ['departments', 'divisions', 'buhs', 'costCenters']) {
            assert.deepEqual(before.rollups[level].map(row => [row.id, row.amount]), [[1, '300.00']]);
          }

          await setClock('2027-01-01');
          await saveAllocations([
            allocation(401, 405, 3, '2027-02-01', 'pending'), allocation(402, 406, 3, '2027-02-01', 'pending'),
          ]);
          assert.deepEqual(evidence(await preview('2027-01')), ['2027-01-01', 2, 7, 4, 2, 6, 1]);
          await saveAllocations([allocation(402, 407, 4, '2027-02-01', 'pending')]);
          await setClock('2027-02-01');
          const full = await preview('2027-01');
          assert.deepEqual(evidence(full), ['2027-01-31', 2, 7, 4, 3, 7, 0]);
          assert.deepEqual(full.seatSnapshot.pools.map(poolValues), [
            [401, 'Fixture named team', 3, 2, 1, 3, 0], [402, 'Fixture shared team', 4, 2, 2, 4, 0],
          ]);
          assert.equal(full.seatSnapshot.utilizationPercentage, 57.14);
          assert.deepEqual(full.seatSnapshot.pools.map(pool => [
            pool.utilizationPercentage, pool.financial.pricedQuantity, pool.financial.monthlyCostPerSeat,
            pool.financial.monthlyEquivalent,
          ]), [[66.67, 3, '200.00', '600.00'], [50, 4, '200.00', '800.00']]);
          assert.deepEqual(full.financialPeriodIds, [402, 403]);
          assert.equal(full.totals[0].recognizedAmount, '1061.29');
          assert.equal(full.totals[0].reconciled, true);
          assert.equal(full.totals[0].unusedAmount, '0.00');
          assert.equal(full.totals[0].unattributedAmount, '0.00');
          assert.ok(Number(full.totals[0].pendingAmount) > 0);
          assert.deepEqual(full.rollups.divisions.map(row => row.amount), full.rollups.departments.map(row => row.amount));
          assert.deepEqual(full.rollups.buhs.map(row => row.amount), full.rollups.departments.map(row => row.amount));
          assert.deepEqual(full.rollups.costCenters.map(row => row.amount), [full.rollups.departments[0].amount]);
          assert.deepEqual(evidence(await preview('2026-12')), evidence(before));
          assert.equal((await recorded.ledger('401', { month: '2027-01' })).status, 'unposted');
        } finally {
          await fixture.raw('SET timestamp = DEFAULT');
        }
      }));

    await t.test('historical capacity requires dated pool evidence and ignores later pool creation', async () =>
      db.transaction(async fixture => {
        const setClock = date => fixture.raw('SET timestamp = ?', [Date.parse(date + 'T13:00:00Z') / 1000]);
        try {
          await setClock('2026-12-01');
          await fixture('subscriptions').insert({
            id: 410, product_id: 1, status: 'active', pricing_model: 'per_seat', department_id: 1,
          });
          await fixture('subscription_terms').insert({ id: 410, subscription_id: 410, billing_cycle: 'monthly' });
          const finance = { subscription_term_id: 410, currency: 'INR', pricing_model: 'per_seat', unit_price: '100.00' };
          await fixture('subscription_financial_history').insert([
            { ...finance, id: 410, quantity: 3, total_amount: '300.00', monthly_equivalent: '300.00',
              effective_from: '2026-12-01', effective_to: '2026-12-31' },
            { ...finance, id: 411, quantity: 5, total_amount: '500.00', monthly_equivalent: '500.00',
              effective_from: '2027-01-01' },
          ]);
          await fixture('subscription_license_pools').insert({
            id: 410, subscription_id: 410, license_type_id: 401, purchased_quantity: 3,
          });
          const recorded = createCostAllocationService({ database: () => fixture });
          await recorded.addRule('410', { method: 'dedicated', targets: [], effectiveFrom: '2026-12-01' }, '1');

          await setClock('2027-01-01');
          await fixture('subscription_license_pools').where({ id: 410 }).update({ purchased_quantity: 5 });
          await fixture('subscription_license_pools').insert({
            id: 411, subscription_id: 410, license_type_id: 402, purchased_quantity: 2,
          });
          const preview = month => recorded.preview('410', { month, recognitionMethod: 'calendar_days' });
          const current = await preview('2027-01');
          assert.equal(current.seatSnapshot.asOf, '2027-01-01');
          assert.equal(current.seatSnapshot.purchased, 7);
          assert.equal(current.seatSnapshot.available, 7);
          const unknown = await preview('2026-12');
          assert.deepEqual(unknown.seatSnapshot.pools.map(pool => pool.poolId), [410]);
          assert.equal(unknown.seatSnapshot.purchased, null);
          assert.equal(unknown.seatSnapshot.available, null);
          assert.ok(unknown.seatSnapshot.message);
          assert.equal(unknown.totals[0].recognizedAmount, '300.00');

          const { writeAuditEvent } = require('../src/modules/audit/audit.service.js');
          await writeAuditEvent(fixture, {
            actorUserId: 1, module: 'licenses', action: 'seat_capacity_revised', recordId: 410,
            previousValues: { poolId: 410, subscriptionId: 410, financialPeriodId: 410,
              purchasedQuantity: 3, effectiveFrom: '2026-12-01' },
            newValues: { poolId: 410, subscriptionId: 410, financialPeriodId: 411,
              purchasedQuantity: 5, effectiveFrom: '2027-01-01' },
          });
          const historical = await preview('2026-12');
          assert.deepEqual(historical.seatSnapshot.pools.map(pool => pool.poolId), [410]);
          assert.equal(historical.seatSnapshot.asOf, '2026-12-31');
          assert.equal(historical.seatSnapshot.purchased, 3);
          assert.equal(historical.seatSnapshot.available, 3);
          assert.equal(historical.totals[0].recognizedAmount, '300.00');
          assert.equal(historical.totals[0].reconciled, true);
        } finally {
          await fixture.raw('SET timestamp = DEFAULT');
        }
      }));

    await t.test('five purchased seats stay unattributed until assigned, then follow dated assignments, transfers and revocations', async () => {
      const { allocate, revoke } = require('../src/modules/licenses/license-allocation-mutations.js');
      const rollback = new Error('discard seat lifecycle fixture');
      await assert.rejects(db.transaction(async fixture => {
        const setClock = date => fixture.raw('SET timestamp = ?', [Date.parse(date + 'T13:00:00Z') / 1000]);
        const [fixedId, seatId, equalId] = [501, 502, 503];
        const [engineer, analyst] = [501, 502];
        try {
          await setClock('2026-12-01');
          const contracts = [[fixedId, 'fixed'], [seatId, 'per_seat'], [equalId, 'fixed']];
          await fixture('license_types').insert({ id: 501, name: 'Fixture lifecycle seat', code: 'FIX-LIFECYCLE', is_exclusive: false });
          for (const [id, pricing_model] of contracts) {
            await fixture('subscriptions').insert({ id, product_id: 1, status: 'active', pricing_model });
            await fixture('subscription_terms').insert({ id, subscription_id: id, billing_cycle: 'monthly' });
            await fixture('subscription_financial_history').insert({ id, subscription_term_id: id, currency: 'INR', pricing_model,
              quantity: 5, total_amount: '3100.00', monthly_equivalent: '3100.00', effective_from: '2026-12-01' });
            await fixture('subscription_license_pools').insert({ id, subscription_id: id, license_type_id: 501, purchased_quantity: 5 });
          }
          await fixture('employees').insert([engineer, analyst].map(id => ({
            id, employee_code: 'FIX-LIFE-' + id, full_name: 'Lifecycle employee ' + id, department_id: id === engineer ? 1 : 2 })));
          const membership = (employee_id, departmentId, effective_from) => ({
            employee_id, department_id: departmentId, division_id: departmentId, buh_id: departmentId,
            department_name: departmentId === 1 ? 'Engineering' : 'IT', division_name: 'Division ' + departmentId,
            buh_label: 'BUH ' + departmentId, effective_from, source: 'baseline' });
          await fixture('employee_organization_history').insert([
            membership(engineer, 1, '2026-12-01'), membership(analyst, 2, '2026-12-01')]);

          const service = createCostAllocationService({ database: () => fixture });
          const targets = [{ departmentId: 1 }, { departmentId: 2 }];
          await service.addRule(String(fixedId), { method: 'license_based', targets, effectiveFrom: '2026-12-01' }, '1');
          await service.addRule(String(seatId), { method: 'seat_based', targets: [], effectiveFrom: '2026-12-01' }, '1');
          await service.addRule(String(equalId), { method: 'equal', targets, effectiveFrom: '2026-12-01' }, '1');
          async function cost(id, month = '2026-12') {
            const result = await service.preview(String(id), { month, recognitionMethod: 'calendar_days' });
            const [total] = result.totals;
            assert.equal(total.reconciled, true);
            assert.equal(total.recognizedAmount, '3100.00');
            return { departments: result.rollups.departments.map(row => [row.id, row.amount]),
              unused: total.unusedAmount, unattributed: total.unattributedAmount,
              seats: [result.seatSnapshot.purchased, result.seatSnapshot.allocated], codes: result.issues.map(issue => issue.code) };
          }
          const assign = (poolId, employeeId, date) => allocate(fixture, { poolId, employeeId, actorUserId: 1,
            reason: 'fixture', notes: null, allocationDate: null, effectiveDate: date, expiryDate: null });

          await setClock('2026-12-05');
          const empty = await cost(fixedId);
          assert.deepEqual([empty.departments, empty.unused, empty.unattributed, empty.seats], [[], '0.00', '3100.00', [5, 0]]);
          assert.ok(empty.codes.includes('NO_RECORDED_SEAT_USAGE'));
          // Five observed days × five unused seats; the 26 future days are not assumed unused.
          const emptySeats = await cost(seatId);
          assert.deepEqual([emptySeats.departments, emptySeats.unused, emptySeats.unattributed], [[], '500.00', '2600.00']);
          const equal = await cost(equalId);
          assert.deepEqual([equal.departments, equal.unattributed, equal.seats], [[[1, '1550.00'], [2, '1550.00']], '0.00', [5, 0]]);

          // A successful assignment changes the next calculation; revoking it on the same day restores zero usage.
          const temporary = await assign(fixedId, engineer, '2026-12-05');
          const assigned = await cost(fixedId);
          assert.deepEqual(assigned.departments.map(([id]) => id), [1]);
          assert.deepEqual(assigned.seats, [5, 1]);
          await revoke(fixture, { id: temporary, actorUserId: 1, reason: 'fixture', revocationDate: '2026-12-05' });
          assert.deepEqual(await cost(fixedId), empty);

          const open = {};
          await setClock('2026-12-11');
          for (const id of [fixedId, seatId]) await assign(id, engineer, '2026-12-11');
          await setClock('2026-12-16');
          for (const id of [fixedId, seatId]) open[id] = await assign(id, analyst, '2026-12-16');
          // The engineer moves to IT; earlier seat-days must stay with Engineering.
          await setClock('2026-12-21');
          await fixture('employee_organization_history').where({ employee_id: engineer }).whereNull('effective_to')
            .update({ effective_to: '2026-12-21' });
          await fixture('employee_organization_history').insert({ ...membership(engineer, 2, '2026-12-21'), source: 'transfer', reason: 'fixture', actor_user_id: 1 });
          await setClock('2026-12-26');
          for (const id of [fixedId, seatId]) {
            await revoke(fixture, { id: open[id], actorUserId: 1, reason: 'fixture', revocationDate: '2026-12-26' });
          }

          // Seat-days: Engineering 10 (11–20 Dec); IT 11 after the transfer (21–31 Dec) + 10 (16–25 Dec).
          await setClock('2027-01-05');
          const fixedCost = await cost(fixedId);
          assert.deepEqual([fixedCost.departments, fixedCost.unused, fixedCost.unattributed],
            [[[1, '1000.00'], [2, '2100.00']], '0.00', '0.00']);
          const seatCost = await cost(seatId);
          assert.deepEqual([seatCost.departments, seatCost.unused, seatCost.unattributed],
            [[[1, '200.00'], [2, '420.00']], '2480.00', '0.00']);
          assert.deepEqual((await cost(equalId)).departments, equal.departments);

          // A later rule version leaves the completed month unchanged.
          await service.addRule(String(fixedId), { method: 'equal', targets, effectiveFrom: '2027-01-01', supersedeCurrent: true }, '1');
          assert.deepEqual((await cost(fixedId)).departments, fixedCost.departments);
          assert.deepEqual((await cost(fixedId, '2027-01')).departments, [[1, '1550.00'], [2, '1550.00']]);
          assert.equal((await service.ledger(String(fixedId), { month: '2026-12' })).status, 'unposted');
        } finally {
          await fixture.raw('SET timestamp = DEFAULT');
        }
        throw rollback;
      }), error => {
        if (error !== rollback) throw error;
        return true;
      });
      assert.equal(await db('subscriptions').whereIn('id', [501, 502, 503]).first('id'), undefined);
    });

    await t.test('partial months use calendar days and dated seats across assignments, transfers, revocations and price changes', async () => {
      const { allocate, revoke } = require('../src/modules/licenses/license-allocation-mutations.js');
      const rollback = new Error('discard partial month fixture');
      await assert.rejects(db.transaction(async fixture => {
        const setClock = date => fixture.raw('SET timestamp = ?', [Date.parse(date + 'T13:00:00Z') / 1000]);
        const [seatId, usageId, aprilId, februaryId, leapId] = [511, 512, 513, 514, 515];
        const [engineer, analyst] = [511, 512];
        const service = createCostAllocationService({ database: () => fixture });
        const period = (id, monthly, from, to = null) => fixture('subscription_financial_history').insert({
          subscription_term_id: id, currency: 'INR', pricing_model: id === usageId ? 'fixed' : 'per_seat', quantity: 5,
          total_amount: monthly, monthly_equivalent: monthly, effective_from: from, effective_to: to });
        async function open(id, monthly, from, to) {
          await setClock(from);
          const pricing_model = id === usageId ? 'fixed' : 'per_seat';
          await fixture('subscriptions').insert({ id, product_id: 1, status: 'active', pricing_model });
          await fixture('subscription_terms').insert({ id, subscription_id: id, billing_cycle: 'monthly' });
          await period(id, monthly, from, to);
          await fixture('subscription_license_pools').insert({ id, subscription_id: id, license_type_id: 511, purchased_quantity: 5 });
          await service.addRule(String(id), id === usageId
            ? { method: 'license_based', targets: [{ departmentId: 1 }, { departmentId: 2 }], effectiveFrom: from }
            : { method: 'seat_based', targets: [], effectiveFrom: from }, '1');
        }
        const assign = (poolId, employeeId, date) => allocate(fixture, { poolId, employeeId, actorUserId: 1,
          reason: 'fixture', notes: null, allocationDate: null, effectiveDate: date, expiryDate: null });
        async function cost(id, month) {
          const result = await service.preview(String(id), { month, recognitionMethod: 'calendar_days' });
          const [total] = result.totals;
          const cents = value => BigInt(value.replace('.', ''));
          assert.equal(total.reconciled, true);
          assert.equal(cents(total.allocatedAmount) + cents(total.unusedAmount) + cents(total.pendingAmount)
            + cents(total.unattributedAmount), cents(total.recognizedAmount));
          return { recognized: total.recognizedAmount, departments: result.rollups.departments.map(row => [row.id, row.amount]),
            unused: total.unusedAmount, unattributed: total.unattributedAmount };
        }
        try {
          await setClock('2026-12-12');
          await fixture('license_types').insert({ id: 511, name: 'Fixture partial seat', code: 'FIX-PARTIAL', is_exclusive: false });
          await fixture('employees').insert([engineer, analyst].map(id => ({
            id, employee_code: 'FIX-PART-' + id, full_name: 'Partial employee ' + id, department_id: id === engineer ? 1 : 2 })));
          const membership = (employee_id, departmentId, effective_from) => ({
            employee_id, department_id: departmentId, division_id: departmentId, buh_id: departmentId,
            department_name: departmentId === 1 ? 'Engineering' : 'IT', division_name: 'Division ' + departmentId,
            buh_label: 'BUH ' + departmentId, effective_from, source: 'baseline' });
          await fixture('employee_organization_history').insert([
            membership(engineer, 1, '2026-12-12'), membership(analyst, 2, '2026-12-12')]);

          await open(seatId, '3100.00', '2026-12-12', '2026-12-20');
          await period(seatId, '1000.00', '2026-12-21');
          await open(usageId, '3100.00', '2026-12-12');
          const held = {};
          await setClock('2026-12-15');
          for (const id of [seatId, usageId]) await assign(id, engineer, '2026-12-15');
          await setClock('2026-12-18');
          for (const id of [seatId, usageId]) held[id] = await assign(id, analyst, '2026-12-18');
          await setClock('2026-12-24');
          await fixture('employee_organization_history').where({ employee_id: engineer }).whereNull('effective_to')
            .update({ effective_to: '2026-12-24' });
          await fixture('employee_organization_history').insert({ ...membership(engineer, 2, '2026-12-24'),
            source: 'transfer', reason: 'fixture', actor_user_id: 1 });
          await setClock('2026-12-28');
          for (const id of [seatId, usageId]) {
            await revoke(fixture, { id: held[id], actorUserId: 1, reason: 'fixture', revocationDate: '2026-12-28' });
          }

          await setClock('2027-01-05');
          // 12-20 Dec: 900.00 over 45 seat-days (Eng 6, IT 3). 21-31 Dec: 354.84 over 55 (Eng 3, IT 8 + 7).
          assert.deepEqual(await cost(seatId, '2026-12'), { recognized: '1254.84',
            departments: [[1, '139.36'], [2, '156.77']], unused: '958.71', unattributed: '0.00' });
          // 12-31 Dec = 20 of 31 days. Dated usage is Eng 9 and IT 18 seat-days.
          assert.deepEqual(await cost(usageId, '2026-12'), { recognized: '2000.00',
            departments: [[1, '666.67'], [2, '1333.33']], unused: '0.00', unattributed: '0.00' });

          // 12-28 Feb 2027 = 17 of 28 days.
          await open(februaryId, '2800.00', '2027-02-12');
          await setClock('2027-03-02');
          assert.deepEqual(await cost(februaryId, '2027-02'), { recognized: '1700.00', departments: [], unused: '1700.00', unattributed: '0.00' });

          // 12-30 Apr = 19 of 30 days; the seat is charged only for its 16 days from 15 Apr.
          await open(aprilId, '3000.00', '2027-04-12');
          await setClock('2027-04-15');
          await assign(aprilId, engineer, '2027-04-15');
          await setClock('2027-05-03');
          assert.deepEqual(await cost(aprilId, '2027-04'), { recognized: '1900.00',
            departments: [[2, '320.00']], unused: '1580.00', unattributed: '0.00' });

          // 12-29 Feb 2028 = 18 of 29 days.
          await open(leapId, '2900.00', '2028-02-12');
          await setClock('2028-03-02');
          assert.deepEqual(await cost(leapId, '2028-02'), { recognized: '1800.00', departments: [], unused: '1800.00', unattributed: '0.00' });
        } finally {
          await fixture.raw('SET timestamp = DEFAULT');
        }
        throw rollback;
      }), error => {
        if (error !== rollback) throw error;
        return true;
      });
    });

    await t.test('license utilization reports shared assignments by effective organization and exports the same whole-pool rows', async () => {
      const { Workbook } = require('exceljs');
      const { readLicenseReport } = require('../src/modules/reports/license-reports.repository.js');
      const { createReportsService } = require('../src/modules/reports/reports.service.js');
      const { getReportDefinition } = require('../src/modules/reports/reports.definition.js');
      const { exportReport } = require('../src/modules/reports/reports.export.js');
      const definition = getReportDefinition('license-utilization');
      const reports = createReportsService({ database: () => db });
      const { today } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today")).first();
      await db.transaction(async trx => {
        await trx('employee_organization_history').where({ employee_id: 101 }).whereNull('effective_to')
          .update({ effective_to: today });
        await trx('employee_organization_history').insert({
          employee_id: 101, department_id: 3, department_name: 'Operations', division_id: 3,
          division_name: 'Division 3', buh_id: 3, buh_label: 'BUH 3',
          effective_from: today, source: 'transfer', reason: 'Isolated report scope check', actor_user_id: 1,
        });
        await trx('employees').where({ id: 101 }).update({ department_id: 3 });
      });
      const before = await allocationSnapshot(db);

      const filters = { buhId: '3', divisionId: '3', departmentId: '3', q: 'Operations' };
      const report = await reports.report(definition, { ...filters, pageSize: '1' });
      assert.equal(report.pagination.total, 1);
      const [pool] = report.rows;
      assert.deepEqual([pool.subscriptionId, pool.departmentId, pool.purchasedSeats, pool.assignedSeats,
        pool.pendingSeats, pool.occupiedSeats, pool.unusedSeats], [48, 1, 30, 19, 1, 20, 10]);
      assert.deepEqual(pool.allocationOrganizations.map(scope => [scope.departmentId, scope.assignedSeats]),
        [[1, 10], [2, 8], [3, 1]]);
      assert.match(pool.allocationOrganizationSummary, /BUH 3 \/ Division 3 \/ Operations \(1 seat\)/u);
      assert.equal(report.summary.purchasedSeats, 30);
      assert.equal((await reports.report(definition, { ...filters, buhId: '2' })).pagination.total, 0);
      assert.equal((await reports.report(definition, { ...filters, departmentId: '2' })).pagination.total, 0);
      const historicalAssignments = await readLicenseReport(db, 'employee-allocations', { departmentId: 1 });
      assert.equal(historicalAssignments.rows.find(row => row.employeeId === 101).departmentId, 1);

      const workbook = new Workbook();
      const excel = await exportReport(await reports.exportData(definition, { ...filters, format: 'xlsx' }));
      await workbook.xlsx.load(excel.buffer);
      const sheet = workbook.getWorksheet('Report');
      const labels = sheet.getRow(1).values;
      assert.equal(sheet.actualRowCount, 2);
      assert.equal(sheet.getRow(2).values[labels.indexOf('Assigned seats by organization')], pool.allocationOrganizationSummary);
      assert.equal(sheet.getRow(2).values[labels.indexOf('Purchased seats')], 30);
      assert.match(workbook.getWorksheet('Context').getRow(3).values.join(' '), /Organization scope/u);
      const pdf = await exportReport(await reports.exportData(definition, { ...filters, format: 'pdf' }));
      assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF');
      assert.deepEqual(await allocationSnapshot(db), before);
    });

    await t.test('official expenditure includes only approved postings and BUH reports separate saved scope from current ownership', async () => {
      const { readFinancialReport, readPostedUnusedByCurrency } = require('../src/modules/reports/official-expenditure.repository.js');
      const { createReportsService } = require('../src/modules/reports/reports.service.js');
      const { getReportDefinition } = require('../src/modules/reports/reports.definition.js');
      const { createBusinessDashboardService } = require('../src/modules/dashboard/business-dashboard.service.js');
      const { createOrganizationAccessPolicy } = require('../src/modules/organization-access/organization-access.policy.js');
      const { createOrganizationAccessRepository } = require('../src/modules/organization-access/organization-access.repository.js');
      await seedReportingFixture(db);
      const costAllocation = createCostAllocationService({ database: () => db });
      const overview = await costAllocation.overview({ month: '2025-02' });
      const item = id => overview.items.find(row => row.subscriptionId === id);
      assert.deepEqual([item(51).monthStatus, item(51).isOfficial], ['closed', true]);
      assert.deepEqual(item(51).posted, [{ currency: 'INR', amount: '240.00' }]);
      assert.deepEqual(item(51).unallocated, [{ currency: 'INR', amount: '40.00' }]);
      assert.deepEqual(item(52).unallocated, [{ currency: 'INR', amount: '0.00' }]);
      for (const id of [53, 54, 56]) {
        assert.equal(item(id).isOfficial, false);
        assert.deepEqual(item(id).posted, []);
        assert.deepEqual(item(id).unallocated, []);
      }
      assert.ok(item(54).legacy);
      assert.equal((await costAllocation.ledger('54', { month: '2025-02' })).items[0].amount, '888.00');
      assert.equal((await costAllocation.ledger('53', { month: '2025-02' })).isOfficial, false);

      const filters = { from: '2025-01-24', to: '2025-02-03' };
      const trend = await readFinancialReport(db, 'monthly-cost-trends', filters);
      assert.deepEqual(trend.rows, [
        { month: '2025-01', currency: 'INR', amount: '100.00' },
        { month: '2025-01', currency: 'USD', amount: '70.00' },
        { month: '2025-02', currency: 'INR', amount: '1140.00' },
        { month: '2025-02', currency: 'USD', amount: '50.00' },
      ]);
      assert.deepEqual(trend.summary, { status: 'ready', byCurrency: [
        { currency: 'INR', amount: '1240.00', allocatedAmount: '1200.00', unusedAmount: '40.00',
          pendingAmount: '0.00', unattributedAmount: '0.00' },
        { currency: 'USD', amount: '120.00', allocatedAmount: '120.00', unusedAmount: '0.00',
          pendingAmount: '0.00', unattributedAmount: '0.00' },
      ] });
      const departments = await readFinancialReport(db, 'department-expenditure', filters);
      assert.deepEqual(departments.rows[0], {
        organizationId: 1, departmentId: 1, departmentName: 'Engineering archived snapshot',
        buhId: 1, buhName: 'BUH 1', divisionId: 1, divisionName: 'Division 1', month: '2025-01',
        currency: 'INR', amount: '100.00', annualizedAmount: '1200.00', subscriptionCount: 1,
      });
      assert.deepEqual(await readPostedUnusedByCurrency(db, { subscriptionIds: [51, 51] }, '2025-02'),
        [{ currency: 'INR', amount: '40.00' }]);
      assert.deepEqual(await readPostedUnusedByCurrency(db, { subscriptionIds: [52] }, '2025-02'), []);
      assert.equal(departments.summary.byCurrency[0].unusedAmount, '0.00');
      const group = {
        'division-expenditure': { divisionId: 1, divisionName: 'Division 1', amount: '300.00' },
        'buh-expenditure': { buhId: 1, buhName: 'BUH 1', amount: '300.00' },
        'vendor-expenditure': { vendorId: 1, vendorName: 'Reporting Fixture Vendor', amount: '340.00' },
        'category-expenditure': { categoryId: 2, categoryName: 'Reporting Fixture Category', amount: '340.00' },
      };
      for (const [type, { amount, ...dimension }] of Object.entries(group)) {
        const report = await readFinancialReport(db, type, { ...filters, q: 'Report A', vendorId: 1, status: 'active' });
        const monthBased = type === 'division-expenditure' || type === 'buh-expenditure';
        assert.deepEqual(report.rows.map(row => row.amount), monthBased ? ['100.00', '200.00'] : [amount], type);
        for (const [key, value] of Object.entries(dimension)) assert.equal(report.rows[0][key], value, type);
        if (monthBased) {
          assert.equal(report.rows[0].departmentCount, 1);
          assert.equal(report.rows[0].subscriptionCount, 1);
          assert.equal(report.rows[1].annualizedAmount, '2400.00');
        }
        if (type === 'buh-expenditure') assert.equal(report.rows[1].divisionCount, 1);
      }
      assert.deepEqual((await readFinancialReport(db, 'buh-expenditure', { ...filters, q: '%unapproved' })).rows, []);
      const reports = createReportsService({ database: () => db });
      for (const type of ['department-expenditure', 'division-expenditure', 'buh-expenditure']) {
        const definition = getReportDefinition(type);
        for (const sort of ['amount', 'buhName']) {
          const query = { ...filters, sort, direction: 'desc' };
          const full = await reports.exportData(definition, { ...query, format: 'xlsx' });
          const page = await reports.report(definition, { ...query, page: '2', pageSize: '1' });
          assert.equal(page.pagination.total, full.rows.length);
          assert.deepEqual(page.rows, full.rows.slice(1, 2));
          assert.deepEqual(page.summary, full.summary);
          assert.doesNotMatch(JSON.stringify(page), /FIX-SCOPE/u);
          assert.doesNotMatch(JSON.stringify(full), /FIX-SCOPE/u);
          assert.match(page.rows[0].buhName, /^BUH [12]$/u);
        }
      }

      const service = createBusinessDashboardService(createOrganizationAccessPolicy(createOrganizationAccessRepository(() => db)));
      const session = id => ({ user: { id: String(id), role: 'business_user' }, passwordChangeRequired: false });
      const scoped = await service.getReport(session(1), { month: '2025-02', departmentId: '1' });
      assert.equal(scoped.reporting.basis, 'calendar');
      assert.deepEqual(scoped.expenditure.periods, { currentMonth: '2025-02', previousMonth: '2025-01', yearStart: '2025-01' });
      assert.deepEqual(scoped.expenditure.currentMonth, [{ currency: 'INR', amount: '200.00' }, { currency: 'USD', amount: '50.00' }]);
      assert.deepEqual(scoped.expenditure.yearToDate, [{ currency: 'INR', amount: '300.00' }, { currency: 'USD', amount: '120.00' }]);
      assert.deepEqual(scoped.expenditure.monthChange, [
        { currency: 'INR', amount: '100.00', percentage: '100.00' },
        { currency: 'USD', amount: '-20.00', percentage: '-28.57' },
      ]);
      assert.deepEqual(scoped.activeSubscriptions.items.map(row => row.id), [51, 54, 56]);
      assert.deepEqual(scoped.expenditure.postedActiveSubscriptions, { count: 1, month: '2025-02' });
      assert.deepEqual(scoped.expenditure.vendors, [
        { id: 1, name: 'Reporting Fixture Vendor', currency: 'INR', amount: '200.00' },
        { id: 1, name: 'Reporting Fixture Vendor', currency: 'USD', amount: '50.00' },
      ]);
      assert.deepEqual(scoped.expenditure.categoryComparison, [
        { id: 2, name: 'Reporting Fixture Category', currency: 'INR', currentAmount: '200.00', previousAmount: '100.00',
          varianceAmount: '100.00', variancePercentage: '100.00' },
        { id: 2, name: 'Reporting Fixture Category', currency: 'USD', currentAmount: '50.00', previousAmount: '70.00',
          varianceAmount: '-20.00', variancePercentage: '-28.57' },
      ]);
      await assert.rejects(service.getReport(session(1), { month: '2025-02', divisionId: '2' }), { status: 403, code: 'FORBIDDEN' });
      await assert.rejects(service.getReport(session(1), { month: '2025-02', buhId: '2' }), { status: 403 });
      const other = await service.getReport(session(2), { month: '2025-02' });
      assert.deepEqual(other.expenditure.currentMonth, [{ currency: 'INR', amount: '900.00' }]);
      assert.deepEqual(other.activeSubscriptions.items.map(row => row.id), [52]);

      const period = { month: '2025-02' };
      const scopeGrants = () => db('user_organization_scopes').where('user_id', 3);
      await db('user_organization_scopes').insert({ user_id: 3, department_id: 1 });
      assert.deepEqual(await service.getScope(session(3), {}), {
        grants: [{ level: 'department', id: 1, name: 'Fixture department renamed' }],
        divisions: [], departments: [{ id: 1, name: 'Fixture department renamed', divisionId: 1 }],
      });
      const departmentOnly = await service.getReport(session(3), period);
      assert.deepEqual(departmentOnly, scoped);
      await assert.rejects(service.getReport(session(3), { ...period, departmentId: '2' }), { status: 403 });
      await assert.rejects(service.getReport(session(3), { ...period, divisionId: '1' }), { status: 403 });

      await scopeGrants().delete();
      await db('user_organization_scopes').insert({ user_id: 3, division_id: 1 });
      const divisionOnly = await service.getReport(session(3), period);
      assert.deepEqual(divisionOnly, scoped);
      assert.deepEqual((await service.getScope(session(3), {})).divisions, [{ id: 1, name: 'Division 1' }]);
      await assert.rejects(service.getReport(session(3), { ...period, buhId: '1' }), { status: 403 });

      // The third fixture user is not configured as a current BUH head.
      await db('user_organization_scopes').insert([
        { user_id: 3, department_id: 1 }, { user_id: 3, buh_id: 1 }, { user_id: 3, buh_id: 2 },
      ]);
      const combined = await service.getReport(session(3), period);
      assert.deepEqual(combined.expenditure.currentMonth, [{ currency: 'INR', amount: '1100.00' }, { currency: 'USD', amount: '50.00' }]);
      assert.deepEqual(combined.activeSubscriptions.items.map(row => row.id), [51, 52, 54, 55, 56]);
      assert.equal(combined.expenditure.postedActiveSubscriptions.count, 2);
      assert.deepEqual(await service.getReport(session(3), { ...period, buhId: '2' }), other);
      await assert.rejects(service.getReport(session(3), { ...period, buhId: '2', departmentId: '1' }), { status: 403 });
      await scopeGrants().delete();
      await assert.rejects(service.getReport(session(3), period), { status: 403 });

      const { Workbook } = require('exceljs');
      const { exportReport } = require('../src/modules/reports/reports.export.js');
      const { grants: [exportScope] } = await service.getScope(session(1), {});
      const definition = getReportDefinition('department-expenditure');
      const exportQuery = { from: '2025-02-01', to: '2025-02-28', buhId: String(exportScope.id) };
      const rendered = async format => exportReport(await reports.exportData(definition, { ...exportQuery, format }));
      const [excel, pdf] = await Promise.all([rendered('xlsx'), rendered('pdf')]);
      assert.equal(excel.mime, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const workbook = new Workbook();
      await workbook.xlsx.load(excel.buffer);
      const sheetRows = workbook.getWorksheet('Report').getSheetValues().slice(1).map(row => row.slice(1));
      const requiredKeys = ['departmentName', 'currency', 'amount', 'annualizedAmount'];
      const indexes = requiredKeys.map(key => definition.columns.findIndex(column => column.key === key));
      assert.ok(indexes.every(index => index >= 0));
      assert.deepEqual(sheetRows.slice(1).map(row => indexes.map(index => row[index])), [
        ['Engineering recorded February', 'USD', 'USD 50.00', 'USD 600.00'],
        ['Engineering recorded February', 'INR', 'INR 200.00', 'INR 2400.00'],
      ]);
      assert.ok(workbook.getWorksheet('Context').getSheetValues().some(row => row[1] === 'BUH ID' && row[2] === 1));
      assert.equal(pdf.mime, 'application/pdf');
      const pdfStructure = pdf.buffer.toString('latin1');
      assert.match(pdfStructure, /^%PDF-[0-9.]+/u);
      assert.ok(pdfStructure.includes('/Type /Page\n'));
      assert.ok(pdfStructure.includes('startxref\n'));
      assert.ok(pdfStructure.trimEnd().endsWith('%%EOF'));

      const emptyFinancial = await readFinancialReport(db, 'monthly-cost-trends', { from: '2024-12-01', to: '2024-12-31' });
      assert.deepEqual(emptyFinancial.rows, []);
      assert.deepEqual(emptyFinancial.summary, { status: 'empty', byCurrency: [] });
      const empty = await service.getReport(session(1), { month: '2024-12' });
      assert.equal(empty.expenditure.status, 'empty');
      assert.deepEqual(empty.expenditure.currentMonth, []);
      assert.equal(empty.activeSubscriptions.status, 'ready');
      assert.ok(empty.activeSubscriptions.items.some(row => row.id === 55));
      await db('divisions').where({ id: 1 }).update({ buh_id: 2 });
      const transferred = await service.getReport(session(1), { month: '2025-02' });
      assert.deepEqual(transferred.expenditure.currentMonth, scoped.expenditure.currentMonth);
      assert.deepEqual(transferred.activeSubscriptions.items.map(row => row.id), [55]);
    });

    await t.test('subscription reporting keeps domains separate, counts assigned seats, and preserves recorded predecessor fields', async () => {
      const { readSubscriptionReport } = require('../src/modules/reports/subscription-reports.repository.js');
      await db('product_categories').insert({ id: 3, category_name: 'Domain Registration' });
      await db('products').insert({ id: 72, vendor_id: 1, category_id: 3, product_name: 'Reporting Fixture Domain' });
      await db('subscriptions').insert([
        { id: 59, subscription_name: 'Recorded contract', vendor_id: 1, product_id: 71, department_id: 1, status: 'active' },
        { id: 60, subscription_name: 'Private domain fixture', vendor_id: 1, product_id: 72, status: 'active' },
      ]);
      await db('subscription_terms').insert([
        { id: 59, subscription_id: 59, status: 'superseded', plan_name: 'Initial plan',
          billing_cycle: 'monthly', start_date: '2025-01-01', end_date: '2025-03-31', renewal_date: '2025-03-31' },
        { id: 60, subscription_id: 59, status: ' current ', plan_name: 'Confirmed plan',
          billing_cycle: 'yearly', start_date: '2025-04-01', end_date: '2026-03-31', renewal_date: '2026-03-31' },
      ]);
      await db('subscription_financial_history').insert([
        { id: 59, subscription_term_id: 59, currency: 'USD', unit_price: '90.00', quantity: 15,
          total_amount: '1350.00', effective_from: '2025-01-01', effective_to: '2025-03-31' },
        { id: 60, subscription_term_id: 60, currency: 'INR', unit_price: '115.25', quantity: 18,
          total_amount: '2074.50', effective_from: '2025-04-01', changed_by: 1, change_reason: 'Contract fixture revision' },
      ]);

      const allocation = createCostAllocationService({ database: () => db });
      const before = await allocationSnapshot(db);
      const previousMonth = await allocation.overview({ month: '2025-03' });
      const renewalMonth = await allocation.overview({ month: '2025-04' });
      assert.deepEqual(previousMonth.items.find(item => item.subscriptionId === 59)?.estimate,
        { currency: 'USD', amount: '1350.00' });
      assert.deepEqual(renewalMonth.items.find(item => item.subscriptionId === 59)?.estimate,
        { currency: 'INR', amount: '172.88' });
      assert.deepEqual(await allocationSnapshot(db), before);

      const master = await readSubscriptionReport(db, 'subscription-master', { status: 'active' });
      assert.ok(!master.rows.some(row => row.subscriptionId === 60));
      const m365 = master.rows.find(row => row.subscriptionId === 48);
      assert.deepEqual([m365.purchasedSeats, m365.allocatedSeats, m365.occupiedSeats, m365.pendingSeats, m365.availableSeats],
        [30, 19, 20, 1, 10]);
      const { rows: rangedMaster } = await readSubscriptionReport(db, 'subscription-master', {
        divisionId: 1, buhId: 2, from: '2025-04-01', to: '2025-04-01', q: 'Recorded contract',
      });
      assert.deepEqual(rangedMaster.map(row => [row.subscriptionId, row.planName, row.startDate, row.renewalDate, row.billingCycle]),
        [[59, 'Confirmed plan', '2025-04-01', '2026-03-31', 'yearly']]);

      const history = await readSubscriptionReport(db, 'subscription-change-history', {
        departmentId: 1, from: '2025-04-01', to: '2025-04-01', q: 'Recorded contract',
      });
      assert.equal(history.rows.length, 1);
      const [row] = history.rows;
      assert.equal(row.changeType, 'Price, Quantity, Plan, Contract change');
      assert.deepEqual([row.previousPrice, row.previousCurrency, row.revisedPrice, row.currency],
        ['90.00', 'USD', '115.25', 'INR']);
      assert.deepEqual([row.previousQuantity, row.revisedQuantity, row.previousPlan, row.revisedPlan],
        [15, 18, 'Initial plan', 'Confirmed plan']);
      assert.match(row.contractChanges, /Billing cycle \(monthly to yearly\)/u);
      assert.deepEqual([row.changedBy, row.reason], ['Fixture Head 1', 'Contract fixture revision']);
      const older = await readSubscriptionReport(db, 'subscription-change-history', {
        from: '2025-01-01', to: '2025-01-01', q: 'Recorded contract',
      });
      assert.equal(older.rows[0].changeType, 'First recorded financial period');
      assert.equal(older.rows[0].previousPrice, null);
      assert.equal(older.rows[0].changedBy, null);
    });

    await t.test('recorded catalog includes domains and genuine historical records while excluding archived demo purchases', async () => {
      await db('product_categories').insert({ id: 33, category_name: 'Domain Registration' });
      await db('products').insert({ id: 33, category_id: 33 });
      await db('subscriptions').insert([
        { id: 31, product_id: 1, status: 'archived', subscription_name: 'Historical paid subscription' },
        { id: 32, product_id: 1, status: 'archived', subscription_name: 'Archived demo subscription' },
        { id: 33, product_id: 33, status: 'active', subscription_name: 'Domain subscription' },
      ]);
      await db('subscription_terms').insert([
        { id: 31, subscription_id: 31, billing_cycle: 'monthly', end_date: '2025-06-30' },
        { id: 32, subscription_id: 32, billing_cycle: 'monthly' },
      ]);
      await db('subscription_financial_history').insert([
        { subscription_term_id: 31, currency: 'INR', pricing_model: 'fixed', total_amount: '125.00',
          monthly_equivalent: '125.00', effective_from: '2025-01-01' },
        { subscription_term_id: 32, currency: 'INR', total_amount: '0.00', effective_from: '2025-01-01',
          change_reason: 'DEMO / NOT REAL PROCUREMENT - historical fixture' },
      ]);
      const service = createCostAllocationService({ database: () => db });
      const { subscriptions } = await service.catalog();
      assert.equal(subscriptions.find(row => row.id === 31)?.historical, true);
      assert.ok(subscriptions.every(row => row.id !== 32));
      assert.equal(subscriptions.find(row => row.id === 33)?.seatlessPurchase, true);
      const month = { month: '2025-04', recognitionMethod: 'calendar_days' };
      const historical = await service.preview('31', month);
      assert.equal(historical.totals[0].recognizedAmount, '125.00');
      assert.equal(historical.issues[0].code, 'ALLOCATION_RULE_UNAVAILABLE');
      await assert.rejects(service.preview('32', month), { code: 'SUBSCRIPTION_NOT_FOUND' });
      const domain = await service.preview('33', month);
      assert.equal(domain.issues[0].code, 'SUBSCRIPTION_TERM_REQUIRED');
      assert.equal(domain.importedEstimate, undefined);
      const before = await allocationSnapshot(db);
      const overview = await service.overview({ month: '2025-04' });
      assert.deepEqual(overview.items.find(row => row.subscriptionId === 31).estimate, { currency: 'INR', amount: '125.00' });
      const afterContract = await service.overview({ month: '2025-07' });
      assert.equal(afterContract.items.find(row => row.subscriptionId === 31).estimateIssue, 'NO_APPLICABLE_FINANCIAL_PERIOD');
      assert.ok(overview.items.every(row => row.subscriptionId !== 32));
      assert.equal(overview.postingStatus, 'approval_required');
      assert.ok(['estimatedMonthly', 'posted', 'unallocated'].every(key => Array.isArray(overview.totals[key])));
      assert.ok(overview.items.every(row => ['unposted', 'posted', 'closed'].includes(row.monthStatus)));
      assert.deepEqual(await allocationSnapshot(db), before);
      await assert.rejects(service.overview({ month: '2025-4' }), { code: 'INVALID_COST_ALLOCATION' });
    });

    await t.test('import-backed draft estimates are separate from ledger rows and respect rule eligibility', async () => {
      const workbookSource = {
        sourceKey: 'estimated-contract', values: { Renewal: '2 Year', '2year': 21107.92, 'Yearly USD Amount': 125.00 },
      };
      const metadata = (recordType, source = workbookSource) =>
        packDraftNotes({}, null, { recordType, workbookSources: [source] });
      await db('subscriptions').insert([
        { id: 34, product_id: 33, status: 'draft', subscription_name: 'Imported domain',
          internal_notes: metadata('domain_tracking') },
        { id: 35, product_id: 1, status: 'draft', subscription_name: 'Imported service',
          internal_notes: metadata('service_review') },
        { id: 36, product_id: 1, status: 'draft', subscription_name: 'No verified cycle',
          internal_notes: metadata('service_review', { sourceKey: 'missing-cycle', values: { 'Monthly INR Amount': 50 } }) },
      ]);
      await db('subscription_terms').insert([34, 35].map(id => ({ id, subscription_id: id, billing_cycle: 'two_year' })));
      const service = createCostAllocationService({ database: () => db });
      const month = { month: '2025-04', recognitionMethod: 'calendar_days' };
      const before = await allocationSnapshot(db);
      const { subscriptions } = await service.catalog();
      assert.equal(subscriptions.find(row => row.id === 34)?.importedPurchase, true);
      assert.equal(subscriptions.find(row => row.id === 34)?.pricingModel, null);
      const preview = await service.preview('34', month);
      assert.deepEqual(preview.importedEstimate, {
        source: 'imported_workbook', billingCycle: 'two_year', currency: 'INR', amount: '21107.92',
        monthlyEquivalent: '879.50', sourceCount: 1,
        alternateAmounts: [{ billingCycle: 'yearly', currency: 'USD', amount: '125.00' }],
      });
      assert.deepEqual(preview.lines, []);
      assert.deepEqual(preview.totals, []);
      assert.deepEqual((await service.ledger('34', { month: month.month })).items, []);
      assert.equal((await service.preview('36', month)).importedEstimate, undefined);
      await assert.rejects(service.post('34', { month: month.month }, '1'), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
      assert.deepEqual(await allocationSnapshot(db), before);

      const rule = { method: 'equal', effectiveFrom: '2025-04-01', targets: [{ departmentId: 1 }] };
      await assert.rejects(service.addRule('35', rule, '1'), { code: 'ALLOCATION_PRICING_MODEL_UNCONFIRMED' });
      await assert.rejects(service.addRule('34', { ...rule, method: 'license_based' }, '1'),
        { code: 'INCOMPATIBLE_COST_ALLOCATION_METHOD' });
      await assert.rejects(service.addRule('34', { ...rule, method: 'dedicated', targets: [] }, '1'),
        { code: 'ALLOCATION_DEPARTMENT_REQUIRED' });
      const saved = await service.addRule('34', rule, '1');
      assert.equal(saved.method, 'equal');
      assert.deepEqual(saved.targets.map(target => target.departmentId), [1]);
      const after = await service.preview('34', month);
      assert.deepEqual(after.importedEstimate, preview.importedEstimate);
      assert.deepEqual(after.lines, []);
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
