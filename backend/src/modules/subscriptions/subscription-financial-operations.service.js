'use strict';
const { officialOnly, sampleColumn } = require('../finance/financial-data-class.js');

const { createHash } = require('node:crypto');
const { getDatabase } = require('../../config/database.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { calculatePurchaseAmounts, decimalText, readMoney, readPurchaseDate } = require('../finance/cost-calculation.service.js');
const { dateColumn, demoWorkflowCondition } = require('../finance/financial-read.service.js');
const { readSubscriptionId } = require('./subscription-draft.validation.js');

const invoiceStatuses = new Set(['active', 'suspended', 'expired', 'cancelled']);
const adjustmentModels = ['per_seat', 'fixed'];
const correctionPostingBlocker = 'Official correction approval and posting are unavailable. Finance must approve the correction policy and posting authority, and the correction approval workflow must be enabled.';

function invalid(message) {
  return new AuthError(400, 'INVALID_SUBSCRIPTION_FINANCE', message);
}

function invalidFields(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(field => !fields.includes(field))) {
    throw invalid('Use the supported subscription financial fields.');
  }
}

function text(value, maximum, label, optional = false) {
  if (optional && (value == null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > maximum
    || /[\x00-\x1f\x7f]/u.test(value)) {
    throw invalid('Enter a valid ' + label + '.');
  }
  return value.trim();
}

function amount(value) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/u.test(value)) {
    throw invalid('Enter an invoice amount with up to two decimal places.');
  }
  return decimalText(readMoney(value));
}

function readDate(value, label) {
  try {
    return readPurchaseDate(value, label);
  } catch (error) {
    if (error.code !== 'INVALID_LICENSE_PURCHASE') throw error;
    throw invalid(error.message);
  }
}

function readInvoice(body) {
  invalidFields(body, ['invoiceNumber', 'invoiceDate', 'currency', 'amount', 'paymentMethod', 'paymentDueDate']);
  const invoiceDate = readDate(body.invoiceDate, 'invoice date');
  const paymentDueDate = body.paymentDueDate == null || body.paymentDueDate === ''
    ? null : readDate(body.paymentDueDate, 'payment due date');
  if (paymentDueDate && paymentDueDate < invoiceDate) throw invalid('Payment cannot be due before the invoice date.');
  const currency = text(body.currency, 3, 'invoice currency').toUpperCase();
  if (!/^[A-Z]{3}$/u.test(currency)) throw invalid('Enter a three-letter invoice currency.');
  return {
    invoice_number: text(body.invoiceNumber, 100, 'invoice number'),
    invoice_date: invoiceDate, currency, invoice_amount: amount(body.amount),
    payment_method: text(body.paymentMethod, 100, 'payment method', true),
    payment_due_date: paymentDueDate, payment_status: 'unpaid',
  };
}

function readPayment(body) {
  invalidFields(body, ['paidOn', 'paymentReference']);
  return {
    paidOn: readDate(body.paidOn, 'payment date'),
    paymentReference: text(body.paymentReference, 255, 'payment reference'),
  };
}

function readAdjustment(body) {
  invalidFields(body, ['originalPeriodId', 'documentId', 'effectiveDate', 'reason', 'quantity',
    'unitPrice', 'fixedPrice', 'discountAmount', 'taxPercentage']);
  const documentId = String(body.documentId);
  if (!['string', 'number'].includes(typeof body.documentId)
    || !/^[1-9]\d{0,15}$/u.test(documentId) || !Number.isSafeInteger(Number(documentId))) {
    throw invalid('Select a supporting document.');
  }
  if (!['string', 'number'].includes(typeof body.originalPeriodId)) throw invalid('Select an original financial period.');
  if (!Number.isInteger(body.quantity) || body.quantity < 0 || body.quantity > 2147483647) {
    throw invalid('Enter a valid corrected quantity.');
  }
  return {
    originalPeriodId: readSubscriptionId(body.originalPeriodId), documentId,
    effectiveDate: readDate(body.effectiveDate, 'adjustment effective date'),
    reason: body.reason == null || (typeof body.reason === 'string' && !body.reason.trim())
      ? 'No reason given' : text(body.reason, 255, 'adjustment reason'),
    pricing: { purchasedQuantity: body.quantity, unitPrice: body.unitPrice, fixedPrice: body.fixedPrice,
      discountAmount: body.discountAmount, taxPercentage: body.taxPercentage },
  };
}

