'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { readDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const { sourceMonthlyEstimate, totalByCurrency } = require('../src/modules/finance/source-monthly-estimate.js');

const notes = metadata => '\n[AssetCentral subscription draft v1]\n' + JSON.stringify(metadata);
const workbook = rows => ({ recordType: 'service_review', workbookSources: rows.map((values, index) => ({ sourceKey: 'ROW-' + index, values })) });

async function migrate(db) {
  const directory = path.join(__dirname, '../database/migrations');
  await db.migrate.latest({ migrationSource: {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  } });
}

async function seed(db) {
  const [real] = await db('vendors').insert({ vendor_name: 'Fixture Real Vendor', status: 'active' });
  const [sample] = await db('vendors').insert({ vendor_name: 'Fixture Sample Vendor', status: 'active' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Fixture Software' });
  const product = async vendorId => (await db('products').insert({ vendor_id: vendorId, category_id: categoryId,
    product_name: 'Fixture product ' + vendorId }))[0];
  const products = { [real]: await product(real), [sample]: await product(sample) };
  const ids = {};
  async function subscription(key, vendorId, status, cycle, metadata, finance) {
    const [id] = await db('subscriptions').insert({ vendor_id: vendorId, product_id: products[vendorId],
      subscription_name: 'Fixture ' + key, pricing_model: finance?.pricing_model ?? 'per_seat', status,
      internal_notes: metadata ? notes(metadata) : null });
    const [termId] = await db('subscription_terms').insert({ subscription_id: id, status: 'current',
      billing_cycle: cycle, start_date: '2026-01-01' });
    if (finance) {
      await db('subscription_financial_history').insert({ subscription_term_id: termId, currency: 'INR',
        effective_from: '2026-01-01', effective_to: null, discount_amount: '0.00', tax_percentage: '18.0000', ...finance });
    }
    ids[key] = id;
  }
  // Drafts: workbook estimates at each cycle, including ten seat rows summed once.
  await subscription('yearly', real, 'draft', 'yearly', { sourceCost: { currency: 'INR', monthlyAmount: '74.92', equivalentCurrency: 'USD', equivalentAmount: '0.78' },
    provenance: workbook([{ 'Yearly INR Amount': 899, 'Monthly usd': 0.78, Renewal: 'Yearly' }]) });
  await subscription('twoYear', real, 'draft', 'two_year', { sourceCost: { currency: 'INR', monthlyAmount: '879.50' },
    provenance: workbook([{ '2year': 21107.92, 'Yearly INR Amount': 10553.96, Renewal: '2 Year' }]) });
  await subscription('seats', real, 'draft', 'monthly', { sourceCost: { currency: 'USD', monthlyAmount: '213.20' },
    provenance: workbook(Array.from({ length: 10 }, () => ({ 'Monthly usd': 21.32, Renewal: 'Monthly' }))) });
  await subscription('missing', real, 'draft', 'yearly', { sourceCost: null, provenance: workbook([{ 'Yearly INR Amount': 173873 }]) });
  await subscription('oneTime', real, 'draft', 'one_time', { sourceCost: { currency: 'INR', monthlyAmount: '500.00' } });
  // Active: per-seat price times seats less discount, and a fixed price whose quantity is never multiplied.
  await subscription('perSeat', real, 'active', 'yearly', null, { pricing_model: 'per_seat', unit_price: '4800.00', quantity: 40,
    discount_amount: '0.00', tax_amount: '34560.00', total_amount: '226560.00', monthly_equivalent: '16000.00' });
  await subscription('fixed', real, 'active', 'quarterly', null, { pricing_model: 'fixed', unit_price: '45000.00', quantity: 5,
    tax_amount: '8100.00', total_amount: '53100.00', monthly_equivalent: '15000.00' });
  // Sample financial history stays out of official and estimated figures.
  await subscription('sample', sample, 'active', 'yearly', null, { pricing_model: 'fixed', unit_price: '120000.00', quantity: 100,
    tax_amount: '21600.00', total_amount: '141600.00', monthly_equivalent: '10000.00', change_reason: 'DEMO / NOT REAL PROCUREMENT fixture' });
  return { real, sample, ids };
}

async function fingerprint(db) {
  const tables = ['vendors', 'subscriptions', 'subscription_terms', 'subscription_financial_history', 'subscription_license_pools',
    'license_allocations', 'approval_requests', 'audit_logs'];
  const counts = {};
  for (const table of tables) counts[table] = Number((await db(table).count('* as n'))[0].n);
  const [[{ checksum }]] = await db.raw("SELECT MD5(GROUP_CONCAT(id, status, COALESCE(internal_notes, '') ORDER BY id)) AS checksum FROM subscriptions");
  return { counts, checksum };
}

test('isolated MySQL separates verified vendor costs from unverified source estimates and stays stable across refreshes', {
  skip: process.env.VENDOR_COST_MYSQL_TEST !== '1',
  timeout: 180000,
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: mainSchema, ...connection } = config.connection;
  const schema = 'vendor_cost_fixture_' + randomBytes(6).toString('hex');
  assert.notEqual(schema, mainSchema);
  const owner = knex({ ...config, connection });
  let db;
  let created = false;
  try {
    await owner.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(selected, schema);
    await migrate(db);
    const { real, sample, ids } = await seed(db);
    const before = await fingerprint(db);

    const catalog = createCatalogRepository(() => db);
    const first = await catalog.listVendors({});
    const refreshed = await catalog.listVendors({});
    assert.deepEqual(refreshed, first, 'A refresh returns the same figures.');
    const byId = new Map(first.map(vendor => [vendor.id, vendor]));
    const vendor = byId.get(real);
    assert.deepEqual(vendor.verifiedMonthlyCost, [{ currency: 'INR', amount: '31000.00' }]);
    assert.deepEqual(vendor.monthlyCost, vendor.verifiedMonthlyCost);
    assert.deepEqual(vendor.sourceMonthlyEstimate, [{ currency: 'INR', amount: '954.42' }, { currency: 'USD', amount: '213.20' }]);
    assert.equal(vendor.sourceEstimateSubscriptionCount, 3);
    assert.deepEqual(vendor.costUnavailableSubscriptionIds, [ids.missing, ids.oneTime]);
    assert.deepEqual(byId.get(sample), { ...byId.get(sample), verifiedMonthlyCost: null, sourceMonthlyEstimate: null,
      costUnavailableSubscriptionIds: [], sampleSubscriptionCount: 1 });
    assert.deepEqual(vendor.verifiedCostReasons, []);
    assert.deepEqual(byId.get(sample).verifiedCostReasons.map(reason => [reason.code, reason.subscriptionIds]), [['sample_only', [ids.sample]]]);

    const detail = await catalog.getVendor(real);
    const rows = new Map(detail.subscriptions.map(row => [row.id, row]));
    assert.deepEqual(rows.get(ids.yearly).sourceEstimate, { currency: 'INR', amount: '74.92', equivalentCurrency: 'USD',
      equivalentAmount: '0.78', basis: 'workbook', sourceRowCount: 1 });
    assert.equal(rows.get(ids.perSeat).cost.monthlyEquivalent, '16000.00');
    assert.equal(rows.get(ids.fixed).cost.monthlyEquivalent, '15000.00');

    const subscriptions = new Map((await createSubscriptionRepository(() => db).list()).map(row => [row.id, row]));
    const costOf = key => {
      const { costStatus, verifiedMonthlyCost, sourceMonthlyEstimate: estimate } = subscriptions.get(ids[key]);
      return [costStatus, verifiedMonthlyCost?.amount ?? null, estimate?.amount ?? null];
    };
    assert.deepEqual(Object.keys(ids).map(costOf), [
      ['estimated', null, '74.92'], ['estimated', null, '879.50'], ['estimated', null, '213.20'],
      ['missing', null, null], ['one_time', null, null],
      ['verified', '16000.00', null], ['verified', '15000.00', null], ['sample', '10000.00', null],
    ]);
    assert.deepEqual(await fingerprint(db), before, 'Reading costs writes nothing.');
  } finally {
    await db?.destroy();
    if (created) await owner.raw('DROP DATABASE ??', [schema]);
    await owner.destroy();
  }
});

// Read-only check of the 58 selected main-database subscriptions; nothing is written.
test('main MySQL read-only: selected subscriptions keep verified, estimated, sample and unavailable costs apart', {
  skip: process.env.VENDOR_COST_MAIN_READONLY_TEST !== '1',
  timeout: 120000,
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const db = knex(config);
  try {
    const selected = [...Array.from({ length: 50 }, (_, index) => index + 1), 75, 76, 77, 78, 79, 80, 81, 82];
    await db.transaction(async trx => {
      const items = new Map((await createSubscriptionRepository(() => trx).list({ includeDomains: true }))
        .filter(row => selected.includes(Number(row.id))).map(row => [Number(row.id), row]));
      const statuses = {};
      for (const id of selected) {
        const row = await trx('subscriptions as s')
          .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', 's.id').andOn(trx.raw("TRIM(t.status) = 'current'")))
          .where('s.id', id).first('s.status', 's.internal_notes as internalNotes', 't.billing_cycle as billingCycle');
        assert.ok(row, 'Subscription #' + id + ' exists');
        const item = items.get(id);
        const status = item?.costStatus ?? sourceMonthlyEstimate({ status: row.status, billingCycle: row.billingCycle,
          metadata: readDraftNotes(row.internalNotes).metadata }).reason ?? 'estimated';
        (statuses[status] ??= []).push(id);
      }
      assert.deepEqual(statuses.sample, [75, 76, 77, 78, 79, 80, 81, 82]);
      assert.deepEqual(statuses.missing, [48]);
      assert.equal(statuses.estimated.length, 49);
      assert.equal(statuses.verified, undefined, 'No real subscription is activated yet.');

      // Vendor totals equal the sum of their subscriptions' estimates, per currency.
      const vendors = await createCatalogRepository(() => trx).listVendors({});
      const namedVendors = new Map(vendors.map(vendor => [vendor.vendorName, vendor]));
      assert.deepEqual([
        ['Brightline Software', namedVendors.get('Brightline Software')],
        ['Kestrel Security Systems', namedVendors.get('Kestrel Security Systems')],
        ['Lumen Analytics Inc', namedVendors.get('Lumen Analytics Inc')],
        ['BROWNARC ENTERPRISES PRIVATE LIMITED', namedVendors.get('BROWNARC ENTERPRISES PRIVATE LIMITED')],
      ].map(([name, vendor]) => [name, vendor.subscriptionCount, vendor.verifiedMonthlyCost, vendor.demoMonthlyCost]), [
        ['Brightline Software', 2, null, [{ currency: 'INR', amount: '33750.00' }]],
        ['Kestrel Security Systems', 1, null, [{ currency: 'INR', amount: '7500.00' }]],
        ['Lumen Analytics Inc', 1, null, [{ currency: 'INR', amount: '15000.00' }]],
        ['BROWNARC ENTERPRISES PRIVATE LIMITED', 0, null, null],
      ]);
      const rows = await trx('subscriptions').whereIn('status', ['draft', 'pending_approval']).select('id', 'vendor_id as vendorId', 'status', 'internal_notes as internalNotes');
      for (const vendor of vendors) {
        const estimates = [];
        for (const row of rows.filter(entry => entry.vendorId === vendor.id)) {
          const term = await trx('subscription_terms').where({ subscription_id: row.id }).whereRaw("TRIM(status) = 'current'").first('billing_cycle');
          const { estimate } = sourceMonthlyEstimate({ status: row.status, billingCycle: term?.billing_cycle ?? null,
            metadata: readDraftNotes(row.internalNotes).metadata });
          if (estimate) estimates.push(estimate);
        }
        assert.deepEqual(vendor.sourceMonthlyEstimate, estimates.length ? totalByCurrency(estimates) : null, vendor.vendorName);
      }
    }, { readOnly: true });
  } finally {
    await db.destroy();
  }
});
