'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const knex = require('knex');
const exportModule = require('../src/modules/reports/reports.export.js');
let timedRequest = null;
for (const name of ['exportReport', 'writeReport']) {
  const original = exportModule[name];
  if (typeof original !== 'function') continue;
  exportModule[name] = function timedExport(...args) {
    const trace = timedRequest;
    const start = performance.now();
    const completion = Promise.resolve(original.apply(this, args)).finally(() => {
      if (trace) trace.render = [start, performance.now()];
    });
    if (trace) trace.exportDone = completion;
    return completion;
  };
}
const { createApp } = require('../src/app.js');
const { closeDatabase, getDatabase, readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createAuthRepository } = require('../src/modules/auth/auth.repository.js');
const { createAuthService, hashPassword } = require('../src/modules/auth/auth.service.js');
const { createCostAllocationRepository } = require('../src/modules/cost-allocation/cost-allocation.repository.js');

const CONTRACTS = 1000;
const EMPLOYEES = 1000;
const ASSIGNMENTS_PER_POOL = 10;
const EXPECTED_ALLOCATIONS = CONTRACTS * ASSIGNMENTS_PER_POOL;
const POSTED_CONTRACTS = 30;
const origin = 'http://localhost:5173';
const range = size => Array.from({ length: size }, (_, index) => index + 1);
const elapsed = start => Number((performance.now() - start).toFixed(2));

async function migrate(db) {
  const directory = path.join(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(name => name.endsWith('.cjs')).sort(),
      getMigrationName: name => name,
      // This historical migration retires a real import staging table. A fresh fixture has no imported rows.
      getMigration: name => name === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, name)),
    },
  });
}

