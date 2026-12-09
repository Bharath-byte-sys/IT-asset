'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { draftRevision, packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const { activateDemoLicensePurchase, activateOriginalDemoLicensePurchase, createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');

const { openingPurchaseSource } = require('../src/modules/subscriptions/subscription-opening-source.js');
const { purchaseReadiness } = require('../src/modules/subscriptions/purchase-readiness.js');

const today = '2026-11-26';
const demoFields = {
  planName: 'Confirmed plan', billingCycle: 'quarterly', effectiveFrom: today, renewalDate: '2027-02-26',
  purchasedQuantity: 3, licenseTypeId: 8, currency: 'inr',
};
const fixtureSubscription = {
  id: 4, updatedAt: '2026-11-23T08:00:00.000Z', subscriptionName: 'Approved purchase fixture',
  internalNotes: packDraftNotes({ scopeType: 'organization', sourceCost: null }), vendorId: 2, productId: 3,
  savedBuhId: null, savedDivisionId: null, departmentId: null, subscriptionReferenceId: null,
  ownerId: 5, responsibleManagerId: 6,
};

function fixture(t, options = {}) {
  const builder = knex({ client: 'mysql2' });
  t.after(() => builder.destroy());
  const usesDemoTerm = options.demo || options.subscription?.subscriptionReferenceId?.startsWith('DEMO-LICENSE-ORIGINAL-');
  const term = usesDemoTerm || options.term === null ? options.term
    : { id: 10, billing_cycle: 'quarterly', startDate: today, billingStartDate: today, ...options.term };
  const policy = Object.hasOwn(options, 'policy') ? options.policy : { mode: 'disabled' };
  const subscription = {
    ...fixtureSubscription, subscriptionReferenceId: options.demo ? 'DEMO-LICENSE-FIXTURE' : null,
    ...options.subscription,
  };
  const state = { status: options.status ?? 'draft', writes: [] };
  const auditEntries = [];
  const tx = table => builder(table);
  tx.isTransaction = true;
  tx.select = (...args) => builder.select(...args);
  tx.raw = (...args) => builder.raw(...args);
  const database = {
    async transaction(operation, settings = { isolationLevel: 'read committed' }) {
      assert.deepEqual(settings, options.preview ? { readOnly: true } : { isolationLevel: 'read committed' });
      const saved = structuredClone(state);
      try {
        return await operation(tx);
      } catch (error) {
        Object.assign(state, saved);
        throw error;
      }
    },
  };
  builder.client.runner = query => ({ async run() {
    const { method, sql, bindings } = query.toSQL();
    if (sql === 'SELECT DATABASE() AS name') return [[{ name: options.databaseName ?? 'it_asset_management' }]];
    if (sql.startsWith('select DATE_FORMAT(UTC_DATE()')) return { value: today };
    if (sql.includes('from `subscriptions` as `s`')) {
      if (sql.includes(' AS isDemo ')) return { isDemo: false };
      if (options.preview) assert.doesNotMatch(sql, /for update/u);
      else assert.match(sql, /for update$/u);
      return { ...subscription, status: state.status };
    }
    if (sql.includes('from `products`')) {
      assert.deepEqual(bindings, [subscription.productId, subscription.vendorId, 'active', 'active', 1]);
      return options.inactiveCatalog ? undefined : { name: options.category ?? 'Engineering Software' };
    }
    if (sql.includes('from `subscription_terms`')) {
      if (options.preview) assert.doesNotMatch(sql, /for update/u);
      else assert.match(sql, /for update$/u);
      return options.preview && term ? { billingCycle: term.billing_cycle } : term;
    }
    if (sql.includes('from `app_settings`')) {
      if (options.preview) assert.doesNotMatch(sql, /for update/u);
      else assert.match(sql, /for update$/u);
      assert.deepEqual(bindings, ['purchase_approval', 1]);
      return policy && { setting_value: { basis: 'contract_total', ...policy }, revision: 1 };
    }
    if (sql.includes('approval_decision_makers')) return options.approvers ?? [{ id: 8 }];
    if (sql.includes('from `users`')) {
      return options.ineligibleManager ? undefined : { id: 6, displayName: 'Fixture Manager' };
    }
    if (sql.includes('from `employees`')) {
      return options.ineligibleOwner ? undefined : { full_name: 'Fixture Owner' };
    }
    if (sql.includes('from `subscription_financial_history`')) return options.postedFinance;
    if (sql.includes('from `subscription_cost_allocation_rules`')) return options.costRules;
    if (/from `(?:approval_requests|subscription_(?:invoices|renewals|cost_allocations))`/u.test(sql)) return undefined;
    if (sql.includes('from `license_types`')) {
      assert.match(sql, /(?:for share|lock in share mode)$/u);
      assert.deepEqual(bindings, [8, 'active', 1]);
      return { code: options.typeCode ?? (options.demo ? 'DEMO-NAMED-SEAT' : 'CONFIGURED-NAMED-SEAT') };
    }
    if (sql.includes('from `subscription_license_pools`')) return options.pools ?? [];
    if (sql.startsWith('insert into `subscription_terms`')) {
      state.writes.push(['createTerm', bindings]);
      return [10];
    }
    if (sql.startsWith('update `subscription_terms`')) {
      state.writes.push(['updateTerm', bindings]);
      return 1;
    }
    if (sql.startsWith('insert into `subscription_financial_history`')) {
      state.writes.push(['postFinancialPeriod', bindings]);
      return [20];
    }
    if (sql.startsWith('insert into `subscription_license_pools`')) {
      state.writes.push(['createPool', bindings]);
      return [30];
    }
    if (sql.startsWith('insert into `audit_logs`')) {
      auditEntries.push({ sql, bindings });
      return [40];
    }
    if (sql.startsWith('update `subscriptions`')) {
      assert.equal(method, 'update');
      assert.deepEqual(bindings.slice(-2), [subscription.id, state.status]);
      const nextStatus = bindings[0];
      if (nextStatus === 'active' && options.failFinalUpdate) throw new Error('Fixture status update failed');
      state.status = nextStatus;
      state.writes.push(['updateStatus', bindings]);
      return 1;
    }
    assert.fail('Unexpected query ' + sql);
  } });
  const body = {
    ...demoFields, verified: true, unitPrice: '10.01', discountAmount: '0.01', taxPercentage: '18',
    reason: 'Verified contract', revision: draftRevision({ ...subscription, billingCycle: term?.billing_cycle ?? null }),
  };
  return { body, database, state, auditEntries, service: createSubscriptionPurchaseService(() => database) };
}

