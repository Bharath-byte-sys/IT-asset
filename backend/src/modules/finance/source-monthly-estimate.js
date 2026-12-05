'use strict';

const { calculatePurchaseAmounts, decimalText, readMoney, roundDivide, sumMoney } = require('./cost-calculation.service.js');

// Source Monthly Estimates are unverified workbook figures kept on Draft and Pending approval subscriptions.
// They never feed official reporting; verified costs come only from posted financial history.
const estimateStatuses = new Set(['draft', 'pending_approval']);
const currencyPattern = /^[A-Z]{3}$/u;
const moneyPattern = /^\d{1,13}(?:\.\d{1,2})?$/u;

const cycleAliases = new Map([
  ['monthly', 'monthly'], ['quarterly', 'quarterly'], ['yearly', 'yearly'], ['annual', 'yearly'], ['annually', 'yearly'],
  ['2 year', 'two_year'], ['2 years', 'two_year'], ['two_year', 'two_year'],
  ['3 year', 'three_year'], ['3 years', 'three_year'], ['three_year', 'three_year'],
  ['one_time', 'one_time'], ['one time', 'one_time'], ['two year', 'two_year'], ['three year', 'three_year'],
]);

// Monthly equivalent of one source amount: the recorded cycle total divided by the months it covers.
// Quarterly amounts have no workbook column, so they divide a recorded quarterly total only when one exists.
const cycleColumns = {
  INR: {
    monthly: [['Monthly INR Amount', 1n]], quarterly: [['Quarterly INR Amount', 3n]], yearly: [['Yearly INR Amount', 12n]],
    two_year: [['2year', 24n]], three_year: [['3year', 36n]],
  },
  USD: {
    monthly: [['Monthly usd', 1n]], quarterly: [['Quarterly usd', 3n]], yearly: [['Yearly USD Amount', 12n]],
  },
};

function cycleOf(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return cycleAliases.get(key) ?? cycleAliases.get(key.replace(/[\s_-]+/gu, ' ')) ?? null;
}

function cents(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) value = value.toFixed(2);
  if (typeof value !== 'string' || !moneyPattern.test(value.trim())) return null;
  return readMoney(value.trim());
}

function savedEstimate(sourceCost) {
  if (!sourceCost || typeof sourceCost !== 'object') return null;
  const currency = typeof sourceCost.currency === 'string' ? sourceCost.currency.trim().toUpperCase() : '';
  const amount = cents(sourceCost.monthlyAmount);
  if (!currencyPattern.test(currency) || amount == null) return null;
  const estimate = { currency, amount: decimalText(amount) };
  const equivalentCurrency = typeof sourceCost.equivalentCurrency === 'string' ? sourceCost.equivalentCurrency.trim().toUpperCase() : '';
  const equivalentAmount = cents(sourceCost.equivalentAmount);
  if (currencyPattern.test(equivalentCurrency) && equivalentCurrency !== currency && equivalentAmount != null) {
    estimate.equivalentCurrency = equivalentCurrency;
    estimate.equivalentAmount = decimalText(equivalentAmount);
  }
  return estimate;
}

// One workbook row's monthly amount in the estimate currency, or null when its cycle has no recorded total.
function rowMonthly(values, currency, fallbackCycle) {
  const cycle = cycleOf(values?.Renewal) ?? fallbackCycle;
  const columns = cycleColumns[currency]?.[cycle];
  if (!columns) return null;
  for (const [column, months] of columns) {
    const amount = cents(values[column]);
    if (amount != null) return roundDivide(amount, months);
  }
  return null;
}

// Monthly amount of the price saved on a Draft: the discounted pre-tax cycle price over the cycle's months.
function draftPriceEstimate(draft, billingCycle) {
  if (!draft || typeof draft !== 'object' || !currencyPattern.test(draft.currency ?? '')) return null;
  const fixed = draft.pricingModel === 'fixed';
  if (fixed ? draft.fixedPrice == null : draft.unitPrice == null) return null;
  try {
    const { monthly_equivalent: amount } = calculatePurchaseAmounts({
      pricingModel: fixed ? 'fixed' : 'per_seat', billingCycle, billingMonths: draft.billingMonths == null ? undefined : Number(draft.billingMonths),
      purchasedQuantity: fixed ? 0 : draft.purchasedQuantity, ...(fixed ? { fixedPrice: draft.fixedPrice } : { unitPrice: draft.unitPrice }),
      discountAmount: draft.discountAmount, taxPercentage: draft.taxPercentage,
    });
    return amount == null ? null
      : { currency: draft.currency, amount, basis: 'draft_price', verified: draft.verified === true, sourceRowCount: 0 };
  } catch {
    return null;
  }
}

/**
 * Classifies one subscription's monthly cost without inventing amounts.
 * Returns { estimate, reason }: reason is null when the estimate is usable, otherwise why it is unavailable.
 */
function sourceMonthlyEstimate({ status, billingCycle, metadata, hasVerifiedCost = false, isDemo = false }) {
  if (isDemo) return { estimate: null, reason: 'demo' };
  if (hasVerifiedCost) return { estimate: null, reason: 'verified' };
  if (!estimateStatuses.has(status)) return { estimate: null, reason: 'not_estimated_status' };
  const cycle = cycleOf(billingCycle);
  if (cycle === 'one_time') return { estimate: null, reason: 'one_time' };
  // A price saved on the Draft (Edit Draft > proposed purchase) is the subscription's own figure and wins over the workbook.
  const proposed = draftPriceEstimate(metadata?.purchaseDraft, billingCycle);
  if (proposed) return { estimate: proposed, reason: null };
  const estimate = savedEstimate(metadata?.sourceCost);
  if (!estimate) return { estimate: null, reason: 'missing' };

  // Workbook-backed estimates must agree with their saved source rows; entered amounts stand as saved.
  const sources = metadata?.provenance?.workbookSources;
  const rows = Array.isArray(sources) ? sources.filter(entry => entry?.values && typeof entry.values === 'object') : [];
  if (rows.length) {
    const monthly = rows.map(entry => rowMonthly(entry.values, estimate.currency, cycle));
    if (monthly.some(amount => amount == null)) return { estimate: null, reason: 'ambiguous' };
    const recomputed = monthly.reduce((sum, amount) => sum + amount, 0n);
    // Each row may round by one cent depending on which equivalent total it was divided from.
    const difference = recomputed - readMoney(estimate.amount);
    if ((difference < 0n ? -difference : difference) > BigInt(rows.length)) return { estimate: null, reason: 'ambiguous' };
  }
  return { estimate: { ...estimate, basis: rows.length ? 'workbook' : 'entered', sourceRowCount: rows.length }, reason: null };
}

// Totals estimates per currency. Equivalent amounts are conversions of the same cost and are never added.
function totalByCurrency(estimates) {
  const byCurrency = new Map();
  for (const { currency, amount } of estimates) {
    byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), amount]);
  }
  return [...byCurrency.keys()].sort().map(currency => ({ currency, amount: sumMoney(byCurrency.get(currency)) }));
}

module.exports = { estimateStatuses, sourceMonthlyEstimate, totalByCurrency };
