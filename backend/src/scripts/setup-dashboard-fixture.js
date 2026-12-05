'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const knex = require('knex');
const { readDatabaseConfig } = require('../config/database.js');
const {
  assertDashboardFinanceFixtureDatabase, fixtureApprovalReference, fixtureClock, fixtureDatabaseName, fixtureFrontendOrigin,
  fixtureFinancialReason, fixtureMonth, fixturePresets,
} = require('../config/dashboard-finance-fixture.js');
const { loadEnvironment } = require('../config/env.js');
const { createCostAllocationService, createDashboardFixtureApprovedPolicy } = require('../modules/cost-allocation/cost-allocation.service.js');
const { decimalText, readMoney, sumMoney } = require('../modules/finance/cost-calculation.service.js');
const { readPoolFinancial, revisePoolCapacity, revisionState } = require('../modules/licenses/license-capacity-revision.js');

const mainDatabase = 'it_asset_management';
const localHosts = ['127.0.0.1', 'localhost', '::1'];
const dateStrings = ['DATE', 'TIMESTAMP', 'DATETIME'];
const mysqlBin = 'C:/Program Files/MySQL/MySQL Server 8.0/bin';

function mysqlCommand(binary, args, config, input) {
  const connection = ['--no-defaults', '--protocol=TCP', '--host=' + config.host,
    '--port=' + config.port, '--user=' + config.user];
  const result = spawnSync(path.join(mysqlBin, binary + '.exe'), [...connection, ...args], {
    input, windowsHide: true, env: { ...process.env, MYSQL_PWD: config.password }, maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const codes = result.stderr?.toString().match(/\bERROR\s+\d+|\bGot error:\s*\d+/gi) ?? [];
    throw new Error(binary + ' failed ' + codes.join(', '));
  }
  return result.stdout;
}

function dump(config, options) {
  assert.equal(config.database, mainDatabase);
  const sql = mysqlCommand('mysqldump', [
    '--single-transaction', '--skip-lock-tables', '--no-tablespaces', '--set-gtid-purged=OFF',
    '--column-statistics=0', ...options, mainDatabase,
  ], config);
  const text = sql.toString();
  const sourceQualifier = new RegExp('(?:' + String.fromCharCode(96) + mainDatabase + String.fromCharCode(96)
    + '|\\b' + mainDatabase + ')\\s*\\.', 'iu');
  assert.ok(!/^\s*(?:CREATE DATABASE|USE\s)/mi.test(text) && !sourceQualifier.test(text),
    'The source export must never select or qualify the original database.');
  return sql;
}

function restore(config, sql) {
  assert.equal(config.database, fixtureDatabaseName);
  mysqlCommand('mysql', ['--database=' + fixtureDatabaseName, '--binary-mode', '--local-infile=0'], config, sql);
}

async function readInventory(db) {
  const [[row]] = await db.raw(
    'SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE = ?) AS tablesCount,' +
    ' (SELECT COUNT(*) FROM knex_migrations) AS migrations,' +
    ' (SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()) AS foreignKeys,' +
    ' (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()) AS triggers,' +
    ' (SELECT COUNT(*) FROM subscriptions) AS subscriptions,' +
    ' (SELECT COUNT(*) FROM subscription_license_pools) AS pools,' +
    ' (SELECT COUNT(*) FROM employees) AS employees,' +
    ' (SELECT COUNT(*) FROM license_allocations) AS assignments,' +
    ' (SELECT COUNT(*) FROM subscription_terms) AS terms,' +
    ' (SELECT COUNT(*) FROM subscription_financial_history) AS periods,' +
    ' (SELECT COUNT(*) FROM subscription_invoices) AS invoices,' +
    ' (SELECT COUNT(*) FROM subscription_cost_allocation_months) AS postings,' +
    ' (SELECT COUNT(*) FROM subscription_cost_allocations) AS ledgerLines', ['BASE TABLE'],
  );
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
}

async function readSource(source) {
  return source.transaction(async db => {
    const [[schema]] = await db.raw(
      'SELECT SCHEMA_NAME AS name, DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation ' +
      'FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=DATABASE()',
    );
    assert.equal(schema.name, mainDatabase);
    const inventory = await readInventory(db);
    const users = await db('users').select('id', 'employee_id', 'role_id', 'password_hash', 'status',
      'password_change_required', 'temporary_password_expires_at', 'created_at', 'updated_at').orderBy('id');
    const actor = await db('users as u').join('roles as r', 'r.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
      .where({ 'u.status': 'active', 'u.password_change_required': false, 'e.is_active': true, 'r.code': 'admin' })
      .whereNull('u.temporary_password_expires_at').orderBy('u.id').first('u.id');
    assert.ok(actor, 'The original schema must have an active IT Admin to attribute the fixture postings.');
    return { schema, inventory, users, actorId: actor.id };
  }, { readOnly: true });
}

async function reviseFixturePrices(db, actorId) {
  await assertDashboardFinanceFixtureDatabase(db);
  const effectiveFrom = fixtureMonth + '-01';
  const revisionTime = Date.parse(effectiveFrom + 'T00:00:00Z') / 1000;
  await db.transaction(async trx => {
    await trx.raw('SET timestamp = ?', [revisionTime]);
    try {
      for (const preset of fixturePresets) {
        const pool = await trx('subscription_license_pools as p').join('subscriptions as s', 's.id', 'p.subscription_id')
          .where({ 's.id': preset.id, 's.vendor_id': preset.vendorId, 's.product_id': preset.productId, 'p.status': 'active' })
          .first('p.id', 'p.purchased_quantity as purchasedQuantity', 's.status as subscriptionStatus');
        assert.ok(pool && Number(pool.purchasedQuantity) === preset.purchasedQuantity, 'The original demo pool does not match its preset.');
        const financial = (await readPoolFinancial(trx, [preset.id], effectiveFrom)).get(preset.id);
        const state = revisionState(pool, financial, 1, effectiveFrom);
        assert.ok(state.period, 'The original demo pool requires a single revisable purchase period.');
        const months = { monthly: 1n, yearly: 12n }[state.period.billingCycle];
        assert.ok(months, 'An original demo term must use a known monthly or yearly cycle.');
        const amount = readMoney(preset.defaultMonthlyCost) * months;
        assert.equal(amount % BigInt(preset.purchasedQuantity), 0n, 'The preset must divide exactly into a recorded per-seat price.');
        const result = await revisePoolCapacity(trx, pool.id, {
          revision: state.revision, purchasedQuantity: preset.purchasedQuantity, effectiveFrom,
          reason: fixtureFinancialReason, unitPrice: decimalText(amount / BigInt(preset.purchasedQuantity)),
        }, actorId, { dashboardFinanceFixture: true });
        assert.ok(result.financialPeriodId, 'The financial revision must save a successor period.');
      }
    } finally {
      await trx.raw('SET timestamp = ?', [fixtureClock]);
    }
  });
}

async function postFixtureCosts(db, actorId) {
  await assertDashboardFinanceFixtureDatabase(db);
  const database = () => db;
  const service = createCostAllocationService({ database, approvedPolicy: createDashboardFixtureApprovedPolicy(database) });
  for (const { id } of fixturePresets) {
    await service.addRule(id, { method: 'seat_based', effectiveFrom: fixtureMonth + '-01', targets: [] }, actorId);
    const preview = await service.preview(id, { month: fixtureMonth, recognitionMethod: 'calendar_days' });
    assert.ok(preview.issues.length === 0 && preview.totals.length > 0 && preview.totals.every(row => row.reconciled),
      'A fixture cost preview did not reconcile for subscription ' + id + ': ' + preview.issues.map(issue => issue.code).join(', '));
    const ledger = await service.post(id, { month: fixtureMonth }, actorId);
    assert.equal(ledger.approvalReference, fixtureApprovalReference);
    assert.ok(ledger.items.length, 'The fixture posting must save reconciled ledger lines.');
  }
}

async function verifyFixture(db, source) {
  await assertDashboardFinanceFixtureDatabase(db);
  return db.transaction(async trx => {
    const result = await readInventory(trx);
    for (const key of ['tablesCount', 'migrations', 'foreignKeys', 'triggers', 'subscriptions', 'pools', 'employees', 'assignments', 'terms', 'invoices']) {
      assert.equal(result[key], source[key], 'Fixture inventory mismatch for ' + key);
    }
    const ids = fixturePresets.map(preset => preset.id);
    const periods = await trx('subscription_financial_history as f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
      .whereIn('t.subscription_id', ids).where('f.change_reason', fixtureFinancialReason)
      .select('t.subscription_id as id', 'f.monthly_equivalent as monthlyCost');
    const postings = await trx('subscription_cost_allocation_months').whereIn('subscription_id', ids)
      .where({ period_month: fixtureMonth + '-01', approval_reference: fixtureApprovalReference }).whereNotNull('posted_at')
      .select('id');
    const rules = await trx('subscription_cost_allocation_rules').whereIn('subscription_id', ids)
      .where({ effective_from: fixtureMonth + '-01', allocation_method: 'seat_based' }).select('id');
    const ledger = await trx('subscription_cost_allocations').whereIn('posting_id', postings.map(row => row.id))
      .select('bucket', 'amount');
    assert.equal(periods.length, fixturePresets.length, 'Each preset must have just one fixture financial period.');
    assert.equal(result.periods, source.periods + periods.length, 'The fixture must retain every copied financial period.');
    assert.equal(rules.length, fixturePresets.length, 'Each preset must have just one fixture allocation rule.');
    assert.equal(postings.length, fixturePresets.length, 'Each preset must have just one approved fixture posting.');
    for (const preset of fixturePresets) {
      assert.equal(periods.find(period => Number(period.id) === preset.id)?.monthlyCost, preset.defaultMonthlyCost);
    }
    const buckets = Object.fromEntries(['allocated', 'unused', 'pending', 'unattributed'].map(bucket =>
      [bucket, sumMoney(ledger.filter(row => row.bucket === bucket).map(row => row.amount))]));
    const recognized = sumMoney(periods.map(period => period.monthlyCost));
    assert.equal(sumMoney(Object.values(buckets)), recognized, 'The persisted fixture ledger must reconcile to the saved monthly amounts.');
    return { ...result, fixtureMonth, fixturePeriods: periods.length, fixtureRules: rules.length,
      fixturePostings: postings.length, fixtureLedgerLines: ledger.length, recognized, ...buckets };
  }, { readOnly: true });
}

async function main() {
  const environment = loadEnvironment();
  const sourceConfig = readDatabaseConfig(environment).connection;
  assert.equal(environment.NODE_ENV, 'development', 'Run fixture setup only in local development.');
  assert.equal(sourceConfig.database, mainDatabase, 'Use the original schema only as the source of this clone.');
  assert.ok(localHosts.includes(sourceConfig.host), 'Use a loopback MySQL connection.');
  const fixtureEnvironment = { ...environment, NODE_ENV: 'development', DB_NAME: fixtureDatabaseName,
    FRONTEND_ORIGIN: fixtureFrontendOrigin, DASHBOARD_FINANCE_FIXTURE: '1' };
  const destConfig = readDatabaseConfig(fixtureEnvironment, { useFixtureSetupClock: true });
  const source = knex({ client: 'mysql2', connection: { ...sourceConfig, dateStrings } });
  const server = knex({ client: 'mysql2', connection: { ...sourceConfig, database: undefined } });
  const destination = knex(destConfig);
  let created = false;
  try {
    const input = await readSource(source);
    const existing = await server('information_schema.SCHEMATA').where('SCHEMA_NAME', fixtureDatabaseName).first('SCHEMA_NAME');
    Object.assign(environment, { DB_NAME: fixtureDatabaseName, FRONTEND_ORIGIN: fixtureFrontendOrigin, DASHBOARD_FINANCE_FIXTURE: '1' });
    if (existing) {
      return { status: 'already_prepared', schema: fixtureDatabaseName, ...await verifyFixture(destination, input.inventory) };
    }
    const schemaSql = dump(sourceConfig, ['--no-data', '--skip-triggers', '--skip-add-drop-table']);
    const dataSql = dump(sourceConfig, ['--no-create-info', '--skip-triggers', '--skip-add-locks', '--hex-blob',
      '--ignore-table=' + mainDatabase + '.users', '--ignore-table=' + mainDatabase + '.sessions']);
    const triggersSql = dump(sourceConfig, ['--no-create-info', '--no-data', '--triggers']);
    await server.raw('CREATE DATABASE ?? CHARACTER SET ?? COLLATE ??', [fixtureDatabaseName, input.schema.charset, input.schema.collation]);
    created = true;
    restore(destConfig.connection, schemaSql);
    restore(destConfig.connection, dataSql);
    await assertDashboardFinanceFixtureDatabase(destination);
    await destination('users').insert(input.users);
    restore(destConfig.connection, triggersSql);
    await reviseFixturePrices(destination, input.actorId);
    await postFixtureCosts(destination, input.actorId);
    const result = await verifyFixture(destination, input.inventory);
    const sourceAfter = await source.transaction(readInventory, { readOnly: true });
    assert.deepEqual(sourceAfter, input.inventory, 'The original schema inventory changed during verification.');
    return { status: 'prepared', schema: fixtureDatabaseName, ...result };
  } catch (error) {
    if (created) {
      await destination.destroy();
      await server.raw('DROP DATABASE ??', [fixtureDatabaseName]);
    }
    throw error;
  } finally {
    await Promise.all([source.destroy(), server.destroy(), destination.destroy()]);
  }
}

if (require.main === module) {
  main().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    console.error(error.code || error.name, error.name === 'AssertionError' ? error.message.split('\n')[0] : '');
    process.exitCode = 1;
  });
}

module.exports = { mainDatabase, localHosts, dateStrings, dump, restore, readInventory };
