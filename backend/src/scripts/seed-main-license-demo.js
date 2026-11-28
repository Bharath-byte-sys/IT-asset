'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { getDatabase, closeDatabase, readDatabaseConfig } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { createLicenseSetupService } = require('../modules/licenses/license-setup.service.js');
const { allocate, revoke } = require('../modules/licenses/license-allocation-mutations.js');

const databaseName = 'it_asset_management';
const demoLabel = 'DEMO / NOT REAL PROCUREMENT';
const typeCode = 'DEMO-NAMED-SEAT';
const auditMigration = '20261126000005_add_license_demo_audit_actor.cjs';
const products = [
  { key: 'MS365', name: 'Microsoft 365', vendorId: 3, productId: 15, originalId: 48, legacyId: 51, seats: 30, assigned: 18 },
  { key: 'SLACK', name: 'Slack', vendorId: 11, productId: 2, originalId: 41, legacyId: 52, seats: 20, assigned: 12 },
  { key: 'CURSOR', name: 'Cursor', vendorId: 8, productId: 16, originalId: 49, legacyId: 53, seats: 12, assigned: 7 },
  { key: 'CLAUDE', name: 'Claude Code', vendorId: 4, productId: 7, originalId: 40, legacyId: 54, seats: 10, assigned: 6 },
  { key: 'DOCUSIGN', name: 'DocuSign', vendorId: 17, productId: 11, originalId: 44, legacyId: 55, seats: 15, assigned: 8 },
  { key: 'KEKA', name: 'Keka', vendorId: 19, productId: 13, originalId: 46, legacyId: 56, seats: 25, assigned: 15 },
].map(product => ({
  ...product,
  originalReference: 'DEMO-LICENSE-ORIGINAL-' + product.originalId,
  legacyReference: 'DEMO-LICENSE-' + product.key,
  legacyName: '[' + demoLabel + '] ' + product.name,
}));
const originalIds = products.map(product => product.originalId);
const legacyIds = products.map(product => product.legacyId);
const targetIds = [...originalIds, ...legacyIds];
const writtenTables = [
  'subscriptions', 'subscription_terms', 'subscription_financial_history', 'license_types',
  'subscription_license_pools', 'license_allocations', 'license_allocation_history',
];
const dependencyTables = [
  'subscription_invoices', 'subscription_renewals', 'subscription_cost_allocation_rules', 'subscription_cost_allocations',
];
const masterTables = ['vendors', 'products', 'employees', 'buh_master', 'divisions', 'departments'];
const backupSet = [...writtenTables, ...dependencyTables];
const neededEmployees = products.reduce((total, product) => total + product.assigned, 0);
const previousNotes = demoLabel + '. Assigned by the development seed.';
const replacementNotes = demoLabel + '. Assigned on the original subscription by the development seed.';

async function confirmTarget(db, environment) {
  const connection = readDatabaseConfig(environment).connection;
  assert.equal(environment.NODE_ENV, 'development', 'An explicit development environment is required.');
  assert.equal(connection.database, databaseName, 'Use the main development database.');
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(connection.host), 'Use local MySQL.');
  const [[identity]] = await db.raw('SELECT DATABASE() AS name, VERSION() AS version');
  assert.equal(identity.name, databaseName);
  assert.match(identity.version, /^8\.0\./u, 'MySQL 8.0 is required.');
  return { identity, connection };
}

async function countTables(db) {
  const result = {};
  for (const table of [...backupSet, ...masterTables]) {
    const { count } = await db(table).count('* as count').first();
    result[table] = Number(count);
  }
  return result;
}

