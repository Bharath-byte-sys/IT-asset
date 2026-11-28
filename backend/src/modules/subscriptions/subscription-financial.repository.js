'use strict';

const { calculatePurchaseAmounts } = require('../finance/cost-calculation.service.js');

// A price is usable only when exactly one saved period is currently effective.
function currentFinancialRecord(db) {
  const asOf = db.raw('UTC_DATE()');
  return db('subscription_financial_history as fp')
    .min('fp.id')
    .whereColumn('fp.subscription_term_id', 't.id')
    .where('fp.effective_from', '<=', asOf)
    .where(period => period.whereNull('fp.effective_to').orWhere('fp.effective_to', '>=', asOf))
    .where(term => term.whereNull('t.start_date').orWhere('t.start_date', '<=', asOf))
    .where(term => term.whereNull('t.end_date').orWhere('t.end_date', '>=', asOf))
    .havingRaw('COUNT(*) = 1');
}

function closeOpenFinancialPeriod(db, id, throughDate) {
  return db('subscription_financial_history').where({ id }).whereNull('effective_to')
    .where('effective_from', '<=', throughDate).update({ effective_to: throughDate });
}

module.exports = { calculatePurchaseAmounts, closeOpenFinancialPeriod, currentFinancialRecord };
