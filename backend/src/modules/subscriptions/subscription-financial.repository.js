'use strict';
const { officialOn, officialOnly } = require('../finance/financial-data-class.js');

const { AuthError } = require('../auth/auth.service.js');
const { calculatePurchaseAmounts } = require('../finance/cost-calculation.service.js');
const { dateColumn } = require('../finance/financial-read.service.js');

// requireDocument = false also accepts an invoice with no attached file (documentId and sha256 are then null).
async function domainInvoiceEvidence(db, id, { amount, currency, invoiceId, documentId, lock = false, requireDocument = true } = {}) {
  const query = officialOnly(db('subscription_invoices as i'), 'i')
    [requireDocument ? 'join' : 'leftJoin']('subscription_documents as d', join => {
      join.on('d.invoice_id', '=', 'i.id').andOn('d.subscription_id', '=', 'i.subscription_id')
        .andOnVal('d.document_type', '=', 'invoice');
      officialOn(join, 'd');
    })
    .where('i.subscription_id', id)
    .where('i.invoice_date', '>=', '1000-01-01').where('i.invoice_date', '<=', db.raw('UTC_DATE()'))
    .whereRaw("CHAR_LENGTH(TRIM(i.invoice_number)) > 0 AND REGEXP_LIKE(i.currency, '^[A-Z]{3}$', 'c')")
    .where('i.invoice_amount', '>=', 0)
    // An invoice with its file attached is preferred over one without.
    .orderByRaw('d.id IS NULL').orderBy('i.id').orderBy('d.id')
    .first('i.id', 'i.invoice_number as number', dateColumn(db, 'i.invoice_date', 'date'),
      'i.currency', 'i.invoice_amount as amount', 'd.id as documentId', 'd.sha256');
  if (amount != null) query.where('i.invoice_amount', amount);
  if (currency != null) query.where('i.currency', currency);
  if (invoiceId != null) query.where('i.id', invoiceId);
  if (documentId != null) query.where('d.id', documentId);
  return lock ? query.forShare() : query;
}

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

module.exports = { appendFinancialPeriod, calculatePurchaseAmounts, closeOpenFinancialPeriod, currentFinancialRecord, domainInvoiceEvidence };