async function subscription(db, id, lock = false) {
  const query = db('subscriptions as s').where('s.id', id)
    .leftJoin('products as p', 'p.id', 's.product_id')
    .leftJoin('product_categories as pc', 'pc.id', 'p.category_id')
    .first('s.status', 'pc.category_name as category', db.raw('?? AS isDemo', [demoWorkflowCondition(db)]));
  const row = await (lock ? query.forUpdate() : query);
  if (!row) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  return row;
}

function canRecordDraftDomainInvoice(row) {
  return !Number(row.isDemo) && row.status === 'draft' && row.category === 'Domain Registration';
}

function eligible(row) {
  return !Number(row.isDemo) && invoiceStatuses.has(row.status);
}

function recordingBlocker(row, allowed, permissionMessage) {
  if (!allowed) return permissionMessage;
  if (Number(row.isDemo)) return 'Demo subscriptions are ineligible for financial recording.';
  if (row.status === 'draft') return 'Complete the opening purchase and any required approval before recording financial transactions.';
  if (row.status === 'pending_approval') return 'The pending purchase needs an approval decision before financial transactions can be recorded.';
  if (row.status === 'archived') return 'Archived subscriptions retain read access to their financial records.';
  return eligible(row) ? null : 'The current subscription status prevents financial recording.';
}