test('opening suggestions reuse exact same-cycle workbook values and keep alternate currency separate', () => {
  const row = (sourceKey, values) => ({ sourceKey, values });
  const source = { workbookSources: [
    row('ROW-1', { Renewal: '2 Year', '2year': 21107.92, 'Yearly INR Amount': 10553.96, 'Monthly usd': 9.15 }),
  ] };
  assert.deepEqual(openingPurchaseSource(source, 'two_year'), {
    currency: 'INR', billingCycle: 'two_year', amount: '21107.92', pricingModel: 'fixed', monthlyEquivalent: '879.50', sourceCount: 1,
    alternateAmounts: [{ currency: 'USD', billingCycle: 'monthly', amount: '9.15' }],
  });
  assert.deepEqual(openingPurchaseSource({ workbookSources: [
    row('ROW-2', { Renewal: 'Monthly', 'Monthly INR Amount': 0, 'Monthly usd': 4.50 }),
    row('ROW-3', { Renewal: 'Monthly', 'Monthly INR Amount': 349, 'Monthly usd': 21.32 }),
  ] }, 'monthly'), {
    currency: 'INR', billingCycle: 'monthly', amount: '349.00', pricingModel: 'fixed', monthlyEquivalent: '349.00', sourceCount: 2,
    alternateAmounts: [{ currency: 'USD', billingCycle: 'monthly', amount: '25.82' }],
  });
  assert.equal(openingPurchaseSource(source, 'monthly'), null);
  assert.equal(openingPurchaseSource({ workbookSources: [source.workbookSources[0], source.workbookSources[0]] }, 'two_year'), null);
  assert.equal(openingPurchaseSource({ workbookSources: [row('ROW-4', { 'Monthly usd': 1 })] }, null), null);
});

