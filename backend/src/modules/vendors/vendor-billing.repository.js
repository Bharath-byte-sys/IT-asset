'use strict';

const { decimalText, readMoney } = require('../finance/cost-calculation.service.js');
const { calculateVendorBilling } = require('./vendor-billing.js');

async function currentVendorBilling(db, vendorId) {
  const query = db('vendor_billing_periods').whereNotNull('open_vendor_id')
    .select('vendor_id as vendorId', 'billing_cycle as billingCycle', 'currency', 'amount');
  if (vendorId !== undefined) query.where('open_vendor_id', vendorId);
  return (await query).map(row => ({ ...row, ...calculateVendorBilling(row.billingCycle, row.amount) }));
}

// The caller holds the vendor row lock through the financial and audit writes.
async function saveVendorBilling(db, vendorId, details, actorUserId = null) {
  const history = () => db('vendor_billing_periods').where('vendor_id', vendorId);
  const dateFormat = '%Y-%m-%d %H:%i:%s.%f';
  const latest = await history().orderBy('effective_from', 'desc').first('id', 'billing_cycle as billingCycle', 'currency', 'amount',
    db.raw('DATE_FORMAT(effective_from, ?) AS effectiveFrom', [dateFormat]),
    db.raw('DATE_FORMAT(effective_to, ?) AS effectiveTo', [dateFormat]));
  const current = latest?.effectiveTo === null ? latest : null;
  const amount = details === null ? null : decimalText(readMoney(details.amount));
  if (details === null && !current) return;
  if (current && details && current.billingCycle === details.billingCycle && current.currency === details.currency && current.amount === amount) return;

  const [[{ effectiveAt }]] = await db.raw(`
    SELECT DATE_FORMAT(GREATEST(UTC_TIMESTAMP(6),
      TIMESTAMPADD(MICROSECOND, ?, COALESCE(CAST(? AS DATETIME(6)), UTC_TIMESTAMP(6)))), ?) AS effectiveAt
  `, [current ? 1 : 0, latest?.effectiveTo ?? latest?.effectiveFrom ?? null, dateFormat]);
  if (current) await history().where('id', current.id).update({ effective_to: effectiveAt });
  if (details) await db('vendor_billing_periods').insert({
    vendor_id: vendorId, billing_cycle: details.billingCycle, currency: details.currency,
    amount, effective_from: effectiveAt, changed_by: actorUserId,
  });
}

module.exports = { currentVendorBilling, saveVendorBilling };