async function seed(db) {
  const { asOf } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first();
  const previousMonth = new Date(asOf.slice(0, 7) + '-01T00:00:00Z');
  previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
  const postedMonth = previousMonth.toISOString().slice(0, 7);
  const scopes = range(10);
  await db('buh_master').insert(scopes.map(id => ({ id, buh_code: 'Load BUH ' + id })));
  await db('divisions').insert(scopes.map(id => ({ id, buh_id: id, division_name: 'Load Division ' + id })));
  await db('departments').insert(scopes.map(id => ({ id, division_id: id, department_name: 'Load Department ' + id })));
  const scopeFor = id => (id - 1) % scopes.length + 1;
  const employeeName = id => 'Load Employee ' + String(id).padStart(4, '0');
  await db.batchInsert('employees', range(EMPLOYEES).map(id => ({
    id, full_name: employeeName(id), work_email: 'load-' + id + '@example.invalid',
    employee_code: 'LOAD-EMP-' + id, department_id: scopeFor(id),
  })), 200);
  await db.batchInsert('employee_organization_history', range(EMPLOYEES).map(id => {
    const scope = scopeFor(id);
    return {
      employee_id: id, buh_id: scope, division_id: scope, department_id: scope,
      buh_label: 'Load BUH ' + scope, division_name: 'Load Division ' + scope, department_name: 'Load Department ' + scope,
      effective_from: asOf, source: 'baseline',
    };
  }), 200);

  const password = randomBytes(24).toString('base64url');
  const accounts = [
    { id: 1, code: 'admin', grants: ['dashboard.admin.view', 'licenses.view', 'employees.view', 'settings.manage'] },
    { id: 2, code: 'it_manager', grants: ['dashboard.it_manager.view', 'licenses.view', 'subscriptions.view', 'reports.view'] },
    { id: 3, code: 'business_user', grants: ['dashboard.business_user.view', 'organization.finance.view'] },
  ];
  const codes = [...new Set(accounts.flatMap(account => account.grants))];
  await db('roles').insert(accounts.map(({ id, code }) => ({ id, code, name: code })));
  await db('permissions').insert(codes.map((code, index) => ({ id: index + 1, code })));
  await db('role_permissions').insert(accounts.flatMap(({ id, grants }) =>
    grants.map(code => ({ role_id: id, permission_id: codes.indexOf(code) + 1 }))));
  const passwordHash = await hashPassword(password);
  await db('users').insert(accounts.map(({ id }) => ({ id, employee_id: id, role_id: id, status: 'active', password_hash: passwordHash })));
  await db('user_organization_scopes').insert({ user_id: 3, buh_id: 1 });

  await db('vendors').insert(scopes.map(id => ({ id, vendor_name: 'Load Vendor ' + id })));
  await db('product_categories').insert(scopes.map(id => ({ id, category_name: 'Load Category ' + id })));
  await db('products').insert(scopes.map(id => ({
    id, vendor_id: id, category_id: id, product_name: 'Load Product ' + id, default_billing_type: 'monthly',
  })));
  await db('license_types').insert({ id: 1, code: 'LOAD-SEAT', name: 'Load Named Seat', is_exclusive: false, status: 'active' });
  const subscriptions = range(CONTRACTS);
  await db.batchInsert('subscriptions', subscriptions.map(id => ({
    id, vendor_id: scopeFor(id), product_id: scopeFor(id), department_id: id % 2 ? scopeFor(id) : null,
    subscription_name: 'Load Subscription ' + String(id).padStart(4, '0'),
    status: 'active', pricing_model: 'per_seat', cost_attribution_method: id % 2 ? 'dedicated' : 'seat_based',
  })), 200);
  await db.batchInsert('subscription_terms', subscriptions.map(id => ({
    id, subscription_id: id, billing_cycle: 'monthly', start_date: postedMonth + '-01', renewal_date: asOf,
  })), 200);
  const currencyFor = id => id % 2 ? 'INR' : 'USD';
  await db.batchInsert('subscription_financial_history', subscriptions.map(id => ({
    id, subscription_term_id: id, currency: currencyFor(id), total_amount: '120.00', monthly_equivalent: '120.00',
    effective_from: postedMonth + '-01', pricing_model: 'per_seat', quantity: 12, unit_price: '10.00',
  })), 200);
  await db.batchInsert('subscription_license_pools', subscriptions.map(id => ({
    id, subscription_id: id, license_type_id: 1, purchased_quantity: 12, status: 'active',
  })), 200);
  await db.batchInsert('license_allocations', subscriptions.flatMap(id => range(ASSIGNMENTS_PER_POOL).map(seat => ({
    license_pool_id: id, subscription_id: id, employee_id: ((id - 1 + seat - 1) % EMPLOYEES) + 1,
    seat_number: seat, status: 'allocated', is_exclusive: false, allocated_by_user_id: 1, effective_date: postedMonth + '-01',
  }))), 200);
  await db.raw(`
    INSERT INTO license_allocation_history (license_allocation_id, event_type, actor_user_id, occurred_at, new_status)
    SELECT id, 'allocated', 1, ?, 'allocated' FROM license_allocations
  `, [postedMonth + '-01 00:00:00']);
  const ledger = createCostAllocationRepository(() => db);
  for (const id of range(POSTED_CONTRACTS)) {
    const scope = scopeFor(id);
    await ledger.postMonth(id, postedMonth, 1, async () => ({
      approvalReference: 'Isolated load fixture approval',
      lines: [{ currency: currencyFor(id), amount: '120.00', bucket: 'allocated',
        method: id % 2 ? 'dedicated' : 'seat_based', financialPeriodId: id, buhId: scope, divisionId: scope, departmentId: scope,
        buhName: 'Load BUH ' + scope, divisionName: 'Load Division ' + scope, departmentName: 'Load Department ' + scope }],
    }));
  }
  return { password, postedMonth };
}

function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)];
}

function explainAccess(value, rows = []) {
  if (!value || typeof value !== 'object') return rows;
  if (value.table_name && value.access_type) rows.push({
    table: value.table_name,
    access: value.access_type,
    key: value.key ?? null,
    examinedPerScan: value.rows_examined_per_scan ?? null,
  });
  for (const child of Object.values(value)) explainAccess(child, rows);
  return rows;
}

function summary(values) {
  const fixed = number => Number(number.toFixed(2));
  return { min: fixed(Math.min(...values)), average: fixed(values.reduce((sum, ms) => sum + ms, 0) / values.length),
    median: fixed(percentile(values, 0.5)), p95: fixed(percentile(values, 0.95)), max: fixed(Math.max(...values)) };
}

function wallTime(spans, from, to) {
  const clipped = spans.map(span => [Math.max(from, span.start), Math.min(to, span.end ?? to)])
    .filter(([start, end]) => start < end).sort(([left], [right]) => left - right);
  let last = from;
  let duration = 0;
  for (const [start, end] of clipped) {
    duration += Math.max(0, end - Math.max(last, start));
    last = Math.max(last, end);
  }
  return duration;
}