test('opening preview reuses exact calculation without dates, license fields or writes and rejects stale revisions', async t => {
  const { body, service, state } = fixture(t, { preview: true });
  const input = { revision: body.revision, pricingModel: 'fixed', currency: 'inr', billingCycle: 'three_year', fixedPrice: '10319.10' };
  assert.deepEqual(await service.preview(4, input), {
    currency: 'INR', totalAmount: '10319.10', monthlyEquivalent: '286.64', discountAmount: '0.00', taxAmount: '0.00',
  });
  await assert.rejects(service.preview(4, { ...input, revision: '0'.repeat(64) }), { code: 'LICENSE_PURCHASE_CONFLICT' });
  await assert.rejects(async () => service.preview(4, { ...input, pricingModel: 'per_seat', fixedPrice: undefined, unitPrice: '70' }),
    { code: 'INVALID_LICENSE_PURCHASE' });
  assert.equal(state.status, 'draft');
  assert.deepEqual(state.writes, []);
});

test('imported fixed-price websites require approval without inventing an entitlement', async t => {
  const internalNotes = packDraftNotes({ scopeType: 'organization', sourceCost: null }, null, {
    recordType: 'website_tracking', workbookSources: [{ sourceKey: 'ROW-1', values: { Renewal: 'Yearly' } }],
  });
  const { body, service, state } = fixture(t, { category: 'Website Services', subscription: { internalNotes } });
  const fixed = { ...body, licenseTypeId: null, purchasedQuantity: 0, pricingModel: 'fixed',
    unitPrice: undefined, fixedPrice: '120.00' };
  await assert.rejects(service.activate(4, fixed, 7), { code: 'PURCHASE_APPROVAL_REQUIRED' });
  assert.equal(state.status, 'draft');
  assert.deepEqual(state.writes, []);
});

test('opening purchase posts derived financial amounts and a matching pool before activating atomically', async t => {
  const { body, service, state, auditEntries } = fixture(t);
  const result = await service.activate('4', body, '7', { ipAddress: '127.0.0.1' });
  assert.deepEqual(result, { subscriptionId: 4, status: 'active', termId: 10, financialPeriodId: 20, poolId: 30, purchasedQuantity: 3 });
  assert.deepEqual(state.writes, [
    ['updateTerm', ['Confirmed plan', 'quarterly', today, today, '2027-02-26', 10]],
    ['postFinancialPeriod', [null, 'Verified contract', 7, 'INR', '0.01', today, null, null, '10.01', 'per_seat', 3, 10, '5.40', '18.0000', '35.42', '10.01']],
    ['createPool', [8, 3, 4]],
    ['updateStatus', ['pending_approval', 4, 'draft']],
    ['updateStatus', ['active', 'seat_based', 4, 'pending_approval']],
  ]);
  assert.equal(auditEntries.length, 1);
  assert.ok(auditEntries[0].bindings.includes('opening_purchase_activated'));
  assert.ok(auditEntries[0].bindings.includes('127.0.0.1'));
  assert.ok(auditEntries[0].bindings.includes('Verified contract'));
  await assert.rejects(service.activate('4', body, '7'), { code: 'LICENSE_PURCHASE_CONFLICT' });
  assert.equal(state.writes.length, 5);
});

