'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { createLicenseSetupService } = require('../src/modules/licenses/license-setup.service.js');
const { revisionState } = require('../src/modules/licenses/license-capacity-revision.js');
const { draftRevision, packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');

const date = '2026-11-25';
const posted = { id: 14, subscriptionId: 4, termId: 10, effectiveFrom: '2026-11-01', effectiveTo: null,
  quantity: 12, currency: 'INR', billingCycle: 'monthly', unitPrice: '250.00', totalAmount: '3000.00',
  discountAmount: '0.00', taxPercentage: '0.0000' };
const defaultPool = { id: 9, subscriptionId: 4, licenseTypeId: 3, subscriptionStatus: 'active',
  licenseTypeStatus: 'active', poolStatus: 'active', purchasedQuantity: 12, reservedQuantity: 2 };
const type = { id: 3, code: 'FIXTURE', name: 'Fixture type', isExclusive: 1, status: 'active' };

function fixture(t, options = {}) {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const subscription = {
    id: 4, subscriptionName: 'Fixture License', vendorId: 4, vendorName: 'Fixture Vendor',
    productId: 8, productName: 'Fixture Product', productCategory: options.category ?? 'Engineering Software',
    status: options.status ?? 'active', billingCycle: 'monthly',
    updatedAt: '2026-11-25T08:00:00.000Z', savedBuhId: null, savedDivisionId: null, departmentId: null,
    internalNotes: packDraftNotes({ scopeType: 'unassigned', sourceCost: { monthlyAmount: '229.50' } },
      'Private fixture notes', { workbookSource: { sourceKey: 'fixture-private-reference' } }),
  };
  const state = {
    pool: options.existingPool === false ? null : { ...defaultPool, subscriptionStatus: subscription.status },
    records: structuredClone(options.records ?? [posted]), writes: [], queries: [], transactions: [],
  };
  const db = table => compiler(table);
  db.raw = (...args) => compiler.raw(...args);
  db.select = (...args) => compiler.select(...args);
  let readOnly;
  db.transaction = async (work, transaction) => {
    state.transactions.push(transaction);
    readOnly = transaction.readOnly === true;
    const original = { pool: structuredClone(state.pool), records: structuredClone(state.records), writes: [...state.writes] };
    try {
      return await work(db);
    } catch (error) {
      Object.assign(state, original);
      throw error;
    }
  };
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    state.queries.push({ sql, bindings });
    if (sql.startsWith('select DATE_FORMAT(UTC_DATE()')) return { value: date };
    if (sql.includes('AS activePools')) {
      const pool = subscription.status === 'active' && state.pool?.poolStatus === 'active' ? state.pool : null;
      return { activePools: pool ? 1 : 0, totalPurchased: pool?.purchasedQuantity ?? 0,
        totalAllocated: pool?.reservedQuantity ?? 0, totalAssigned: pool?.reservedQuantity ?? 0, totalAvailable: pool ? pool.purchasedQuantity - pool.reservedQuantity : 0 };
    }
    if (sql.includes('from ' + quoted('subscriptions') + ' as ' + quoted('s'))) {
      assert.match(sql, readOnly ? /product_name.*productName/u : /for update/u);
      return readOnly ? [subscription] : subscription;
    }
    if (sql.includes('from ' + quoted('subscriptions'))) return { status: subscription.status };
    if (sql.includes('from ' + quoted('products'))) return { productCategory: subscription.productCategory };
    if (sql.includes('from ' + quoted('subscription_terms') + ' as ' + quoted('t')) && sql.includes('financial_history')) {
      return state.records;
    }
    if (sql.includes('from ' + quoted('subscription_financial_history') + ' as ' + quoted('f'))) {
      assert.match(sql, /effective_to.*for update/u);
      const [subscriptionId, effectiveFrom] = bindings;
      assert.equal(subscriptionId, subscription.id);
      return state.records.find(period => period.effectiveTo == null || period.effectiveTo >= effectiveFrom);
    }
    if (sql.includes('from ' + quoted('subscription_terms'))) return { billing_cycle: subscription.billingCycle };
    if (sql.includes('from ' + quoted('license_types'))) return readOnly ? [type] : type;
    if (sql.includes('from ' + quoted('subscription_license_pools') + ' as ' + quoted('pool'))) {
      assert.match(sql, /inner join .*vendors.*inner join .*products/u);
      return readOnly ? state.pool ? [state.pool] : [] : state.pool;
    }
    if (sql.includes('from ' + quoted('subscription_license_pools'))) {
      if (sql.includes('count(')) return { total: options.poolCount ?? (state.pool ? 1 : 0) };
      if (sql.includes('for update')) return state.pool;
      return state.pool ? [{ license_type_id: state.pool.licenseTypeId }] : [];
    }
    if (sql.includes('from ' + quoted('license_allocations'))) return { highestSeat: options.highestSeat ?? 2 };
    if (sql.includes('from ' + quoted('subscription_cost_allocations'))) return options.locked ? { id: 7 } : undefined;
    if (sql.startsWith('insert into ' + quoted('subscription_license_pools'))) {
      assert.deepEqual(bindings, [3, 12, subscription.id]);
      state.writes.push('createPool');
      state.pool = { ...defaultPool, subscriptionStatus: subscription.status, reservedQuantity: 0 };
      return [state.pool.id];
    }
    if (sql.startsWith('update ' + quoted('subscription_financial_history'))) {
      assert.deepEqual(bindings, [date, posted.id]);
      state.records[0].effectiveTo = '2026-11-24';
      state.writes.push('closeFinancialPeriod');
      return 1;
    }
    if (sql.startsWith('insert into ' + quoted('subscription_financial_history'))) {
      const saved = query._single.insert;
      assert.deepEqual(saved, {
        unit_price: '250.00', discount_amount: '0.00', tax_percentage: '0.0000', tax_amount: '0.00',
        total_amount: '3750.00', monthly_equivalent: '3750.00',
        pricing_model: 'per_seat', billing_months: null, exchange_currency: null, exchange_rate: null,
        ...options.expectedAmounts,
        subscription_term_id: 10, currency: 'INR', quantity: 15, effective_from: date,
        change_reason: 'Additional confirmed seats', changed_by: 34, ...options.expectedPeriod,
      });
      state.records.push({ ...state.records[0], id: 15, quantity: saved.quantity, effectiveFrom: date,
        effectiveTo: null, totalAmount: saved.total_amount, monthlyEquivalent: saved.monthly_equivalent });
      state.writes.push('postFinancialPeriod');
      return [15];
    }
    if (sql.startsWith('update ' + quoted('subscription_license_pools'))) {
      assert.deepEqual(bindings, [15, state.pool.id]);
      if (options.failPoolUpdate) throw new Error('Fixture revision failed');
      state.pool.purchasedQuantity = 15;
      state.writes.push('updateCapacity');
      return 1;
    }
    if (sql.startsWith('insert into ' + quoted('audit_logs'))) {
      const saved = query._single.insert;
      assert.equal(saved.actor_user_id, 34);
      assert.equal(saved.module, 'licenses');
      assert.equal(saved.record_id, state.pool.id);
      assert.match(saved.action, /^(?:price_and_capacity_revised|seat_capacity_revised|price_revised)$/u);
      const before = JSON.parse(saved.previous_values);
      const after = JSON.parse(saved.new_values);
      assert.equal(before.purchasedQuantity, posted.quantity);
      assert.equal(after.purchasedQuantity, state.records.at(-1).quantity);
      state.writes.push('audit');
      return [88];
    }
    assert.fail('Unexpected query ' + sql);
  } });
  return { state, subscription, service: createLicenseSetupService(() => db) };
}