async function verifyForeignKeyInventory(db) {
  const expected = new Map([
    ['subscriptions', ['subscription_terms', 'subscription_invoices', 'subscription_cost_allocations',
      'subscription_cost_allocation_rules', 'subscription_license_pools']],
    ['subscription_terms', ['subscription_financial_history', 'subscription_invoices', 'subscription_renewals']],
    ['license_types', ['subscription_license_pools']],
    ['subscription_license_pools', ['license_allocations']],
    ['license_allocations', ['license_allocation_history']],
  ]);
  const links = await db('information_schema.KEY_COLUMN_USAGE')
    .where({ CONSTRAINT_SCHEMA: databaseName, REFERENCED_TABLE_SCHEMA: databaseName })
    .whereIn('REFERENCED_TABLE_NAME', writtenTables)
    .distinct('TABLE_NAME as child', 'REFERENCED_TABLE_NAME as parent');
  assert.ok(links.every(link => expected.get(link.parent)?.includes(link.child)),
    'An additional foreign-key dependency needs review before demo cleanup.');
}

async function verifyCatalog(db, product) {
  const row = await db('products as p')
    .join('vendors as v', 'v.id', 'p.vendor_id')
    .where({ 'p.id': product.productId, 'p.vendor_id': product.vendorId })
    .first('p.product_name as name', 'p.status as productStatus', 'v.status as vendorStatus');
  assert.ok(row?.productStatus === 'active' && row.vendorStatus === 'active'
    && row.name.trim().toLowerCase() === product.name.toLowerCase(), 'Catalog identity changed for ' + product.name + '.');
}

function subscriptionMatches(product, row) {
  return row?.vendor_id === product.vendorId && row.product_id === product.productId;
}

async function readBundle(db, id) {
  const terms = await db('subscription_terms').where('subscription_id', id).orderBy('id');
  const termIds = terms.map(term => term.id);
  const financial = await db('subscription_financial_history').whereIn('subscription_term_id', termIds).orderBy('id');
  const pools = await db('subscription_license_pools').where('subscription_id', id).orderBy('id');
  const assignments = await db('license_allocations').where('subscription_id', id).orderBy('seat_number').orderBy('id');
  const events = await db('license_allocation_history').whereIn('license_allocation_id', assignments.map(item => item.id)).orderBy('id');
  for (const table of dependencyTables) {
    const key = table === 'subscription_renewals' ? 'subscription_term_id' : 'subscription_id';
    const values = table === 'subscription_renewals' ? termIds : [id];
    assert.equal(await db(table).whereIn(key, values).first('id'), undefined,
      'Subscription ' + id + ' has linked ' + table + ' records. Review them before applying the demo.');
  }
  return { terms, financial, pools, assignments, events };
}

const marked = value => typeof value === 'string' && value.startsWith(demoLabel);

function zeroDemoPrice(row, quantity) {
  return row && row.currency === 'INR' && Number(row.quantity) === quantity && Number(row.total_amount) === 0
    && Number(row.unit_price) === 0 && Number(row.tax_amount) === 0 && Number(row.discount_amount) === 0
    && (row.monthly_equivalent === null || Number(row.monthly_equivalent) === 0)
    && row.changed_by === null && marked(row.change_reason);
}