test('a configured approval rule blocks Admin opening purchase before any record is written', async t => {
  for (const policy of [
    { mode: 'always_required' },
    { mode: 'threshold', thresholdAmount: '35.41', currency: 'INR' },
    { mode: 'threshold', thresholdAmount: '99.00', currency: 'EUR' },
  ]) {
    const { body, service, state, auditEntries } = fixture(t, { policy });
    const code = policy.currency === 'EUR' ? 'APPROVAL_CURRENCY_MISMATCH' : 'PURCHASE_APPROVAL_REQUIRED';
    await assert.rejects(service.activate(4, body, 7), { status: 409, code });
    assert.deepEqual(state.writes, []);
    assert.deepEqual(auditEntries, []);
  }
  const { body, service } = fixture(t, { policy: { mode: 'threshold', thresholdAmount: '35.42', currency: 'INR' } });
  assert.equal((await service.activate(4, body, 7)).status, 'active');
});

test('opening purchase fails closed on missing configuration, contacts, scope and saved dates', async t => {
  const cases = [
    [{ policy: null }, { code: 'APPROVAL_POLICY_UNCONFIGURED' }],
    [{ policy: { mode: 'threshold', currency: 'INR', thresholdAmount: '100.00' }, approvers: [] },
      { code: 'APPROVAL_AUTHORITY_UNCONFIGURED' }],
    [{ term: null }, /Save the subscription start date and billing start date/u],
    [{ term: { billingStartDate: null } }, /Save the subscription start date and billing start date/u],
    [{ subscription: { internalNotes: null } }, /Select an active organizational scope/u],
    [{ subscription: { ownerId: null } }, /Select an active subscription owner/u],
    [{ ineligibleOwner: true }, /Select an active subscription owner/u],
    [{ subscription: { responsibleManagerId: null } }, /Select an active responsible IT Manager/u],
    [{ ineligibleManager: true }, /responsible IT Manager with subscription access/u],
  ];
  for (const [options, expected] of cases) {
    const { body, service, state, auditEntries } = fixture(t, options);
    await assert.rejects(service.activate(4, body, 7), expected);
    assert.deepEqual(state, { status: 'draft', writes: [] });
    assert.deepEqual(auditEntries, []);
  }
});

test('seatless domain activation requires a verified invoice and does not permit seats', async t => {
  const domain = fixture(t, { category: 'Domain Registration', term: { endDate: '2027-02-26', renewalDate: '2027-02-26' } });
  const fixed = { ...domain.body, purchasedQuantity: 0, licenseTypeId: null, pricingModel: 'fixed',
    unitPrice: undefined, fixedPrice: '120.00', discountAmount: '0', taxPercentage: '0' };
  await assert.rejects(domain.service.activate(4, domain.body, 7), { status: 409, code: 'LICENSE_PURCHASE_CONFLICT' });
  assert.deepEqual(domain.state.writes, []);
  await assert.rejects(domain.service.activate(4, fixed, 7), /invoice/iu);
  assert.deepEqual(domain.state.writes, []);

  const regular = fixture(t);
  await assert.rejects(regular.service.activate(4, fixed, 7), { status: 409, code: 'LICENSE_PURCHASE_CONFLICT' });
  assert.deepEqual(regular.state.writes, []);
});

test('fixed purchase stores its recorded duration and exchange quote and skips default seat attribution', async t => {
  const { body, service, state } = fixture(t);
  await service.activate('4', { ...body, unitPrice: undefined, pricingModel: 'fixed', fixedPrice: '480000',
    billingCycle: 'other_multi_year', billingMonths: 48, renewalDate: '2030-11-26', currency: 'USD',
    exchangeCurrency: 'INR', exchangeRate: '83.1258', discountAmount: '0', taxPercentage: '0',
  }, '7');
  assert.deepEqual(state.writes[1], ['postFinancialPeriod', [48, 'Verified contract', 7, 'USD', '0.00', today,
    'INR', '83.125800000000', '10000.00', 'fixed', 3, 10, '0.00', '0.0000', '480000.00', '480000.00']]);
  assert.deepEqual(state.writes[4], ['updateStatus', ['active', 4, 'pending_approval']]);
});