function quoted(name) {
  return String.fromCharCode(96) + name + String.fromCharCode(96);
}

function creation(subscription) {
  return { subscriptionId: subscription.id, licenseTypeId: 3, subscriptionRevision: draftRevision(subscription) };
}

function revisionBody() {
  return { revision: revisionState(defaultPool, [posted], 1, date).revision, purchasedQuantity: 15,
    effectiveFrom: date, reason: 'Additional confirmed seats', unitPrice: '250.00' };
}

test('saved pools show saved catalog data and roles see only the choices and financial fields they need', async t => {
  const { state, service } = fixture(t);
  const viewer = await service.list({ canCreate: false });
  assert.equal(viewer.pools.length, 1);
  assert.equal(viewer.pools[0].availableQuantity, 10);
  assert.deepEqual(viewer.summary, { activePools: 1, totalPurchased: 12, totalAllocated: 2, totalAvailable: 10,
    totalAssigned: 2, totalPending: 0, utilizationPercentage: 16.67, unallocatedPercentage: 83.33 });
  assert.equal(viewer.pools[0].eligibility.code, 'eligible');
  assert.equal(viewer.pools[0].confirmedFinancialPeriod, undefined);
  assert.deepEqual(viewer.subscriptions, []);
  assert.equal(viewer.candidates, undefined);
  assert.ok(!state.queries.some(({ sql }) => sql.includes('subscription_financial_history')));
  const admin = await service.list({ canCreate: true, canRevise: true });
  assert.equal(admin.pools[0].confirmedFinancialPeriod.id, posted.id);
  assert.equal(admin.pools[0].canRevise, true);
  assert.equal(admin.subscriptions[0].productName, 'Fixture Product');
  assert.equal(admin.subscriptions[0].vendorName, 'Fixture Vendor');
  assert.deepEqual(admin.subscriptions[0].existingLicenseTypeIds, [3]);
  assert.equal(admin.subscriptions[0].confirmedPurchasedQuantity, null);
  assert.doesNotMatch(JSON.stringify(admin), /Private fixture notes|fixture-private-reference|229\.50/u);
  assert.ok(state.transactions.every(options => options.readOnly === true));
});

