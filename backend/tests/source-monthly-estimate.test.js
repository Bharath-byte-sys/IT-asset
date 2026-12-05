'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sourceMonthlyEstimate, totalByCurrency } = require('../src/modules/finance/source-monthly-estimate.js');

const row = values => ({ sourceKey: 'ROW-' + Math.random().toString(36).slice(2, 8), values });
const draft = (sourceCost, rows, billingCycle = 'monthly', status = 'draft') => ({
  status, billingCycle, metadata: { sourceCost, provenance: rows ? { workbookSources: rows } : undefined },
});

test('source estimates divide each recorded cycle total by the months it covers', () => {
  const cases = [
    ['monthly', { 'Monthly INR Amount': 1416, Renewal: 'Monthly' }, 'INR', '1416.00'],
    ['quarterly', { 'Quarterly INR Amount': 4500, Renewal: 'Quarterly' }, 'INR', '1500.00'],
    ['yearly', { 'Yearly INR Amount': 899, Renewal: 'Yearly' }, 'INR', '74.92'],
    ['two_year', { '2year': 21107.92, 'Yearly INR Amount': 10553.96, Renewal: '2 Year' }, 'INR', '879.50'],
    ['three_year', { '3year': 10319.1, 'Yearly INR Amount': 3439.7, Renewal: '3 Year' }, 'INR', '286.64'],
    ['monthly', { 'Monthly usd': 1503, Renewal: 'Monthly' }, 'USD', '1503.00'],
  ];
  for (const [cycle, values, currency, amount] of cases) {
    const { estimate, reason } = sourceMonthlyEstimate(draft({ currency, monthlyAmount: amount }, [row(values)], cycle));
    assert.equal(reason, null, cycle);
    assert.equal(estimate.amount, amount, cycle);
    assert.equal(estimate.basis, 'workbook');
  }
});

test('account-level seat rows are summed once and never multiplied by a seat count again', () => {
  const rows = Array.from({ length: 10 }, () => row({ 'Monthly usd': 21.32, Renewal: 'Monthly' }));
  const { estimate } = sourceMonthlyEstimate(draft({ currency: 'USD', monthlyAmount: '213.20' }, rows));
  assert.deepEqual(estimate, { currency: 'USD', amount: '213.20', basis: 'workbook', sourceRowCount: 10 });
  // A saved total that multiplied the rows by a seat count again no longer matches its source and is withheld.
  assert.deepEqual(sourceMonthlyEstimate(draft({ currency: 'USD', monthlyAmount: '2132.00' }, rows)),
    { estimate: null, reason: 'ambiguous' });
});

test('missing, ambiguous, one-time, verified and sample costs are never estimated', () => {
  const yearly = [row({ 'Yearly INR Amount': 173873 })];
  assert.equal(sourceMonthlyEstimate(draft(null, yearly, null)).reason, 'missing');
  assert.equal(sourceMonthlyEstimate(draft({ currency: 'INR', monthlyAmount: '100.00' }, [row({ Renewal: 'Yearly' })], 'yearly')).reason, 'ambiguous');
  assert.equal(sourceMonthlyEstimate(draft({ currency: 'INR', monthlyAmount: '100.00' }, null, 'one_time')).reason, 'one_time');
  assert.equal(sourceMonthlyEstimate({ ...draft({ currency: 'INR', monthlyAmount: '1.00' }), hasVerifiedCost: true }).reason, 'verified');
  assert.equal(sourceMonthlyEstimate({ ...draft({ currency: 'INR', monthlyAmount: '1.00' }), isDemo: true }).reason, 'demo');
  assert.equal(sourceMonthlyEstimate(draft({ currency: 'INR', monthlyAmount: '1.00' }, null, 'monthly', 'active')).reason, 'not_estimated_status');
  assert.equal(sourceMonthlyEstimate(draft({ currency: 'INR', monthlyAmount: 'abc' })).reason, 'missing');
});

test('entered source amounts stand as saved and keep their display-only equivalent', () => {
  const { estimate } = sourceMonthlyEstimate(draft({ currency: 'inr', monthlyAmount: '849.5', equivalentCurrency: 'USD', equivalentAmount: '10.5' },
    null, 'yearly', 'pending_approval'));
  assert.deepEqual(estimate, { currency: 'INR', amount: '849.50', equivalentCurrency: 'USD', equivalentAmount: '10.50', basis: 'entered', sourceRowCount: 0 });
});

test('vendor totals keep currencies apart and never add equivalent conversions', () => {
  const estimates = [
    { currency: 'INR', amount: '74.92', equivalentCurrency: 'USD', equivalentAmount: '0.78' },
    { currency: 'USD', amount: '21.32' },
    { currency: 'INR', amount: '996.00', equivalentCurrency: 'USD', equivalentAmount: '10.38' },
  ];
  assert.deepEqual(totalByCurrency(estimates), [{ currency: 'INR', amount: '1070.92' }, { currency: 'USD', amount: '21.32' }]);
});

test('a price saved on the Draft is used as its monthly amount, still marked unverified', () => {
  const metadata = {
    sourceCost: { currency: 'INR', monthlyAmount: '74.92' },
    provenance: { workbookSources: [{ sourceKey: 'R1', values: { Renewal: 'Yearly', 'Yearly INR Amount': 899 } }] },
    purchaseDraft: { pricingModel: 'fixed', fixedPrice: '1200.00', currency: 'INR', sourceMode: 'manual', verified: false },
  };
  assert.deepEqual(sourceMonthlyEstimate({ status: 'draft', billingCycle: 'yearly', metadata }).estimate,
    { currency: 'INR', amount: '100.00', basis: 'draft_price', verified: false, sourceRowCount: 0 });
  const perSeat = { purchaseDraft: { pricingModel: 'per_seat', unitPrice: '15.00', purchasedQuantity: '4', discountAmount: '6.00',
    taxPercentage: '18', currency: 'USD' } };
  assert.equal(sourceMonthlyEstimate({ status: 'draft', billingCycle: 'quarterly', metadata: perSeat }).estimate.amount, '18.00');
  // Active subscriptions use posted history only, and an unusable saved price falls back to the workbook.
  assert.equal(sourceMonthlyEstimate({ status: 'active', billingCycle: 'yearly', metadata }).estimate, null);
  const broken = { ...metadata, purchaseDraft: { pricingModel: 'fixed', currency: 'INR' } };
  assert.equal(sourceMonthlyEstimate({ status: 'draft', billingCycle: 'yearly', metadata: broken }).estimate.amount, '74.92');
});