test('initial purchase can reuse its saved term and exact pool while preserving term dates', async t => {
  const term = { id: 11, billing_cycle: 'monthly', startDate: '2026-11-01', billingStartDate: '2026-11-05', endDate: '2027-03-01' };
  const pools = [{ id: 32, license_type_id: 8, purchased_quantity: 3, status: 'active' }];
  const { body, service, state } = fixture(t, { term, pools });
  const result = await service.activate(4, body, 7);
  assert.equal(result.termId, 11);
  assert.equal(result.poolId, 32);
  assert.deepEqual(state.writes[0], ['updateTerm', ['Confirmed plan', 'quarterly', '2026-11-01', '2026-11-05', '2027-02-26', 11]]);
  assert.ok(!state.writes.some(([action]) => action === 'createPool'));
});

test('activation leaves existing history and pending approvals in place', async t => {
  for (const options of [
    { status: 'pending_approval' },
    { inactiveCatalog: true },
    { postedFinance: { id: 2 } },
    { pools: [{ id: 30, license_type_id: 8, purchased_quantity: 1, status: 'active' }] },
    { term: { id: 11, billing_cycle: 'monthly', endDate: '2027-01-01' } },
  ]) {
    const { body, service, state } = fixture(t, options);
    await assert.rejects(service.activate(4, body, 7), { code: 'LICENSE_PURCHASE_CONFLICT' });
    assert.deepEqual(state.writes, []);
  }
  const { body, service, state } = fixture(t);
  await assert.rejects(service.activate(4, { ...body, revision: 'a'.repeat(64) }, 7), { code: 'LICENSE_PURCHASE_CONFLICT' });
  assert.deepEqual(state.writes, []);
});

test('opening purchase enforces the saved plan ceiling before posting', async t => {
  const { body, service, state } = fixture(t, { term: { id: 10, billing_cycle: 'quarterly', maximumAllowedUsers: 2 } });
  await assert.rejects(service.activate('4', body, '5'), error =>
    error.code === 'INVALID_LICENSE_PURCHASE' && /maximum allowed users/u.test(error.message));
  assert.deepEqual(state.writes, []);
});

test('failed final activation rolls back the opening term, ledger and pool', async t => {
  const { body, service, state } = fixture(t, { failFinalUpdate: true });
  await assert.rejects(service.activate(4, body, 7), /Fixture status update failed/u);
  assert.deepEqual(state, { status: 'draft', writes: [] });
});

test('opening financial inputs reject unconfirmed, imprecise, overflowing and fabricated purchase fields', async t => {
  const { service, body, state } = fixture(t);
  for (const change of [
    { verified: false }, { unitPrice: '10.001' }, { unitPrice: 10 }, { taxPercentage: '101' },
    { unitPrice: '999999999999.99' }, { discountAmount: '100' }, { totalAmount: '999' },
    { isDemoLicense: true }, { changedBy: null }, { effectiveFrom: '2026-11-31' }, { renewalDate: '' },
  ]) {
    await assert.rejects(service.activate(4, { ...body, ...change }, 7), { code: 'INVALID_LICENSE_PURCHASE' });
  }
  assert.deepEqual(state.writes, []);
});

