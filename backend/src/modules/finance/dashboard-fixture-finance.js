'use strict';
const { officialOnly } = require('./financial-data-class.js');

const {
  dashboardFinanceFixtureEnabled, fixtureFinancialReason, fixtureMonth, fixturePresets,
} = require('../../config/dashboard-finance-fixture.js');

function verifiedDashboardFixturePeriods(db) {
  return officialOnly(db('subscription_financial_history as fp'), 'fp')
    .join('subscription_terms as ft', 'ft.id', 'fp.subscription_term_id')
    .join('subscriptions as fs', 'fs.id', 'ft.subscription_id')
    .join('products as fprod', join => join.on('fprod.id', 'fs.product_id').andOn('fprod.vendor_id', 'fs.vendor_id'))
    .where({ 'fp.currency': 'INR', 'fp.pricing_model': 'per_seat', 'fp.effective_from': fixtureMonth + '-01' })
    .whereRaw("fp.total_amount = fp.monthly_equivalent * CASE WHEN ft.billing_cycle = 'yearly' THEN 12 ELSE 1 END")
    .whereRaw('CAST(?? AS BINARY) LIKE ?', ['fp.change_reason', fixtureFinancialReason + '%'])
    .where(group => {
      for (const preset of fixturePresets) {
        group.orWhere({
          'fs.id': preset.id, 'fs.vendor_id': preset.vendorId, 'fs.product_id': preset.productId,
          'fprod.product_name': preset.productName, 'fp.quantity': preset.purchasedQuantity,
          'ft.billing_cycle': preset.billingCycle, 'fp.monthly_equivalent': preset.defaultMonthlyCost,
        });
      }
    });
}

async function hasDashboardFixturePrice(db, subscriptionId) {
  if (!fixturePresets.some(({ id }) => id === subscriptionId) || !await dashboardFinanceFixtureEnabled(db)) return false;
  return Boolean(await verifiedDashboardFixturePeriods(db).where('fs.id', subscriptionId).first('fp.id'));
}

module.exports = { verifiedDashboardFixturePeriods, hasDashboardFixturePrice };