function verifyOldDemo(product, row, bundle, typeId) {
  const archived = row.status === 'archived';
  assert.ok(['active', 'archived'].includes(row.status) && subscriptionMatches(product, row)
    && row.subscription_reference_id === product.legacyReference && row.subscription_name === product.legacyName,
  'Legacy subscription ' + product.legacyId + ' no longer matches the previous seed.');
  const { terms, financial, pools, assignments, events } = bundle;
  const [term] = terms;
  const [period] = financial;
  const [pool] = pools;
  const openingRevoke = Number(product.key === 'MS365');
  assert.ok(terms.length === 1 && term.status === (archived ? 'closed' : 'current')
    && term.plan_name === 'DEMO ' + product.name + ' named seats' && term.billing_cycle === 'yearly'
    && financial.length === 1 && zeroDemoPrice(period, product.seats)
    && (archived ? period.effective_to !== null : period.effective_to === null)
    && pools.length === 1 && pool.status === (archived ? 'inactive' : 'active')
    && pool.license_type_id === typeId && Number(pool.purchased_quantity) === product.seats,
  'Legacy purchase, term, or pool changed for subscription ' + product.legacyId + '.');
  assert.equal(assignments.length, product.assigned + openingRevoke, 'Unexpected legacy allocations.');
  assert.ok(assignments.every(item => item.license_pool_id === pool.id && item.allocated_by_user_id === null
    && item.revoked_by_user_id === null && item.notes === previousNotes && item.expiry_date === null
    && !Number(item.pending_deallocation) && ['allocated', 'revoked'].includes(item.status)),
  'Legacy allocations include activity outside the original seed.');
  const active = assignments.filter(item => item.status === 'allocated');
  assert.equal(active.length, archived ? 0 : product.assigned);
  assert.ok(events.every(event => event.actor_user_id === null && marked(event.remarks)
    && ['allocated', 'revoked'].includes(event.event_type)), 'Legacy audit activity needs review.');
  assert.equal(events.filter(event => event.event_type === 'allocated').length, assignments.length);
  assert.equal(events.filter(event => event.event_type === 'revoked').length, archived ? assignments.length : openingRevoke);
  return { active, pool, term, period };
}

function verifyOriginalDemo(product, row, bundle, typeId) {
  assert.ok(row.status === 'active' && row.subscription_reference_id === product.originalReference,
    'An original subscription does not have the expected demo activation marker.');
  const { terms, financial, pools, assignments } = bundle;
  const current = terms.filter(term => term.status === 'current');
  const [pool] = pools;
  const active = assignments.filter(item => item.active_seat_number !== null);
  assert.ok(current.length === 1 && financial.length === 1 && financial[0].subscription_term_id === current[0].id
    && financial[0].effective_to === null && zeroDemoPrice(financial[0], product.seats)
    && pools.length === 1 && pool.status === 'active' && pool.license_type_id === typeId
    && Number(pool.purchased_quantity) === product.seats && active.length <= product.seats,
  'The original demo entitlement differs from the approved seed for ' + product.originalId + '.');
  return { product: product.name, subscriptionId: row.id, subscriptionName: row.subscription_name,
    poolId: pool.id, purchased: Number(pool.purchased_quantity), allocated: active.length,
    available: Number(pool.purchased_quantity) - active.length };
}

async function inspect(db) {
  await verifyForeignKeyInventory(db);
  const type = await db('license_types').where('code', typeCode).first();
  if (type) {
    assert.ok(type.status === 'active' && Number(type.is_exclusive) === 1 && marked(type.description),
      'The existing DEMO license type is incompatible.');
  }
  const saved = await db('subscriptions').whereIn('id', targetIds).orderBy('id');
  const entries = [];
  for (const product of products) {
    await verifyCatalog(db, product);
    const original = saved.find(row => row.id === product.originalId);
    const legacy = saved.find(row => row.id === product.legacyId);
    assert.ok(subscriptionMatches(product, original), 'Original subscription identity changed for ' + product.name + '.');
    const originalBundle = await readBundle(db, original.id);
    let current = null;
    if (original.status === 'draft' && original.subscription_reference_id === null) {
      assert.ok(!originalBundle.financial.length && !originalBundle.pools.length && !originalBundle.assignments.length,
        'Original subscription ' + original.id + ' has a genuine purchase or pool conflict.');
    } else {
      current = verifyOriginalDemo(product, original, originalBundle, type?.id);
    }
    const old = legacy && verifyOldDemo(product, legacy, await readBundle(db, legacy.id), type?.id);
    entries.push({ product, original, originalBundle, current, legacy, old });
  }
  const oldCount = entries.filter(entry => entry.legacy).length;
  const activeOldCount = entries.filter(entry => entry.legacy?.status === 'active').length;
  assert.ok(oldCount === 0 || oldCount === entries.length, 'The legacy set is incomplete.');
  assert.ok(activeOldCount === 0 || activeOldCount === entries.length, 'The legacy set has mixed lifecycle states.');
  assert.ok(!activeOldCount || entries.every(entry => !entry.current), 'Replacement pools already exist alongside live legacy pools.');
  return { type, entries, activeOldCount, pending: entries.some(entry => !entry.current) || activeOldCount > 0 };
}

