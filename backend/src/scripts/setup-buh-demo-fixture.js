'use strict';

// Builds the BUH dashboard DEMO / PROJECTED dataset in the dedicated fixture database only.
//
// The main database is only read: it is exported (a backup copy is kept), cloned into
// it_asset_management_dashboard_fixture, and the demonstration ledger is written to that clone. Every demo row is
// marked three ways (DEMO-BUH- reference, BUH DEMO PROJECTED financial reason, DASHBOARD-FIXTURE-NOT-ACTUAL-BUH-DEMO
// approval reference) so every official reader excludes it, and only the fixture runtime shows it, labelled.
//
// Usage: node src/scripts/setup-buh-demo-fixture.js [--rebuild] [--verify]

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const knex = require('knex');
const { readDatabaseConfig } = require('../config/database.js');
const {
  assertDashboardFinanceFixtureDatabase, fixtureDatabaseName, fixtureFrontendOrigin,
  buhDemoApprovalReference, buhDemoReferencePrefix, buhDemoReason,
} = require('../config/dashboard-finance-fixture.js');
const { loadEnvironment } = require('../config/env.js');
const { decimalText, readMoney, sumMoney } = require('../modules/finance/cost-calculation.service.js');
const { mainDatabase, localHosts, dateStrings, dump, restore, readInventory } = require('./setup-dashboard-fixture.js');

const demoBuhs = [1, 2, 3, 4, 5, 6, 7];
const officeWideShares = ['20', '10', '25', '15', '12', '10', '8'];

// Each scenario names its source Draft (whose recorded source price is reused) or is marked fictional.
// Domain Registration Drafts are excluded from the BUH dashboard by design and are not used.
const scenarios = [
  { key: 'WIX-B1', source: 34, product: 'Wix Website', method: 'dedicated', start: '01',
    priceChange: { from: '08', monthly: '1652.00', note: 'FICTIONAL PROJECTED PRICE INCREASE' } },
  { key: 'WIX-B6', source: 35, product: 'Wix Website', method: 'dedicated', start: '01' },
  { key: 'WIX-B3', source: 37, product: 'Wix Website', method: 'dedicated', start: '03' },
  { key: 'GWS-B4', source: 42, product: 'Google Workspace', method: 'equal', buh: 4, start: '01' },
  { key: 'SLK-B5', source: 40, product: 'Slack', method: 'equal', buh: 5, start: '04' },
  { key: 'LAP-B2', source: 49, product: 'Rental Laptop', method: 'manual', buh: 2, shares: [2n, 1n], start: '02' },
  { key: 'SIM-B2', source: 43, product: 'Airtel SIM Card', method: 'dedicated', buh: 2, departmentIndex: 1, start: '07' },
  { key: 'PRN-B7', source: 46, product: 'Rental Printer', method: 'dedicated', buh: 7, start: '01' },
  { key: 'O365-ORG', source: 45, product: 'O365', method: 'percentage', start: '01' },
  { key: 'FW-ORG', source: 44, product: 'Firewall', method: 'equal', officeWide: true, start: '06' },
  { key: 'CLD-B3', source: 39, product: 'Claude Code', method: 'seat_based', buh: 3, seats: [5, 4, 3], unitPrice: '1500.00',
    fictional: true, start: '09' },
];

function localBackupDirectory() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'ITAssetManagement', 'Backups');
}

function monthRange(lastMonth) {
  const year = lastMonth.slice(0, 4);
  const months = [];
  for (let month = 1; month <= Number(lastMonth.slice(5, 7)); month += 1) months.push(year + '-' + String(month).padStart(2, '0'));
  return months;
}

function lastDay(month) {
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  return date.toISOString().slice(0, 10);
}

function readSourceCost(notes) {
  if (!notes) return null;
  const start = notes.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(notes.slice(start)).sourceCost ?? null;
  } catch {
    return null;
  }
}

// Split an amount in paise across weights, with the rounding remainder given one paisa at a time from the first line.
function splitByWeights(amount, weights) {
  const total = weights.reduce((sum, weight) => sum + weight, 0n);
  const parts = weights.map(weight => (amount * weight) / total);
  let remainder = amount - parts.reduce((sum, part) => sum + part, 0n);
  for (let index = 0; remainder > 0n; index = (index + 1) % parts.length, remainder -= 1n) parts[index] += 1n;
  return parts;
}