test('system demo activation requires the persisted marker and posts only zero amounts with no human actor', async t => {
  const normal = fixture(t);
  const demo = fixture(t, { demo: true });
  const normalWithDemoType = fixture(t, { typeCode: 'demo-named-seat' });
  const demoWithNormalType = fixture(t, { demo: true, typeCode: 'CONFIGURED-NAMED-SEAT' });
  assert.throws(() => activateDemoLicensePurchase(normal.database, 4, demoFields), /requires a database transaction/u);
  await assert.rejects(normal.database.transaction(tx => activateDemoLicensePurchase(tx, 4, demoFields)),
    { code: 'LICENSE_PURCHASE_CONFLICT' });
  await assert.rejects(demo.service.activate(4, demo.body, 7), { code: 'LICENSE_PURCHASE_CONFLICT' });
  await assert.rejects(normalWithDemoType.service.activate(4, normalWithDemoType.body, 7), { code: 'LICENSE_PURCHASE_CONFLICT' });
  await assert.rejects(demoWithNormalType.database.transaction(tx => activateDemoLicensePurchase(tx, 4, demoFields)),
    { code: 'LICENSE_PURCHASE_CONFLICT' });

  const result = await demo.database.transaction(tx => activateDemoLicensePurchase(tx, 4, demoFields));
  assert.equal(result.status, 'active');
  assert.deepEqual(demo.state.writes[1], ['postFinancialPeriod', [
    'DEMO / NOT REAL PROCUREMENT - license entitlement activation (zero cost)', null, 'INR', '0.00', today, '0.00',
    3, 10, '0.00', '0.0000', '0.00', '0.00',
  ]]);
});

const environment = { NODE_ENV: 'development', DB_NAME: 'it_asset_management', DB_HOST: '127.0.0.1' };
const original = { id: 49, vendorId: 8, productId: 16, subscriptionReferenceId: 'DEMO-LICENSE-ORIGINAL-49' };
const originalOptions = { subscription: original, typeCode: 'DEMO-NAMED-SEAT' };

test('original demo activation keeps complete saved terms and attribution while using the same activation transition', async t => {
  const term = {
    id: 11, plan_name: 'Saved genuine plan', billing_cycle: 'monthly',
    startDate: '2026-11-01', billingStartDate: '2026-11-05', renewalDate: '2027-01-01', endDate: '2027-03-01',
  };
  const { database, state } = fixture(t, { ...originalOptions, term });
  const result = await database.transaction(tx => activateOriginalDemoLicensePurchase(tx, 49, demoFields, environment));
  assert.deepEqual(result, { subscriptionId: 49, status: 'active', termId: 11, financialPeriodId: 20, poolId: 30, purchasedQuantity: 3 });
  assert.deepEqual(state.writes, [
    ['postFinancialPeriod', ['DEMO / NOT REAL PROCUREMENT - license entitlement activation (zero cost)', null,
      'INR', '0.00', today, '0.00', 3, 11, '0.00', '0.0000', '0.00', '0.00']],
    ['createPool', [8, 3, 49]],
    ['updateStatus', ['pending_approval', 49, 'draft']],
    ['updateStatus', ['active', 49, 'pending_approval']],
  ]);
});

test('original demo activation fills only missing term fields or creates the missing term', async t => {
  const partial = fixture(t, { ...originalOptions, term: { id: 11, billing_cycle: 'monthly', billingStartDate: '2026-11-05' } });
  await partial.database.transaction(tx => activateOriginalDemoLicensePurchase(tx, 49, demoFields, environment));
  assert.deepEqual(partial.state.writes[0], ['updateTerm', ['Confirmed plan', today, demoFields.renewalDate, 11]]);

  const withoutTerm = fixture(t, {
    ...originalOptions, subscription: { id: 46, vendorId: 19, productId: 13, subscriptionReferenceId: 'DEMO-LICENSE-ORIGINAL-46' },
  });
  await withoutTerm.database.transaction(tx => activateOriginalDemoLicensePurchase(tx, 46, demoFields, environment));
  assert.deepEqual(withoutTerm.state.writes[0], ['createTerm', [
    demoFields.billingCycle, today, 'Confirmed plan', demoFields.renewalDate, today, 46,
  ]]);
});

