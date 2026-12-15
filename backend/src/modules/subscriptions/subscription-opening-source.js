'use strict';

const { calculatePurchaseAmounts, sumMoney } = require('../finance/cost-calculation.service.js');
const { readDraftNotes } = require('./subscription-draft.validation.js');

const sourceCycles = new Map([
  ['monthly', 'monthly'], ['yearly', 'yearly'], ['2 year', 'two_year'], ['3 year', 'three_year'],
]);

const sourceFields = [
  { currency: 'INR', billingCycle: 'monthly', field: 'Monthly INR Amount' },
  { currency: 'USD', billingCycle: 'monthly', field: 'Monthly usd' },
  { currency: 'INR', billingCycle: 'yearly', field: 'Yearly INR Amount' },
  { currency: 'USD', billingCycle: 'yearly', field: 'Yearly USD Amount' },
  { currency: 'INR', billingCycle: 'two_year', field: '2year' },
  { currency: 'INR', billingCycle: 'three_year', field: '3year' },
];

function sourceRows(provenance) {
  if (Array.isArray(provenance?.workbookSources) && provenance.workbookSources.length) {
    return provenance.workbookSources;
  }
  return provenance?.workbookSource ? [provenance.workbookSource] : [];
}

const isWorkbookPurchase = provenance => sourceRows(provenance).length > 0;

function requiresImportedPurchaseApproval(subscription) {
  return isWorkbookPurchase(readDraftNotes(subscription.internalNotes).metadata.provenance);
}

function isSeatlessPurchase(category, provenance) {
  return category === 'Domain Registration' || ((category == null || category === 'Website Services')
    && provenance?.recordType === 'website_tracking' && isWorkbookPurchase(provenance));
}

function sourceAmount(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const amount = String(value).trim();
  return /^\d{1,12}(?:\.\d{1,2})?$/u.test(amount) ? amount : null;
}

function openingPurchaseSource(provenance, billingCycle) {
  const rows = sourceRows(provenance);
  if (!rows.length || !billingCycle || new Set(rows.map(row => row?.sourceKey)).size !== rows.length ||
      rows.some(row => !row?.sourceKey || typeof row.values?.Renewal !== 'string' ||
        sourceCycles.get(row.values.Renewal.trim().toLowerCase()) !== billingCycle)) return null;

  const amounts = sourceFields.flatMap(({ currency, billingCycle, field }) => {
    const values = rows.map(row => sourceAmount(row.values[field]));
    return values.every(value => value !== null) ? [{ currency, billingCycle, amount: sumMoney(values) }] : [];
  });
  // Prefer the recorded INR cycle total, with USD only when the same cycle has no complete INR total.
  const selected = amounts.find(entry => entry.billingCycle === billingCycle);
  if (!selected) return null;
  try {
    const preview = calculatePurchaseAmounts({
      pricingModel: 'fixed', purchasedQuantity: 0, billingCycle, fixedPrice: selected.amount,
    });
    return {
      ...selected, pricingModel: 'fixed', monthlyEquivalent: preview.monthly_equivalent, sourceCount: rows.length,
      alternateAmounts: amounts.filter(entry => entry.currency !== selected.currency),
    };
  } catch (error) {
    if (error.code !== 'INVALID_LICENSE_PURCHASE') throw error;
    return null;
  }
}

module.exports = { isWorkbookPurchase, requiresImportedPurchaseApproval, isSeatlessPurchase, openingPurchaseSource };