async function readHierarchy(db) {
  const rows = await db('departments as d').join('divisions as v', 'v.id', 'd.division_id')
    .join('buh_master as b', 'b.id', 'v.buh_id').whereIn('b.id', demoBuhs).where('b.status', 'Active')
    .select('d.id as departmentId', 'd.department_name as departmentName', 'v.id as divisionId',
      'v.division_name as divisionName', 'b.id as buhId', 'b.buh_name as buhName')
    .orderBy('b.id').orderBy('d.id');
  const byBuh = new Map(demoBuhs.map(id => [id, rows.filter(row => Number(row.buhId) === id)]));
  for (const [id, departments] of byBuh) assert.ok(departments.length, 'Active BUH ' + id + ' has no departments.');
  return { byBuh, byDepartment: new Map(rows.map(row => [Number(row.departmentId), row])) };
}

async function planDataset(db, lastMonth) {
  const hierarchy = await readHierarchy(db);
  const sources = await db('subscriptions as s').join('products as p', 'p.id', 's.product_id')
    .whereIn('s.id', scenarios.map(scenario => scenario.source))
    .select('s.id', 's.status', 's.vendor_id as vendorId', 's.product_id as productId', 'p.product_name as productName',
      's.department_id as departmentId', 's.internal_notes as notes');
  const byId = new Map(sources.map(row => [Number(row.id), row]));
  const months = monthRange(lastMonth);
  const year = lastMonth.slice(0, 4);
  return scenarios.map(scenario => {
    const source = byId.get(scenario.source);
    assert.ok(source && source.status === 'draft' && source.productName === scenario.product,
      'Source Draft #' + scenario.source + ' no longer matches ' + scenario.product + '.');
    const cost = readSourceCost(source.notes);
    let monthly;
    let priceBasis;
    if (scenario.fictional) {
      monthly = decimalText(readMoney(scenario.unitPrice) * BigInt(scenario.seats.reduce((sum, seats) => sum + seats, 0)));
      priceBasis = 'FICTIONAL AMOUNT (isolated scenario)';
    } else {
      assert.ok(cost?.currency === 'INR' && /^\d+\.\d{2}$/u.test(cost.monthlyAmount ?? ''),
        'Source Draft #' + scenario.source + ' has no reliable INR source price.');
      monthly = cost.monthlyAmount;
      priceBasis = 'SOURCE PRICE OF DRAFT #' + scenario.source;
    }
    let targets;
    if (scenario.method === 'dedicated') {
      const department = scenario.buh
        ? hierarchy.byBuh.get(scenario.buh)[scenario.departmentIndex ?? 0]
        : hierarchy.byDepartment.get(Number(source.departmentId));
      assert.ok(department, 'The dedicated department of ' + scenario.key + ' is outside the active BUH hierarchy.');
      targets = [{ department, weight: 1n }];
    } else if (scenario.method === 'percentage') {
      targets = demoBuhs.map((id, index) => ({ department: hierarchy.byBuh.get(id)[0], weight: BigInt(officeWideShares[index]),
        percentage: officeWideShares[index] }));
    } else if (scenario.officeWide) {
      targets = demoBuhs.map(id => ({ department: hierarchy.byBuh.get(id)[0], weight: 1n }));
    } else if (scenario.method === 'equal') {
      targets = hierarchy.byBuh.get(scenario.buh).map(department => ({ department, weight: 1n }));
    } else if (scenario.method === 'manual') {
      targets = hierarchy.byBuh.get(scenario.buh).slice(0, scenario.shares.length)
        .map((department, index) => ({ department, weight: scenario.shares[index] }));
      assert.equal(targets.length, scenario.shares.length, 'BUH ' + scenario.buh + ' lacks departments for ' + scenario.key);
    } else if (scenario.method === 'seat_based') {
      targets = hierarchy.byBuh.get(scenario.buh).slice(0, scenario.seats.length)
        .map((department, index) => ({ department, weight: BigInt(scenario.seats[index]), seats: scenario.seats[index] }));
      assert.equal(targets.length, scenario.seats.length, 'BUH ' + scenario.buh + ' lacks departments for ' + scenario.key);
    }
    const periods = [{ from: year + '-' + scenario.start, monthly, basis: priceBasis }];
    if (scenario.priceChange) {
      periods[0].to = year + '-' + String(Number(scenario.priceChange.from) - 1).padStart(2, '0');
      periods.push({ from: year + '-' + scenario.priceChange.from, monthly: scenario.priceChange.monthly,
        basis: scenario.priceChange.note });
    }
    const owner = scenario.method === 'dedicated' ? { departmentId: Number(targets[0].department.departmentId) }
      : scenario.buh ? { buhId: scenario.buh } : {};
    return {
      ...scenario, vendorId: Number(source.vendorId), productId: Number(source.productId), owner, targets,
      periods, months: months.filter(month => month >= periods[0].from),
    };
  }).filter(plan => plan.months.length);
}