test('original demo activation refuses unrelated records, genuine finance and changes to saved term boundaries', async t => {
  for (const options of [
    { subscription: { ...original, subscriptionReferenceId: null } },
    { subscription: { ...original, vendorId: 2 } },
    { databaseName: 'it_asset_management_demo' },
    { postedFinance: { id: 1 } },
    { costRules: { id: 1 } },
    { term: { id: 11, billing_cycle: 'monthly', startDate: '2026-12-01' } },
  ]) {
    const { database, state } = fixture(t, { ...originalOptions, ...options });
    await assert.rejects(database.transaction(tx => activateOriginalDemoLicensePurchase(tx, 49, demoFields, environment)),
      { code: 'LICENSE_PURCHASE_CONFLICT' });
    assert.deepEqual(state.writes, []);
  }
  const { body, service, database, state } = fixture(t, originalOptions);
  await assert.rejects(database.transaction(tx => activateOriginalDemoLicensePurchase(tx, 4, demoFields, environment)),
    { code: 'LICENSE_PURCHASE_CONFLICT' });
  await assert.rejects(database.transaction(tx => activateOriginalDemoLicensePurchase(tx, 49, demoFields,
    { ...environment, NODE_ENV: 'production' })), { code: 'LICENSE_PURCHASE_CONFLICT' });
  await assert.rejects(service.activate(49, body, 7), { code: 'LICENSE_PURCHASE_CONFLICT' });
  await assert.rejects(database.transaction(tx => activateDemoLicensePurchase(tx, 49, demoFields)),
    { code: 'LICENSE_PURCHASE_CONFLICT' });
  assert.deepEqual(state.writes, []);
});

test('ordinary purchase submission readiness excludes the later decision, supporting documents and invoice', () => {
  const draft = { status: 'draft', ownerEmployeeId: 5, responsibleManagerUserId: 6, scopeType: 'organization',
    planName: 'Confirmed plan', billingCycle: 'quarterly', startDate: today, billingStartDate: today, renewalDate: '2027-02-26',
    purchaseDraft: { currency: 'INR', unitPrice: '100', verified: true, licenseTypeId: 8, purchasedQuantity: 3 } };
  const policy = { policyState: 'configured', policyMode: 'always_required' };
  const readiness = purchaseReadiness(draft, policy);
  assert.deepEqual(readiness.submission, { complete: 13, total: 13, missing: 0 });
  assert.deepEqual(readiness.items.filter(item => !item.done).map(item => [item.key, item.stage]),
    [['documents', 'recordkeeping'], ['invoice', 'recordkeeping'], ['approval', 'decision']]);

  const estimate = purchaseReadiness({ ...draft, purchaseDraft: null, sourceMonthlyEstimate: '100' }, policy);
  assert.equal(estimate.submission.missing, 4);
  assert.equal(estimate.items.find(item => item.key === 'price').done, false);
  const pending = purchaseReadiness({ ...draft, status: 'pending_approval', purchaseDraft: null }, {
    ...policy, approvalStatus: 'pending', submittedPurchase: { currency: 'INR', snapshot: { licenseTypeId: 8, purchasedQuantity: 3 } },
  });
  assert.equal(pending.submission.missing, 0);
  assert.equal(pending.items.find(item => item.key === 'approval').done, false);
});

test('domain submission still requires an actual recorded invoice and matching evidence', () => {
  const draft = { status: 'draft', ownerEmployeeId: 5, responsibleManagerUserId: 6, scopeType: 'organization',
    billingCycle: 'one_time', startDate: today, endDate: '2027-02-26', seatlessPurchase: true,
    purchaseDraft: { currency: 'INR', fixedPrice: '100', verified: true } };
  const policy = { domain: true, policyState: 'configured', policyMode: 'always_required' };
  const missing = purchaseReadiness(draft, policy);
  assert.equal(missing.submission.missing, 2);
  assert.deepEqual(missing.items.filter(item => item.stage === 'submission' && !item.done).map(item => item.key),
    ['documents', 'invoice']);
  assert.equal(purchaseReadiness(draft, { ...policy, invoiceCount: 1, invoiceEvidence: { number: 'fixture' } }).submission.missing, 0);
});