function backupTables(connection) {
  const local = process.env.LOCALAPPDATA;
  assert.ok(path.isAbsolute(local ?? '') && !/onedrive/iu.test(local), 'A private local AppData folder is required.');
  const dir = path.join(local, 'ITAssetManagement', 'Backups');
  const filename = 'main-license-demo-reuse-' + new Date().toISOString().replace(/[:.]/gu, '-') + '-' + randomUUID() + '.sql';
  const binary = path.join('C:/Program Files/MySQL/MySQL Server 8.0/bin', 'mysqldump.exe');
  const result = spawnSync(binary, [
    '--no-defaults', '--protocol=TCP', '--host=' + connection.host, '--port=' + connection.port, '--user=' + connection.user,
    '--single-transaction', '--quick', '--triggers', '--no-tablespaces', '--set-gtid-purged=OFF',
    '--column-statistics=0', '--skip-add-drop-table', databaseName, ...backupSet,
  ], { windowsHide: true, env: { ...process.env, MYSQL_PWD: connection.password }, maxBuffer: 32 * 1024 * 1024 });
  assert.ok(!result.error && result.status === 0, 'The affected-table MySQL backup failed.');
  const sql = result.stdout.toString('utf8');
  const quote = String.fromCharCode(96);
  assert.ok(sql.includes('-- Dump completed') && backupSet.every(table => sql.includes('CREATE TABLE ' + quote + table + quote)),
    'The MySQL backup is incomplete.');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, filename);
  writeFileSync(file, result.stdout, { flag: 'wx', mode: 0o600 });
  const saved = readFileSync(file);
  assert.ok(saved.equals(result.stdout), 'The saved MySQL backup differs from the dump.');
  return { file, bytes: saved.length, sha256: createHash('sha256').update(saved).digest('hex') };
}

async function orderedEmployees(db) {
  const eligible = await db('employees as e')
    .join('departments as d', 'd.id', 'e.department_id')
    .join('divisions as v', 'v.id', 'd.division_id')
    .join('buh_master as b', 'b.id', 'v.buh_id')
    .where('e.is_active', true).whereNull('e.exit_date')
    .orderBy('b.id').orderBy('v.id').orderBy('d.id').orderBy('e.id')
    .select('e.id', 'd.id as departmentId');
  assert.ok(eligible.length >= neededEmployees, 'Not enough active employees have complete organization links.');
  const groups = [...Map.groupBy(eligible, employee => employee.departmentId).values()];
  const ordered = [];
  for (let index = 0; ordered.length < eligible.length; index++) {
    for (const group of groups) {
      if (group[index]) ordered.push(group[index].id);
    }
  }
  return ordered;
}

async function archiveLegacy(db, entry, date) {
  const { product, legacy, old } = entry;
  for (const allocation of old.active) {
    await revoke(db, {
      id: allocation.id, actorUserId: null, revocationDate: date,
      reason: demoLabel + '. Close the legacy assignment before replacing it on subscription ' + product.originalId + '.',
    });
  }
  assert.equal(await db('subscription_license_pools').where({ id: old.pool.id, status: 'active' })
    .update({ status: 'inactive' }), 1);
  assert.equal(await db('subscription_financial_history').where('id', old.period.id).whereNull('effective_to')
    .update({ effective_to: date }), 1);
  assert.equal(await db('subscription_terms').where({ id: old.term.id, status: 'current' })
    .update({ status: 'closed', end_date: date }), 1);
  assert.equal(await db('subscriptions').where({ id: legacy.id, status: 'active' }).update({ status: 'cancelled' }), 1);
  assert.equal(await db('subscriptions').where({ id: legacy.id, status: 'cancelled' }).update({ status: 'archived' }), 1);
}