async function insertDataset(trx, plans, actorId) {
  const summary = [];
  for (const plan of plans) {
    const reference = buhDemoReferencePrefix + plan.key;
    const [subscriptionId] = await trx('subscriptions').insert({
      subscription_reference_id: reference,
      subscription_name: '[DEMO / PROJECTED] ' + plan.product + ' — ' + plan.key,
      vendor_id: plan.vendorId, product_id: plan.productId,
      description: 'Demonstration data for the BUH dashboard. Not an approved, invoiced or verified purchase.',
      buh_id: plan.owner.buhId ?? null, department_id: plan.owner.departmentId ?? null,
      pricing_model: plan.method === 'seat_based' ? 'per_seat' : 'fixed', status: 'active',
      internal_notes: 'DEMO / NOT ACTUAL COMPANY EXPENDITURE. Fixture database only.', created_by: actorId,
    });
    const seats = plan.method === 'seat_based' ? plan.targets.reduce((sum, target) => sum + target.seats, 0) : 1;
    const [termId] = await trx('subscription_terms').insert({
      subscription_id: subscriptionId, plan_name: 'DEMO / PROJECTED', billing_cycle: 'monthly',
      billing_start_date: plan.periods[0].from + '-01', start_date: plan.periods[0].from + '-01',
      end_date: plan.periods[0].from.slice(0, 4) + '-12-31', status: 'current',
      maximum_allowed_users: plan.method === 'seat_based' ? seats : null,
    });
    const periods = [];
    for (const period of plan.periods) {
      const [id] = await trx('subscription_financial_history').insert({
        subscription_term_id: termId, currency: 'INR',
        unit_price: decimalText(readMoney(period.monthly) / BigInt(seats)), quantity: seats,
        discount_amount: '0.00', tax_amount: '0.00', total_amount: period.monthly, monthly_equivalent: period.monthly,
        effective_from: period.from + '-01', effective_to: period.to ? lastDay(period.to) : null,
        change_reason: (buhDemoReason + ' / ' + period.basis).slice(0, 255), changed_by: actorId,
        pricing_model: plan.method === 'seat_based' ? 'per_seat' : 'fixed',
      });
      periods.push({ ...period, id });
    }
    const ruleRow = (extra = {}) => ({ subscription_id: subscriptionId, allocation_method: plan.method, created_by: actorId,
      effective_from: plan.periods[0].from + '-01', ...extra });
    if (['dedicated', 'seat_based'].includes(plan.method)) {
      await trx('subscription_cost_allocation_rules').insert(ruleRow({ rule_set_id: crypto.randomUUID() }));
    } else if (plan.method !== 'manual') {
      const ruleSetId = crypto.randomUUID();
      await trx('subscription_cost_allocation_rules').insert(plan.targets.map(target => ruleRow({
        rule_set_id: ruleSetId, department_id: target.department.departmentId,
        allocation_percentage: target.percentage ?? null,
      })));
    }
    let lines = 0;
    for (const month of plan.months) {
      const period = periods.find(item => item.from <= month && (!item.to || item.to >= month));
      const amounts = splitByWeights(readMoney(period.monthly), plan.targets.map(target => target.weight));
      if (plan.method === 'manual') {
        const ruleSetId = crypto.randomUUID();
        await trx('subscription_cost_allocation_rules').insert(plan.targets.map((target, index) => ruleRow({
          rule_set_id: ruleSetId, department_id: target.department.departmentId, effective_from: month + '-01',
          effective_to: lastDay(month), manual_amount: decimalText(amounts[index]), manual_currency: 'INR',
        })));
      }
      const [postingId] = await trx('subscription_cost_allocation_months').insert({
        subscription_id: subscriptionId, period_month: month + '-01', approval_reference: buhDemoApprovalReference,
        posted_by: actorId,
      });
      await trx('subscription_cost_allocations').insert(plan.targets.map((target, index) => ({
        subscription_id: subscriptionId, period_month: month + '-01', posting_id: postingId, financial_period_id: period.id,
        buh_id: target.department.buhId, division_id: target.department.divisionId, department_id: target.department.departmentId,
        buh_name: target.department.buhName, division_name: target.department.divisionName,
        department_name: target.department.departmentName, allocation_basis: plan.method, amount: decimalText(amounts[index]),
        currency: 'INR', bucket: 'allocated',
      })));
      await trx('subscription_cost_allocation_months').where('id', postingId).update({ posted_at: trx.fn.now(3) });
      lines += plan.targets.length;
    }
    summary.push({ key: plan.key, subscriptionId, method: plan.method, months: plan.months.length, lines,
      monthly: plan.periods.map(period => period.monthly).join(' -> ') });
  }
  return summary;
}

