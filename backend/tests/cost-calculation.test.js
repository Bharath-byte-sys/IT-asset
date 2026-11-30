'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  calculatePeriodMetrics, calculatePurchaseAmounts, calculateRecognitionPreview, calculateRecordedRecurringCosts,
  convertMoney, periodInputs, sumMoney,
} = require('../src/modules/finance/cost-calculation.service.js');

function purchase(billingCycle, extra) {
  return calculatePurchaseAmounts({ purchasedQuantity: 1, billingCycle, unitPrice: '120000', ...extra });
}

test('posted monthly equivalent is the discounted pre-tax purchase amount divided by the recorded billing duration', () => {
  assert.equal(purchase('yearly').monthly_equivalent, '10000.00');
  assert.equal(purchase('quarterly', { unitPrice: '30000' }).monthly_equivalent, '10000.00');
  assert.equal(purchase('half_yearly', { unitPrice: '60000' }).monthly_equivalent, '10000.00');
  assert.equal(purchase('two_year', { unitPrice: '240000' }).monthly_equivalent, '10000.00');
  assert.equal(purchase('three_year', { unitPrice: '360000' }).monthly_equivalent, '10000.00');
  assert.equal(purchase('other_multi_year', { unitPrice: '480000', billingMonths: 48 }).monthly_equivalent, '10000.00');
  assert.equal(purchase('other_multi_year').monthly_equivalent, null);
  assert.equal(purchase('one_time').monthly_equivalent, null);
  assert.deepEqual(purchase('quarterly', {
    purchasedQuantity: 3, unitPrice: '10.01', discountAmount: '0.01', taxPercentage: '18',
  }), {
    unit_price: '10.01', discount_amount: '0.01', tax_percentage: '18.0000',
    tax_amount: '5.40', total_amount: '35.42', monthly_equivalent: '10.01',
  });
  assert.throws(() => purchase('monthly', { discountAmount: '120000.01' }), { code: 'INVALID_LICENSE_PURCHASE' });
  assert.throws(() => purchase('monthly', {
    unitPrice: '999999999999.99', taxPercentage: '0.0001',
  }), { code: 'INVALID_LICENSE_PURCHASE' });
  assert.throws(() => purchase('monthly', { billingMonths: 13 }), { code: 'INVALID_LICENSE_PURCHASE' });
});

test('recorded recurring costs normalize legacy cycle totals without inventing a billing duration or tax', () => {
  const expected = { monthlyEquivalentCost: '10000.00', annualizedRecurringCost: '120000.00' };
  for (const [billingCycle, totalAmount, billingMonths] of [
    ['monthly', '10000.00'], ['quarterly', '30000.00'], ['half_yearly', '60000.00'], ['yearly', '120000.00'],
    ['two_year', '240000.00'], ['three_year', '360000.00'], ['other_multi_year', '480000.00', 48],
  ]) {
    assert.deepEqual(calculateRecordedRecurringCosts({ billingCycle, totalAmount, billingMonths }), expected);
  }
  assert.deepEqual(calculateRecordedRecurringCosts({
    billingCycle: 'quarterly', totalAmount: '35400.00', taxAmount: '5400.00', taxPercentage: '18.0000',
  }), expected);
  assert.deepEqual(calculateRecordedRecurringCosts({
    billingCycle: 'yearly', totalAmount: '240000.00', monthlyEquivalent: '10000.00',
  }), expected);
  assert.deepEqual(calculateRecordedRecurringCosts({ billingCycle: 'monthly', totalAmount: '0.00' }),
    { monthlyEquivalentCost: '0.00', annualizedRecurringCost: '0.00' });
  for (const period of [
    { billingCycle: 'one_time', monthlyEquivalent: '10000.00' },
    { billingCycle: 'other_multi_year', totalAmount: '480000.00' },
    { billingCycle: 'other_multi_year', totalAmount: '480000.00', billingMonths: 12 },
    { billingCycle: null, totalAmount: '10000.00' },
    { billingCycle: 'monthly', totalAmount: '10000.00', taxPercentage: '18.0000' },
    { billingCycle: 'monthly', totalAmount: '10000.00', taxAmount: '15000.00' },
    { billingCycle: 'monthly', totalAmount: '-10000.00' },
    { billingCycle: 'monthly', totalAmount: '10000.00', monthlyEquivalent: '-10000.00' },
  ]) assert.equal(calculateRecordedRecurringCosts(period), null);
});