async function activateOriginal(db, entry, typeId, date, monthlyRenewal, yearlyRenewal, employeeIds) {
  const { activateOriginalDemoLicensePurchase } = require('../modules/subscriptions/subscription-purchase.service.js');
  const { product, originalBundle, original } = entry;
  const term = originalBundle.terms.find(row => row.status === 'current');
  const billingCycle = term?.billing_cycle ?? 'yearly';
  const markedCount = await db('subscriptions').where({ id: original.id, status: 'draft' })
    .whereNull('subscription_reference_id').update({ subscription_reference_id: product.originalReference });
  assert.equal(markedCount, 1, 'The original reference changed before demo activation.');
  const purchase = await activateOriginalDemoLicensePurchase(db, original.id, {
    planName: 'DEMO ' + product.name + ' named seats', licenseTypeId: typeId, purchasedQuantity: product.seats,
    currency: 'INR', billingCycle, effectiveFrom: date,
    renewalDate: billingCycle === 'monthly' ? monthlyRenewal : yearlyRenewal,
  });
  for (const employeeId of employeeIds) {
    await allocate(db, {
      poolId: purchase.poolId, employeeId, actorUserId: null, allocationDate: date, effectiveDate: date,
      expiryDate: null, reason: demoLabel + '. Assign a named seat on the original subscription.', notes: replacementNotes,
    });
  }
  // Only the runtime lifecycle and the previously blank reference may change on the original row.
  const stable = ({ status, subscription_reference_id, updated_at, ...fields }) => fields;
  const saved = await db('subscriptions').where('id', original.id).first();
  assert.deepEqual(stable(saved), stable(original), 'Original subscription details changed for ' + original.id + '.');
  if (term) {
    const actual = await db('subscription_terms').where('id', term.id).first();
    const supplied = new Set(['plan_name', 'start_date', 'billing_start_date', 'renewal_date']);
    for (const [key, value] of Object.entries(term)) {
      if (key !== 'updated_at' && (!supplied.has(key) || value !== null)) {
        assert.deepEqual(actual[key], value, 'Existing billing term details changed for ' + original.id + '.');
      }
    }
  }
}

async function preservedRecords(db, maximumHistoryId) {
  const result = {};
  for (const table of [...masterTables, ...dependencyTables, 'subscriptions', 'subscription_terms', 'license_allocation_history']) {
    let query = db(table).select('*').orderBy('id');
    if (table === 'subscriptions') query = query.whereNotIn('id', targetIds);
    if (table === 'subscription_terms') query = query.whereNotIn('subscription_id', targetIds);
    if (table === 'license_allocation_history') query = query.where('id', '<=', maximumHistoryId);
    result[table] = createHash('sha256').update(JSON.stringify(await query)).digest('hex');
  }
  return result;
}