async function verifyDataset(db) {
  await assertDashboardFinanceFixtureDatabase(db);
  return db.transaction(async trx => {
    const postings = await trx('subscription_cost_allocation_months as m')
      .join('subscriptions as s', 's.id', 'm.subscription_id')
      .where('m.approval_reference', buhDemoApprovalReference).whereNotNull('m.posted_at')
      .select('m.id', 'm.subscription_id as subscriptionId', 's.subscription_reference_id as reference',
        trx.raw("DATE_FORMAT(m.period_month, '%Y-%m') AS month"));
    assert.ok(postings.length, 'No BUH demonstration postings were found.');
    const lines = await trx('subscription_cost_allocations as l')
      .join('subscription_financial_history as f', 'f.id', 'l.financial_period_id')
      .whereIn('l.posting_id', postings.map(posting => posting.id))
      .select('l.posting_id as postingId', 'l.amount', 'l.buh_id as buhId', 'f.monthly_equivalent as monthly',
        'f.change_reason as reason');
    for (const posting of postings) {
      assert.ok(posting.reference.startsWith(buhDemoReferencePrefix), 'A demo posting lacks its DEMO-BUH- reference.');
      const own = lines.filter(line => Number(line.postingId) === Number(posting.id));
      assert.ok(own.length && own.every(line => line.reason.startsWith(buhDemoReason)), 'A demo line lacks its demo reason.');
      assert.equal(sumMoney(own.map(line => line.amount)), own[0].monthly,
        'Demo posting ' + posting.reference + ' ' + posting.month + ' does not reconcile.');
    }
    const byBuh = Object.fromEntries(demoBuhs.map(id => [id,
      sumMoney(lines.filter(line => Number(line.buhId) === id).map(line => line.amount))]));
    const months = [...new Set(postings.map(posting => posting.month))].sort();
    return { postings: postings.length, ledgerLines: lines.length, months: months[0] + '..' + months.at(-1),
      total: sumMoney(lines.map(line => line.amount)), byBuh };
  }, { readOnly: true });
}