async function measure(database, token, base, endpoint, samples, validate, analyze) {
  let measuredQueries = [];
  const stats = [];
  for (let iteration = 0; iteration <= samples; iteration++) {
    const statements = [];
    const byQuery = new Map();
    const capture = query => {
      if (/^\s*(select|with)\b/i.test(query.sql)) {
        const entry = { query, start: performance.now() };
        statements.push(entry);
        byQuery.set(query.__knexQueryUid, entry);
      }
    };
    const completed = (_result, query) => {
      const entry = byQuery.get(query.__knexQueryUid);
      if (entry) entry.end = performance.now();
    };
    let payload;
    let contentType;
    let headersAt;
    let end;
    const trace = {};
    const startRssKiB = Math.round(process.memoryUsage.rss() / 1024);
    let peakRssKiB = startRssKiB;
    const memoryTimer = setInterval(() => {
      peakRssKiB = Math.max(peakRssKiB, Math.round(process.memoryUsage.rss() / 1024));
    }, 25);
    database.on('query', capture);
    database.on('query-response', completed);
    timedRequest = trace;
    const start = performance.now();
    try {
      const response = await fetch(base + endpoint, {
        headers: { Origin: origin, Cookie: 'iam_session=' + token }, signal: AbortSignal.timeout(120000),
      });
      assert.equal(response.status, 200, endpoint);
      headersAt = performance.now();
      contentType = response.headers.get('Content-Type');
      payload = Buffer.from(await response.arrayBuffer());
      end = performance.now();
      await trace.exportDone;
    } finally {
      database.off('query', capture);
      database.off('query-response', completed);
      timedRequest = null;
      clearInterval(memoryTimer);
    }
    const duration = end - start;
    const sql = wallTime(statements, start, end);
    const render = trace.render ? Math.max(0, trace.render[1] - trace.render[0] -
      wallTime(statements, trace.render[0], trace.render[1])) : null;
    validate(payload, contentType);
    if (iteration === 0) continue;
    stats.push({ duration, sql, processing: duration - sql, render, headers: headersAt - start, bytes: payload.byteLength,
      queryCount: statements.length, peakRssKiB: Math.max(peakRssKiB, Math.round(process.memoryUsage.rss() / 1024)), startRssKiB });
    measuredQueries = statements;
  }
  const access = [];
  const distinct = new Map();
  for (const { query, start, end = start } of measuredQueries) {
    const previous = distinct.get(query.sql);
    const timing = end - start;
    if (!previous || previous.timing < timing) distinct.set(query.sql, { query, timing });
  }
  for (const { query, timing } of distinct.values()) {
    // Driver placeholders and the captured fixture bindings are reused exactly.
    const [explain] = await database.raw('EXPLAIN FORMAT=JSON ' + query.sql, query.bindings);
    const plan = JSON.parse(explain[0].EXPLAIN);
    const info = explainAccess(plan);
    access.push({ access: info, usesFilesort: JSON.stringify(plan).includes('"using_filesort":true'),
      cost: plan.query_block?.cost_info?.query_cost ?? null, driverMs: Number(timing.toFixed(2)) });
  }
  let actualPlan;
  if (analyze && distinct.size) {
    const { query } = [...distinct.values()].sort((left, right) => right.timing - left.timing)[0];
    const [rows] = await database.raw('EXPLAIN ANALYZE ' + query.sql, query.bindings);
    actualPlan = rows[0].EXPLAIN.split('\n').slice(0, 28).join('\n');
  }
  const numbers = key => stats.map(row => row[key]);
  const renderSamples = numbers('render').filter(Number.isFinite);
  if (endpoint.includes('/export?')) assert.equal(renderSamples.length, samples, 'Capture every export writer completion.');
  return { samples, responseMs: summary(numbers('duration')), sqlWallMs: summary(numbers('sql')),
    nonSqlMs: summary(numbers('processing')), headersMs: summary(numbers('headers')),
    ...(renderSamples.length ? { exportPhaseExcludingSqlMs: summary(renderSamples) } : {}),
    bytes: stats.at(-1).bytes, peakRssKiB: Math.max(...numbers('peakRssKiB')),
    rssIncreaseKiB: Math.max(...stats.map(row => row.peakRssKiB - row.startRssKiB)),
    selectCounts: [...new Set(numbers('queryCount'))], plans: access, ...(actualPlan && { actualPlan }) };
}