async function applyDemo(db) {
  return db.transaction(async trx => {
    await trx('vendors').whereIn('id', products.map(product => product.vendorId)).orderBy('id').forUpdate();
    await trx('subscription_license_pools').whereIn('subscription_id', legacyIds).orderBy('id').forUpdate();
    await trx('subscriptions').whereIn('id', targetIds).orderBy('id').forUpdate();
    const current = await inspect(trx);
    if (!current.pending) return { reused: true, records: current.entries.map(entry => entry.current) };

    const { maximum } = await trx('license_allocation_history').max('id as maximum').first();
    const before = await preservedRecords(trx, maximum ?? 0);
    const employees = await orderedEmployees(trx);
    const eligible = new Set(employees);
    const formerAssignments = new Set(current.entries.flatMap(entry => entry.old?.active.map(item => item.employee_id) ?? []));
    const unavailable = new Set(current.entries.flatMap(entry => entry.originalBundle.assignments.map(item => item.employee_id)));
    const workers = employees.filter(id => !formerAssignments.has(id) && !unavailable.has(id));
    const [[dates]] = await trx.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, "
      + "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 1 MONTH), '%Y-%m-%d') AS monthlyRenewal, "
      + "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 1 YEAR), '%Y-%m-%d') AS yearlyRenewal");
    const type = current.type ?? await createLicenseSetupService(() => trx).createType({
      code: typeCode, name: 'DEMO named employee seat', isExclusive: true,
      description: demoLabel + '. Named seat used in the main development fixture.',
    });
    for (const entry of current.entries) {
      if (entry.current) continue;
      const { product, old } = entry;
      const employeeIds = old?.active.map(item => item.employee_id).filter(id => eligible.has(id)) ?? [];
      employeeIds.push(...workers.splice(0, product.assigned - employeeIds.length));
      assert.equal(employeeIds.length, product.assigned, 'Not enough employees are eligible for ' + product.name + '.');
      if (entry.legacy?.status === 'active') await archiveLegacy(trx, entry, dates.today);
      await activateOriginal(trx, entry, type.id, dates.today, dates.monthlyRenewal, dates.yearlyRenewal, employeeIds);
      const assigned = await trx('license_allocations').where({ subscription_id: product.originalId, status: 'allocated' })
        .select('employee_id', 'buh_id', 'division_id', 'department_id');
      assert.equal(assigned.length, employeeIds.length);
      assert.ok(assigned.every(item => employeeIds.includes(item.employee_id) && item.buh_id && item.division_id && item.department_id),
        'A replacement assignment or organization snapshot did not match the planned employees.');
    }
    const result = await inspect(trx);
    assert.equal(result.pending, false);
    assert.deepEqual(await preservedRecords(trx, maximum ?? 0), before, 'Unrelated records or previous audit history changed.');
    return { reused: false, records: result.entries.map(entry => entry.current) };
  }, { isolationLevel: 'read committed' });
}

async function main() {
  const modes = ['--plan', '--backup', '--apply'];
  const mode = process.argv[2] ?? '--plan';
  assert.ok(process.argv.length <= 3 && modes.includes(mode), 'Choose --plan, --backup, or --apply.');
  const environment = loadEnvironment();
  const db = getDatabase();
  const { identity, connection } = await confirmTarget(db, environment);
  const before = await countTables(db);
  const plan = await db.transaction(inspect, { readOnly: true });
  if (mode === '--plan') {
    return { ...identity, before, pending: plan.pending, activeLegacySubscriptions: plan.activeOldCount,
      entries: plan.entries.map(({ product, original, legacy, current, old }) => ({
        product: product.name, originalId: original.id, originalStatus: original.status,
        legacyId: legacy?.id, legacyStatus: legacy?.status, legacyActive: old?.active.length,
        plannedSeats: product.seats, plannedAllocations: product.assigned, current,
      })) };
  }
  if (mode === '--backup') return { ...identity, before, backup: backupTables(connection) };
  if (!plan.pending) {
    return { ...identity, before, reused: true, records: plan.entries.map(entry => entry.current), after: await countTables(db) };
  }

  const backup = backupTables(connection);
  console.info(JSON.stringify({ backup }));
  const { migrations } = require('../../knexfile.cjs').development;
  const [, applied] = await db.migrate.up({ ...migrations, name: auditMigration });
  if (applied.length) console.info(JSON.stringify({ appliedMigrations: applied }));
  const seeded = await applyDemo(db);
  return { ...identity, before, ...seeded, after: await countTables(db) };
}

if (require.main === module) {
  main().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    const safeMessage = error.name === 'AssertionError' || error.name === 'AuthError' ? error.message.split('\n')[0] : '';
    console.error(error.code || error.name, safeMessage);
    process.exitCode = 1;
  }).finally(closeDatabase);
}