test('new pools prefer a single confirmed quantity and reject revision conflicts and duplicate pools', async t => {
  const { state, subscription, service } = fixture(t, { existingPool: false, category: 'Equipment Rental' });
  const body = creation(subscription);
  const listing = await service.list({ canCreate: true });
  assert.equal(listing.subscriptions[0].confirmedPurchasedQuantity, 12);
  assert.equal(listing.subscriptions[0].requiresEvidenceConfirmation, false);
  await assert.rejects(service.createPool({ ...body, subscriptionRevision: 'a'.repeat(64) }), { code: 'SUBSCRIPTION_SAVE_CONFLICT' });
  await assert.rejects(service.createPool({ ...body, purchasedQuantity: 13 }), { code: 'LICENSE_POOL_CONFIRMED_QUANTITY' });
  assert.equal((await service.createPool(body)).purchasedQuantity, 12);
  await assert.rejects(service.createPool(body), { code: 'LICENSE_SETUP_DUPLICATE' });
  assert.deepEqual(state.writes, ['createPool']);
});

test('draft pool setup uses explicit purchased quantity and warning only for exceptional subscriptions', async t => {
  for (const [category, requiresEvidence] of [['Equipment Rental', true], ['Engineering Software', false]]) {
    const { service, subscription, state } = fixture(t, { existingPool: false, records: [], status: 'draft', category });
    const body = { ...creation(subscription), purchasedQuantity: 12 };
    const { subscriptions: [choice] } = await service.list({ canCreate: true });
    assert.equal(choice.requiresEvidenceConfirmation, requiresEvidence);
    await assert.rejects(service.createPool(body), {
      status: 400, code: 'INVALID_LICENSE_SETUP', message: 'Confirm the purchased quantity against the purchase records.',
    });
    assert.deepEqual(state.writes, []);
    const verified = { ...body, verified: true };
    if (requiresEvidence) {
      await assert.rejects(service.createPool(verified), { code: 'LICENSE_SETUP_EVIDENCE_REQUIRED' });
      assert.deepEqual(state.writes, []);
    }
    const pool = await service.createPool({ ...verified, ...(requiresEvidence && { contractBoundaryVerified: true }) });
    assert.equal(pool.eligibility.code, 'subscription_draft');
  }
});

test('capacity revision closes and appends a financial period and changes the pool inside the same transaction', async t => {
  const { state, service } = fixture(t);
  const result = await service.reviseCapacity('9', revisionBody(), 34);
  assert.equal(result.id, 9);
  assert.equal(result.purchasedQuantity, 15);
  assert.equal(result.availableQuantity, 13);
  assert.equal(result.financialPeriodId, 15);
  assert.equal(state.records[1].totalAmount, '3750.00');
  assert.equal(state.records[1].monthlyEquivalent, '3750.00');
  assert.deepEqual(state.writes, ['closeFinancialPeriod', 'postFinancialPeriod', 'updateCapacity', 'audit']);
  assert.deepEqual(state.records[0], { ...posted, effectiveTo: '2026-11-24' });
  assert.deepEqual(state.transactions, [{ isolationLevel: 'read committed' }]);
  assert.match(state.queries[0].sql, /subscription_license_pools.*for update/u);
  assert.match(state.queries[1].sql, /subscriptions.*for update/u);
});