test('fixed pricing uses the full charge independently of seats and does not assign seat cost', () => {
  const fixed = purchase('monthly', { purchasedQuantity: 0, pricingModel: 'fixed', fixedPrice: '100.00', unitPrice: undefined });
  assert.equal(fixed.total_amount, '100.00');
  assert.equal(fixed.monthly_equivalent, '100.00');
  assert.equal(purchase('monthly', { purchasedQuantity: 0 }).total_amount, '0.00');
  const input = { billingCycle: 'monthly', pricingModel: 'fixed', purchasedQuantity: 30, allocatedQuantity: 18,
    availableQuantity: 12, monthlyEquivalent: '100.00', totalAmount: '100.00' };
  const metrics = calculatePeriodMetrics(input);
  assert.equal(metrics.annualizedRecurringCost, '1200.00');
  assert.equal(metrics.monthlyCostPerSeat, null);
  assert.equal(metrics.allocatedLicenseCost, null);
  assert.equal(metrics.unusedLicenseCost, null);
  const oneTime = calculatePeriodMetrics({ ...input, billingCycle: 'one_time' });
  assert.equal(oneTime.contractualRecurringCost, null);
  assert.equal(oneTime.oneTimeAmount, '100.00');
  assert.equal(oneTime.monthlyEquivalentCost, null);
  assert.equal(oneTime.annualizedRecurringCost, null);
});

test('seat financials use exact purchased, allocated and available counts', () => {
  const input = { billingCycle: 'monthly', pricingModel: 'per_seat', purchasedQuantity: 30, allocatedQuantity: 18,
    availableQuantity: 12, monthlyEquivalent: '12000.00', totalAmount: '12000.00' };
  assert.deepEqual(calculatePeriodMetrics(input), {
    contractualRecurringCost: '12000.00', oneTimeAmount: null, monthlyEquivalentCost: '12000.00',
    annualizedRecurringCost: '144000.00', monthlyCostPerSeat: '400.00',
    allocatedLicenseCost: '7200.00', unusedLicenseCost: '4800.00',
  });
  assert.equal(calculatePeriodMetrics({ ...input, purchasedQuantity: 0 }).monthlyCostPerSeat, null);
  assert.equal(calculatePeriodMetrics({ ...input, monthlyEquivalent: '0.00' }).unusedLicenseCost, '0.00');
  const repeating = calculatePeriodMetrics({ ...input, purchasedQuantity: 3, allocatedQuantity: 2,
    availableQuantity: 1, monthlyEquivalent: '1.00' });
  assert.equal(repeating.monthlyCostPerSeat, '0.33');
  assert.equal(repeating.allocatedLicenseCost, '0.67');
});

test('exchange conversion requires an exact recorded positive quote and preserves source precision', () => {
  assert.deepEqual(periodInputs({ billingCycle: 'other_multi_year', billingMonths: 48, currency: 'USD',
    exchangeCurrency: 'inr', exchangeRate: '83.1258' }), {
    pricing_model: 'per_seat', billing_months: 48, exchange_currency: 'INR', exchange_rate: '83.125800000000',
  });
  assert.equal(convertMoney('100.20', '83.125800000000'), '8329.21');
  assert.equal(convertMoney('-1.01', '0.500000000000'), '-0.51');
  assert.equal(convertMoney('100.00', null), null);
  assert.equal(sumMoney(['0.10', '0.20', '-0.03']), '0.27');
  for (const input of [{ exchangeRate: '1.2' }, { exchangeCurrency: 'INR' },
    { exchangeCurrency: 'USD', exchangeRate: '1' }, { exchangeCurrency: 'INR', exchangeRate: '0' }]) {
    assert.throws(() => periodInputs({ billingCycle: 'monthly', currency: 'USD', ...input }),
      { code: 'INVALID_LICENSE_PURCHASE' });
  }
  assert.throws(() => periodInputs({ billingCycle: 'other_multi_year', currency: 'INR' }),
    { code: 'INVALID_LICENSE_PURCHASE' });
});

test('explicit calendar-day preview clips service dates and computes mid-month changes separately by currency', () => {
  const settings = { month: '2026-11', method: 'calendar_days' };
  const periods = [
    { currency: 'INR', monthlyEquivalent: '12000.00', effectiveFrom: '2026-10-01',
      effectiveTo: '2026-11-15', serviceStart: '2026-11-10' },
    { currency: 'INR', monthlyEquivalent: '18000.00', effectiveFrom: '2026-11-16',
      effectiveTo: '2026-11-25', serviceEnd: '2026-11-20' },
    { currency: 'USD', monthlyEquivalent: '100.00', effectiveFrom: '2026-11-26',
      effectiveTo: '2026-11-29' },
    { currency: 'USD', monthlyEquivalent: null, effectiveFrom: '2026-11-30' },
  ];
  assert.deepEqual(calculateRecognitionPreview(periods, settings), {
    ...settings, calendarDays: 30, unrecognizedPeriodCount: 1,
    amounts: [{ currency: 'INR', amount: '5400.00' }, { currency: 'USD', amount: '13.33' }],
  });
  assert.throws(() => calculateRecognitionPreview(periods, { ...settings, method: 'unsupported' }), TypeError);
  assert.throws(() => calculateRecognitionPreview([periods[0], periods[0]], settings), /overlap/i);
  const february = calculateRecognitionPreview([{ currency: 'INR', monthlyEquivalent: '2900',
    effectiveFrom: '2028-02-29' }], { month: '2028-02', method: 'calendar_days' });
  assert.deepEqual(february.amounts, [{ currency: 'INR', amount: '100.00' }]);
});