test('Phase 1 measured scale against isolated MySQL with 1000 subscriptions and 10000 allocations', {
  skip: process.env.PHASE1_PERFORMANCE_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use loopback MySQL for this fixture.');
  const { database: original, ...connection } = config.connection;
  assert.equal(original, 'it_asset_management');
  const schema = 'phase1_perf_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const fixture = knex({ ...config, connection: { ...connection, database: schema } });
  let server;
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const [[selected]] = await fixture.raw('SELECT DATABASE() AS db, VERSION() AS version');
    assert.equal(selected.db, schema);
    await migrate(fixture);
    const seedStarted = performance.now();
    const { password, postedMonth } = await seed(fixture);
    const seedMs = elapsed(seedStarted);

    // All default app repositories share this process-local isolated schema.
    process.env.DB_NAME = schema;
    const database = getDatabase();
    const [[runtime]] = await database.raw('SELECT DATABASE() AS db');
    assert.equal(runtime.db, schema);
    const auth = createAuthService(createAuthRepository(() => database), {});
    const session = await auth.login('load-1@example.invalid', password);
    const manager = await auth.login('load-2@example.invalid', password);
    const business = await auth.login('load-3@example.invalid', password);
    server = createApp({ enabled: true, origin, secureCookies: false, service: auth }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';

    const mode = process.env.PHASE1_PERF_VARIANT ?? 'after';
    const calendar = '?calendarYear=' + postedMonth.slice(0, 4);
    const jobs = [
      ['subscriptions', '/subscriptions', 7, body => assert.equal(JSON.parse(body).items.length, CONTRACTS)],
      ...(mode === 'after' ? [['subscriptionPage', '/subscriptions?page=1&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.items.length, 25);
        assert.equal(data.pagination.total, CONTRACTS);
      }]] : []),
      ['allocationsFirst', '/licenses/allocations?page=1&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.total, EXPECTED_ALLOCATIONS);
        assert.equal(data.items.length, 25);
      }],
      ['allocationsLast', '/licenses/allocations?page=400&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.page, 400);
        assert.equal(data.items.length, 25);
      }],
      ['dashboard', '/dashboards/admin/overview' + calendar, 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.operational.activeSubscriptions, CONTRACTS);
        assert.equal(data.operational.license.assigned, EXPECTED_ALLOCATIONS);
        assert.equal(data.charts.expenditure.status, 'ready');
      }],
      ['adminAccess', '/dashboards/admin?view=access', 7, body => {
        assert.ok(JSON.parse(body).capabilities.includes('dashboard.admin.view'));
      }],
      ['managerDashboard', '/dashboards/it-manager/overview' + calendar, 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.operational.activeSubscriptions, CONTRACTS);
        assert.equal(data.charts.expenditure.status, 'ready');
      }, manager.token],
      ['managerAccess', '/dashboards/it-manager?view=access', 7, body => {
        assert.ok(JSON.parse(body).capabilities.includes('dashboard.it_manager.view'));
      }, manager.token],
      ['businessDashboard', '/dashboards/business-user/report?month=' + postedMonth, 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.reporting.basis, 'calendar');
        assert.equal(data.activeSubscriptions.items.length, CONTRACTS / 10);
      }, business.token],
      ['selectorLegacy', '/subscriptions/catalog', 7, body => {
        assert.equal(JSON.parse(body).owners.length, EMPLOYEES);
      }],
      ...(mode === 'after' ? [['selectorOwners', '/subscriptions/catalog?kind=owners', 7, body => {
        const page = JSON.parse(body);
        assert.equal(page.items.length, 25);
        assert.deepEqual(page.pagination, { page: 1, hasNext: true });
      }], ['selectorFiltered', '/subscriptions/catalog?kind=owners&q=LOAD-EMP-1000', 7, body => {
        const page = JSON.parse(body);
        assert.deepEqual(page.items, [{ id: 1000, fullName: 'Load Employee 1000' }]);
        assert.deepEqual(page.pagination, { page: 1, hasNext: false });
      }]] : []),
      ['employeeSearch', '/employees?q=Load%20Employee%200&page=1&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.pagination.total, 999);
        assert.equal(data.items.length, 25);
      }],
      ['licensePools', '/licenses/pools?eligibility=operational', 7, body => {
        assert.equal(JSON.parse(body).pools.length, CONTRACTS);
      }],
      ...(mode === 'after' ? [
        ['licensePoolPage', '/licenses/pools?page=1&pageSize=25&scopeOperational=true', 7, body => {
          const data = JSON.parse(body);
          assert.equal(data.pools.length, 25);
          assert.equal(data.pagination.total, CONTRACTS);
          assert.equal(data.summary.totalAssigned, EXPECTED_ALLOCATIONS);
          assert.deepEqual(data.pools.map(row => [row.purchasedQuantity, row.assignedQuantity, row.pendingQuantity,
            row.reservedQuantity, row.availableQuantity]), Array(25).fill([12, 10, 0, 10, 2]));
        }],
        ['managerPoolPage', '/licenses/pools?page=4&pageSize=25&vendorId=1&productId=1&licenseTypeId=1&sort=occupied'
          + '&direction=desc&eligibility=eligible&subscriptionStatus=active&poolStatus=active', 7, body => {
          const data = JSON.parse(body);
          assert.equal(data.pools.length, 25);
          assert.equal(data.pagination.total, 100);
          assert.equal(data.summary.totalAssigned, EXPECTED_ALLOCATIONS);
          assert.ok(data.pools.every(pool => pool.vendorName === 'Load Vendor 1' && !pool.canRevise));
        }, manager.token],
        ['poolFilterSearch', '/licenses/pools/filter-options?kind=subscriptions&q=Load%20Subscription%200&page=2', 7, body => {
          const data = JSON.parse(body);
          assert.equal(data.items.length, 25);
          assert.deepEqual(data.pagination, { page: 2, hasNext: true });
          assert.equal(data.items[0].id, 26);
        }],
      ] : []),
      ['allocationReport', '/reports/employee-allocations?page=200&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.pagination.total, EXPECTED_ALLOCATIONS);
        assert.equal(data.rows.length, 25);
      }],
      ['utilization', '/reports/license-utilization?page=1&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.pagination.total, CONTRACTS);
        assert.equal(data.rows.length, 25);
      }],
      ['movements', '/reports/license-movements?page=200&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.equal(data.pagination.total, EXPECTED_ALLOCATIONS);
        assert.equal(data.rows.length, 25);
      }],
      ['financialReport', '/reports/department-expenditure?from=' + postedMonth + '-01&to=' + postedMonth + '-28&pageSize=25', 7, body => {
        const data = JSON.parse(body);
        assert.ok(data.pagination.total > 0);
        assert.ok(data.rows.length > 0);
      }],
      ['excel', '/reports/employee-allocations/export?format=xlsx', 3, (body, type) => {
        assert.match(type, /spreadsheetml/);
        assert.equal(body.subarray(0, 2).toString('ascii'), 'PK');
      }],
      ['pdf', '/reports/employee-allocations/export?format=pdf', 3, (body, type) => {
        assert.match(type, /application\/pdf/);
        assert.equal(body.subarray(0, 4).toString('ascii'), '%PDF');
      }],
    ];
    const analyzed = new Set(['subscriptions', 'subscriptionPage', 'licensePools', 'licensePoolPage', 'managerPoolPage',
      'poolFilterSearch', 'allocationReport', 'movements', 'utilization', 'financialReport']);
    const requested = process.env.PHASE1_PERF_CASES?.split(',');
    if (requested) assert.ok(requested.every(key => jobs.some(([metric]) => metric === key)), 'Use recognized benchmark case names.');
    for (const [metric, endpoint, samples, validate, token = session.token] of jobs) {
      if (requested && !requested.includes(metric)) continue;
      const measured = await measure(database, token, base, endpoint, samples, validate, analyzed.has(metric));
      t.diagnostic('PHASE1_PERF_' + metric + ' ' + JSON.stringify(measured));
    }
    t.diagnostic('PHASE1_PERF_ENV ' + JSON.stringify({
      node: process.version, mysql: selected.version, os: os.type() + ' ' + os.release(), arch: os.arch(),
      processor: os.cpus()[0].model, logicalProcessors: os.cpus().length,
      ramGiB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
      seedMs, postedMonth, postedRows: POSTED_CONTRACTS, subscriptions: CONTRACTS, employees: EMPLOYEES,
      licenseAllocations: EXPECTED_ALLOCATIONS, licenseMovements: EXPECTED_ALLOCATIONS, mode,
      ...(requested && { cases: requested }),
      maxRssKiB: process.resourceUsage().maxRSS,
    }));
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await closeDatabase();
    process.env.DB_NAME = original;
    await fixture.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