async function adjustmentRecordingBlocker(db, id, row, allowed) {
  const blocker = recordingBlocker(row, allowed, 'An authorized administrator can record a pending financial adjustment.');
  if (blocker) return blocker;
  const period = await officialOnly(db('subscription_financial_history as f'), 'f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
    .where('t.subscription_id', id).whereIn('f.pricing_model', adjustmentModels).first('f.id');
  return period ? null : 'Record a verified purchase or revision before proposing a correction to its financial period.';
}

function assertCommercialWrite(row) {
  if (!eligible(row)) throw new AuthError(409, 'SUBSCRIPTION_FINANCE_NOT_WRITABLE',
    'This subscription is not eligible for recording invoice transactions.');
}

function invoiceRows(db, subscriptionId) {
  return officialOnly(db('subscription_invoices as i'), 'i').where('i.subscription_id', subscriptionId);
}

function invoiceFields(db) {
  return ['i.id', 'i.invoice_number as invoiceNumber', dateColumn(db, 'i.invoice_date', 'invoiceDate'),
    'i.currency', 'i.invoice_amount as amount', 'i.payment_method as paymentMethod',
    dateColumn(db, 'i.payment_due_date', 'paymentDueDate'), 'i.payment_status as paymentStatus',
    'i.payment_reference as paymentReference', 'i.paid_at as paidAt', 'i.created_at as createdAt', 'i.updated_at as updatedAt'];
}

async function invoice(db, subscriptionId, id) {
  const row = await invoiceRows(db, subscriptionId).where('i.id', id).first(...invoiceFields(db));
  if (!row) throw new AuthError(404, 'INVOICE_NOT_FOUND', 'The invoice could not be found.');
  return row;
}

async function today(db) {
  const [{ day }] = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS day"));
  return day;
}

function paymentAudit(row) {
  const { paymentReference, ...details } = row;
  return { ...details, hasPaymentReference: Boolean(paymentReference) };
}

// Display names for the linked records come from left joins so a missing employee link never hides an adjustment.
function adjustmentRows(db, subscriptionId) {
  return db('subscription_financial_adjustments as a').where('a.subscription_id', subscriptionId)
    .leftJoin('users as u', 'u.id', 'a.created_by')
    .leftJoin('employees as e', 'e.id', 'u.employee_id')
    .leftJoin('subscription_documents as d', 'd.id', 'a.document_id')
    .leftJoin('subscription_financial_history as f', 'f.id', 'a.original_period_id')
    .select('a.id', 'a.original_period_id as originalPeriodId', 'a.document_id as documentId',
      dateColumn(db, 'a.effective_date', 'effectiveDate'), 'a.reason', 'a.original_values as originalValues',
      'a.corrected_values as correctedValues', 'a.status', 'a.created_by as createdBy', 'a.created_at as createdAt',
      'e.full_name as createdByName', 'd.original_filename as documentFilename',
      dateColumn(db, 'f.effective_from', 'originalPeriodFrom'), sampleColumn(db, 'a'));
}

function adjustmentView(row) {
  const readJson = value => typeof value === 'string' ? JSON.parse(value) : value;
  return { ...row, id: String(row.id), documentId: String(row.documentId),
    createdByName: row.createdByName ?? null, documentFilename: row.documentFilename ?? null,
    originalPeriodFrom: row.originalPeriodFrom ?? null,
    originalValues: readJson(row.originalValues), correctedValues: readJson(row.correctedValues), isSample: Boolean(Number(row.isSample)) };
}

async function originalPeriod(db, subscriptionId, id) {
  const row = await officialOnly(db('subscription_financial_history as f'), 'f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
    .where({ 't.subscription_id': subscriptionId, 'f.id': id })
    .first('f.currency', 'f.quantity', 'f.pricing_model as pricingModel', 'f.billing_months as billingMonths',
      't.billing_cycle as billingCycle', 'f.unit_price as unitPrice', 'f.discount_amount as discountAmount',
      'f.tax_percentage as taxPercentage', 'f.tax_amount as taxAmount', 'f.total_amount as totalAmount',
      'f.monthly_equivalent as monthlyEquivalent', 'f.exchange_currency as exchangeCurrency',
      'f.exchange_rate as exchangeRate', dateColumn(db, 'f.effective_from', 'effectiveFrom'),
      dateColumn(db, 'f.effective_to', 'effectiveTo'));
  if (!row) throw new AuthError(404, 'FINANCIAL_PERIOD_NOT_FOUND', 'The financial period could not be found.');
  if (!adjustmentModels.includes(row.pricingModel)) {
    throw new AuthError(409, 'FINANCIAL_PERIOD_PRICING_UNKNOWN', 'A supported recorded price model is required for an adjustment.');
  }
  return row;
}

function correctedPeriod(original, pricing) {
  const { currency, billingCycle, billingMonths, pricingModel, exchangeCurrency, exchangeRate } = original;
  const calculated = calculatePurchaseAmounts({ ...pricing, billingCycle, billingMonths, pricingModel,
    discountAmount: pricing.discountAmount ?? original.discountAmount,
    taxPercentage: pricing.taxPercentage ?? original.taxPercentage,
  });
  return { currency, exchangeCurrency, exchangeRate, billingCycle, billingMonths, pricingModel, quantity: pricing.purchasedQuantity,
    unitPrice: calculated.unit_price, discountAmount: calculated.discount_amount, taxPercentage: calculated.tax_percentage,
    taxAmount: calculated.tax_amount, totalAmount: calculated.total_amount, monthlyEquivalent: calculated.monthly_equivalent };
}

function createSubscriptionFinancialOperations(getDb = getDatabase) {
  return {
    listInvoices(rawId, canWrite) {
      const id = readSubscriptionId(rawId);
      return getDb().transaction(async db => {
        const row = await subscription(db, id);
        const blocker = recordingBlocker(row, canWrite, 'A staff member authorized to update this subscription can record invoices and payments.');
        const evidence = canWrite && canRecordDraftDomainInvoice(row);
        return {
          items: await invoiceRows(db, id).select(...invoiceFields(db)).orderBy('i.invoice_date', 'desc').orderBy('i.id', 'desc'),
          actions: { record: evidence || !blocker, pay: !blocker },
          recordingBlocker: evidence ? null : blocker,
          ...(evidence && { draftEvidence: true }),
        };
      }, { readOnly: true });
    },
    recordInvoice(rawId, body, actor, ipAddress) {
      const id = readSubscriptionId(rawId);
      const details = readInvoice(body);
      return getDb().transaction(async db => {
        const row = await subscription(db, id, true);
        if (!canRecordDraftDomainInvoice(row)) assertCommercialWrite(row);
        if (details.invoice_date > await today(db)) throw invalid('Invoice date cannot be in the future.');
        // The subscription lock serializes same-contract entry and checks both legacy and new invoices.
        if (await invoiceRows(db, id).whereRaw('TRIM(??) = ?', ['i.invoice_number', details.invoice_number]).first('i.id')) {
          throw new AuthError(409, 'INVOICE_DUPLICATE', 'This subscription already has an invoice with this number.');
        }
        const [invoiceId] = await db('subscription_invoices').insert({ subscription_id: id, ...details });
        const item = await invoice(db, id, invoiceId);
        await writeAuditEvent(db, { actorUserId: actor.id, module: 'subscriptions', action: 'invoice_recorded',
          recordId: invoiceId, newValues: { subscriptionId: id, ...paymentAudit(item) }, ipAddress });
        return item;
      });
    },
    markPaid(rawId, rawInvoiceId, body, actor, ipAddress) {
      const id = readSubscriptionId(rawId);
      const invoiceId = readSubscriptionId(rawInvoiceId);
      const { paidOn, paymentReference } = readPayment(body);
      return getDb().transaction(async db => {
        assertCommercialWrite(await subscription(db, id, true));
        const previous = await invoice(db, id, invoiceId);
        if (previous.paymentStatus === 'paid' && previous.paymentReference === paymentReference
          && new Date(previous.paidAt).toISOString().slice(0, 10) === paidOn) return previous;
        if (previous.paymentStatus != null && previous.paymentStatus !== 'unpaid') {
          throw new AuthError(409, 'INVOICE_PAYMENT_LOCKED', 'This invoice payment status cannot be changed.');
        }
        if (previous.paymentReference && previous.paymentReference !== paymentReference) {
          throw new AuthError(409, 'INVOICE_PAYMENT_REFERENCE_EXISTS', 'Use the payment reference already recorded for this invoice.');
        }
        if (paidOn > await today(db) || (previous.invoiceDate && paidOn < previous.invoiceDate)) {
          throw invalid('Payment date must be on or after the invoice date and no later than today.');
        }
        await invoiceRows(db, id).where('i.id', invoiceId).update({
          payment_status: 'paid', paid_at: paidOn + ' 00:00:00.000', payment_reference: paymentReference,
        });
        const item = await invoice(db, id, invoiceId);
        await writeAuditEvent(db, { actorUserId: actor.id, module: 'subscriptions', action: 'invoice_paid',
          recordId: invoiceId, previousValues: { subscriptionId: id, ...paymentAudit(previous) },
          newValues: { subscriptionId: id, ...paymentAudit(item) }, ipAddress });
        return item;
      });
    },
    listAdjustments(rawId, canRecord) {
      const id = readSubscriptionId(rawId);
      return getDb().transaction(async db => {
        const row = await subscription(db, id);
        const blocker = await adjustmentRecordingBlocker(db, id, row, canRecord);
        return {
          items: (await adjustmentRows(db, id).orderBy('a.effective_date', 'desc').orderBy('a.id', 'desc')).map(adjustmentView),
          actions: { record: !blocker, post: false },
          recordingBlocker: blocker,
          postingBlocker: correctionPostingBlocker,
        };
      }, { readOnly: true });
    },
    recordAdjustment(rawId, body, actor, ipAddress) {
      const id = readSubscriptionId(rawId);
      const input = readAdjustment(body);
      return getDb().transaction(async db => {
        const row = await subscription(db, id, true);
        if (!eligible(row)) {
          throw new AuthError(409, 'SUBSCRIPTION_ADJUSTMENT_UNAVAILABLE', 'This subscription is not eligible for an adjustment.');
        }
        const original = await originalPeriod(db, id, input.originalPeriodId);
        if (input.effectiveDate < original.effectiveFrom) throw invalid('Use a date on or after the original financial period starts.');
        const document = await officialOnly(db('subscription_documents'), 'subscription_documents').where({
          id: input.documentId, subscription_id: id, document_type: 'financial_adjustment',
          financial_history_id: input.originalPeriodId,
        }).first('id');
        if (!document) throw new AuthError(404, 'ADJUSTMENT_DOCUMENT_NOT_FOUND',
          'Select an adjustment document linked to this financial period.');
        const corrected = correctedPeriod(original, input.pricing);
        const { quantity, unitPrice, discountAmount, taxPercentage } = corrected;
        if (quantity === original.quantity && unitPrice === original.unitPrice
          && discountAmount === (original.discountAmount ?? '0.00') && taxPercentage === (original.taxPercentage ?? '0.0000')) {
          throw invalid('Enter a financial correction before recording the adjustment.');
        }
        const fingerprint = createHash('sha256').update(JSON.stringify([
          input.originalPeriodId, input.documentId, input.effectiveDate, input.reason, corrected,
        ])).digest('hex');
        const repeated = await adjustmentRows(db, id).where('a.request_fingerprint', fingerprint).first();
        if (repeated) return adjustmentView(repeated);
        const [adjustmentId] = await db('subscription_financial_adjustments').insert({
          subscription_id: id, original_period_id: input.originalPeriodId, document_id: input.documentId,
          effective_date: input.effectiveDate, reason: input.reason, original_values: JSON.stringify(original),
          corrected_values: JSON.stringify(corrected), request_fingerprint: fingerprint,
          created_by: actor.id,
        });
        const item = adjustmentView(await adjustmentRows(db, id).where('a.id', adjustmentId).first());
        // The audit record keeps its original shape; display names are not audited facts.
        const { createdByName: _name, documentFilename: _file, originalPeriodFrom: _from, ...audited } = item;
        await writeAuditEvent(db, { actorUserId: actor.id, module: 'subscriptions', action: 'financial_adjustment_created',
          recordId: adjustmentId, previousValues: original, newValues: { subscriptionId: id, ...audited },
          remarks: input.reason, ipAddress });
        return item;
      });
    },
  };
}

module.exports = { createSubscriptionFinancialOperations };
