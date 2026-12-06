'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');

const { AuthError } = require('../auth/auth.service.js');
const { calculatePurchaseAmounts } = require('../finance/cost-calculation.service.js');

// A price is usable only when exactly one saved period is currently effective.
function currentFinancialRecord(db) {
  const asOf = db.raw('UTC_DATE()');
  return officialOnly(db('subscription_financial_history as fp'), 'fp')
    .min('fp.id')
    .whereColumn('fp.subscription_term_id', 't.id')
    .where('fp.effective_from', '<=', asOf)
    .where(period => period.whereNull('fp.effective_to').orWhere('fp.effective_to', '>=', asOf))
    .where(term => term.whereNull('t.start_date').orWhere('t.start_date', '<=', asOf))
    .where(term => term.whereNull('t.end_date').orWhere('t.end_date', '>=', asOf))
    .havingRaw('COUNT(*) = 1');
}

function closeOpenFinancialPeriod(db, id, throughDate) {
  return officialOnly(db('subscription_financial_history'), 'subscription_financial_history').where({ id }).whereNull('effective_to')
    .where('effective_from', '<=', throughDate).update({ effective_to: throughDate });
}

// The caller holds the subscription lock in the transaction that closes and appends periods.
async function appendFinancialPeriod(db, subscriptionId, values) {
  const overlap = officialOnly(db('subscription_financial_history as f'), 'f')
    .join('subscription_terms as t', 't.id', 'f.subscription_term_id')
    .where('t.subscription_id', subscriptionId)
    .where(period => period.whereNull('f.effective_to').orWhere('f.effective_to', '>=', values.effective_from));
  if (values.effective_to != null) overlap.where('f.effective_from', '<=', values.effective_to);
  if (await overlap.first('f.id').forUpdate()) {
    throw new AuthError(409, 'FINANCIAL_PERIOD_OVERLAP',
      'The financial period overlaps existing history for this subscription. Review the recorded dates.');
  }
  return db('subscription_financial_history').insert(values);
}

module.exports = { appendFinancialPeriod, calculatePurchaseAmounts, closeOpenFinancialPeriod, currentFinancialRecord };