test('capacity revision derives discounted pre-tax monthly cost using the saved billing cycle', async t => {
  const { state, service } = fixture(t, {
    records: [{ ...posted, billingCycle: 'yearly' }],
    expectedAmounts: { discount_amount: '100.00', tax_percentage: '18.0000', tax_amount: '657.00',
      total_amount: '4307.00', monthly_equivalent: '304.17' },
  });
  await service.reviseCapacity(9, {
    ...revisionBody(), discountAmount: '100', taxPercentage: '18', taxAmount: '0657', totalAmount: '4307.0',
    monthlyEquivalent: '304.17',
  }, 34);
  assert.equal(state.records[1].totalAmount, '4307.00');
  assert.equal(state.records[1].monthlyEquivalent, '304.17');
});

test('price-only revision appends a successor without touching pool capacity', async t => {
  const { state, service } = fixture(t, { expectedPeriod: {
    quantity: 12, unit_price: '275.00', total_amount: '3300.00', monthly_equivalent: '3300.00',
  } });
  const unchanged = { ...revisionBody(), purchasedQuantity: 12 };
  await assert.rejects(service.reviseCapacity('9', unchanged, 34), { code: 'INVALID_LICENSE_CAPACITY_REVISION' });
  assert.deepEqual(state.writes, []);
  const result = await service.reviseCapacity('9', { ...unchanged, unitPrice: '275' }, 34);
  assert.equal(result.purchasedQuantity, 12);
  assert.equal(state.records[1].monthlyEquivalent, '3300.00');
  assert.deepEqual(state.writes, ['closeFinancialPeriod', 'postFinancialPeriod', 'audit']);
});

test('capacity revision rejects mismatched or invalid amounts without closing the current period', async t => {
  const { state, service } = fixture(t);
  for (const patch of [
    { totalAmount: '1.00' }, { taxAmount: '1.00' }, { monthlyEquivalent: '1.00' },
    { discountAmount: '3750.01' }, { taxPercentage: '100.0001' }, { unitPrice: '' },
  ]) {
    await assert.rejects(service.reviseCapacity(9, { ...revisionBody(), ...patch }, 34),
      { status: 400, code: 'INVALID_LICENSE_CAPACITY_REVISION' });
    assert.deepEqual(state.records, [posted]);
    assert.deepEqual(state.writes, []);
    assert.equal(state.pool.purchasedQuantity, 12);
  }
});

test('capacity revision blocks ambiguous periods, reserved seats, locked ledger, and stale input', async t => {
  for (const options of [{ records: [] }, { poolCount: 2 }, { records: [posted, { ...posted, id: 16, effectiveFrom: '2026-12-01' }] },
    { highestSeat: 16 }, { locked: true }, { records: [{ ...posted, serviceEnd: '2026-11-24' }] }]) {
    const { service, state } = fixture(t, options);
    await assert.rejects(service.reviseCapacity(9, revisionBody(), 34), { code: 'LICENSE_CAPACITY_REVISION_BLOCKED' });
    assert.deepEqual(state.writes, []);
  }
  const { service } = fixture(t);
  await assert.rejects(service.reviseCapacity(9, { ...revisionBody(), revision: 'a'.repeat(64) }, 34),
    { code: 'LICENSE_CAPACITY_REVISION_CONFLICT' });
  await assert.rejects(service.reviseCapacity(9, { ...revisionBody(), effectiveFrom: '2026-12-01' }, 34),
    { code: 'INVALID_LICENSE_CAPACITY_REVISION' });
});

test('an unsuccessful capacity update rolls back changes to posted financial periods', async t => {
  const { state, service } = fixture(t, { failPoolUpdate: true });
  await assert.rejects(service.reviseCapacity(9, revisionBody(), 34), /Fixture revision failed/u);
  assert.deepEqual(state.records, [posted]);
  assert.equal(state.pool.purchasedQuantity, 12);
  assert.deepEqual(state.writes, []);
});