async function readActor(db) {
  const actor = await db('users as u').join('roles as r', 'r.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
    .where({ 'u.status': 'active', 'e.is_active': true, 'r.code': 'admin' }).orderBy('u.id').first('u.id');
  assert.ok(actor, 'An active IT Admin is required to attribute the demonstration rows.');
  return actor.id;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const environment = loadEnvironment();
  const sourceConfig = readDatabaseConfig(environment).connection;
  assert.equal(environment.NODE_ENV, 'development', 'Run the BUH demo setup only in local development.');
  assert.equal(sourceConfig.database, mainDatabase, 'The original schema is only the read-only source of this clone.');
  assert.ok(localHosts.includes(sourceConfig.host), 'Use a loopback MySQL connection.');
  Object.assign(environment, { DB_NAME: fixtureDatabaseName, FRONTEND_ORIGIN: fixtureFrontendOrigin, DASHBOARD_FINANCE_FIXTURE: '1' });
  const destConfig = readDatabaseConfig(environment);
  assert.equal(destConfig.connection.database, fixtureDatabaseName);
  const source = knex({ client: 'mysql2', connection: { ...sourceConfig, dateStrings } });
  const server = knex({ client: 'mysql2', connection: { ...sourceConfig, database: undefined } });
  let destination;
  let created = false;
  try {
    const before = await source.transaction(readInventory, { readOnly: true });
    const exists = async () => Boolean(await server('information_schema.SCHEMATA').where('SCHEMA_NAME', fixtureDatabaseName).first('SCHEMA_NAME'));
    if (args.has('--verify')) {
      destination = knex(destConfig);
      return { status: 'verified', schema: fixtureDatabaseName, ...await verifyDataset(destination) };
    }
    if (await exists()) {
      if (!args.has('--rebuild')) {
        destination = knex(destConfig);
        return { status: 'already_prepared', schema: fixtureDatabaseName, ...await verifyDataset(destination) };
      }
      await server.raw('DROP DATABASE ??', [fixtureDatabaseName]);
    }
    // Backup of the read-only source before cloning.
    const backupDir = localBackupDirectory();
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const backupFile = path.join(backupDir, mainDatabase + '-before-buh-demo-fixture-' + stamp + '.sql');
    fs.writeFileSync(backupFile, dump(sourceConfig, ['--routines', '--triggers', '--hex-blob']));

    const charset = await source('information_schema.SCHEMATA').where('SCHEMA_NAME', mainDatabase)
      .first('DEFAULT_CHARACTER_SET_NAME as charset', 'DEFAULT_COLLATION_NAME as collation');
    const users = await source('users').select('id', 'employee_id', 'role_id', 'password_hash', 'status',
      'password_change_required', 'temporary_password_expires_at', 'created_at', 'updated_at').orderBy('id');
    const schemaSql = dump(sourceConfig, ['--no-data', '--skip-triggers', '--skip-add-drop-table']);
    const dataSql = dump(sourceConfig, ['--no-create-info', '--skip-triggers', '--skip-add-locks', '--hex-blob',
      '--ignore-table=' + mainDatabase + '.users', '--ignore-table=' + mainDatabase + '.sessions']);
    const triggersSql = dump(sourceConfig, ['--no-create-info', '--no-data', '--triggers']);
    await server.raw('CREATE DATABASE ?? CHARACTER SET ?? COLLATE ??', [fixtureDatabaseName, charset.charset, charset.collation]);
    created = true;
    restore(destConfig.connection, schemaSql);
    restore(destConfig.connection, dataSql);
    destination = knex(destConfig);
    await assertDashboardFinanceFixtureDatabase(destination);
    await destination('users').insert(users);
    restore(destConfig.connection, triggersSql);

    const [[{ lastMonth }]] = await destination.raw(
      "SELECT DATE_FORMAT(DATE_SUB(DATE_FORMAT(UTC_DATE(), '%Y-%m-01'), INTERVAL 1 MONTH), '%Y-%m') AS lastMonth");
    const actorId = await readActor(destination);
    const plans = await planDataset(destination, lastMonth);
    const scenarioSummary = await destination.transaction(async trx => {
      await assertDashboardFinanceFixtureDatabase(trx);
      return insertDataset(trx, plans, actorId);
    });
    const result = await verifyDataset(destination);
    const after = await source.transaction(readInventory, { readOnly: true });
    assert.deepEqual(after, before, 'The original schema inventory changed.');
    return { status: 'prepared', schema: fixtureDatabaseName, backup: path.basename(backupFile), scenarios: scenarioSummary,
      ...result, mainInventoryUnchanged: true };
  } catch (error) {
    if (created) {
      await destination?.destroy();
      destination = null;
      await server.raw('DROP DATABASE IF EXISTS ??', [fixtureDatabaseName]);
    }
    throw error;
  } finally {
    await Promise.all([source.destroy(), server.destroy(), destination?.destroy()]);
  }
}

if (require.main === module) {
  main().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    console.error(error.code || error.name, error.message.split('\n')[0]);
    process.exitCode = 1;
  });
}

module.exports = { scenarios, splitByWeights, readSourceCost, monthRange, verifyDataset };
