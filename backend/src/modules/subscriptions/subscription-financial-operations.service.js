'use strict';

const { createHash } = require('node:crypto');
const { getDatabase } = require('../../config/database.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { calculatePurchaseAmounts, decimalText, readMoney, readPurchaseDate } = require('../finance/cost-calculation.service.js');
const { dateColumn, demoCondition } = require('../finance/financial-read.service.js');
const { readSubscriptionId } = require('./subscription-draft.validation.js');

const invoiceStatuses = new Set(['active', 'suspended', 'expired', 'cancelled']);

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
    reason: text(body.reason, 255, 'adjustment reason'),
    pricing: { purchasedQuantity: body.quantity, unitPrice: body.unitPrice, fixedPrice: body.fixedPrice,
      discountAmount: body.discountAmount, taxPercentage: body.taxPercentage },
  };
}

async function subscription(db, id, lock = false) {
  const query = db('subscriptions as s').where('s.id', id)
    .first('s.status', db.raw('?? AS isDemo', [demoCondition(db)]));
  const row = await (lock ? query.forUpdate() : query);
  if (!row) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  return row;
}

function eligible(row) {
  return !Number(row.isDemo) && invoiceStatuses.has(row.status);
}

function assertCommercialWrite(row) {
  if (!eligible(row)) throw new AuthError(409, 'SUBSCRIPTION_FINANCE_NOT_WRITABLE',
    'This subscription is not eligible for recording invoice transactions.');
}

function invoiceRows(db, subscriptionId) {
  return db('subscription_invoices as i').where('i.subscription_id', subscriptionId);
}

function invoiceFields(db) {
  return ['i.id', 'i.invoice_number as invoiceNumber', dateColumn(db, 'i.invoice_date', 'invoiceDate'),
    'i.currency', 'i.invoice_amount as amount', 'i.payment_method as paymentMethod',
    dateColumn(db, 'i.payment_due_date', 'paymentDueDate'), 'i.payment_status as paymentStatus',
    'i.payment_reference as paymentReference', 'i.paid_at as paidAt'];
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

function adjustmentRows(db, subscriptionId) {
  return db('subscription_financial_adjustments').where('subscription_id', subscriptionId)
    .select('id', 'original_period_id as originalPeriodId', 'document_id as documentId',
      dateColumn(db, 'effective_date', 'effectiveDate'), 'reason', 'original_values as originalValues',
      'corrected_values as correctedValues', 'status', 'created_by as createdBy', 'created_at as createdAt');
}

function adjustmentView(row) {
  const readJson = value => typeof value === 'string' ? JSON.parse(value) : value;
  return { ...row, id: String(row.id), documentId: String(row.documentId),
    originalValues: readJson(row.originalValues), correctedValues: readJson(row.correctedValues) };
}

async function originalPeriod(db, subscriptionId, id) {
  const row = await db('subscription_financial_history as f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
    .where({ 't.subscription_id': subscriptionId, 'f.id': id })
    .first('f.currency', 'f.quantity', 'f.pricing_model as pricingModel', 'f.billing_months as billingMonths',
      't.billing_cycle as billingCycle', 'f.unit_price as unitPrice', 'f.discount_amount as discountAmount',
      'f.tax_percentage as taxPercentage', 'f.tax_amount as taxAmount', 'f.total_amount as totalAmount',
      'f.monthly_equivalent as monthlyEquivalent', 'f.exchange_currency as exchangeCurrency',
      'f.exchange_rate as exchangeRate', dateColumn(db, 'f.effective_from', 'effectiveFrom'),
      dateColumn(db, 'f.effective_to', 'effectiveTo'));
  if (!row) throw new AuthError(404, 'FINANCIAL_PERIOD_NOT_FOUND', 'The financial period could not be found.');
  if (!['per_seat', 'fixed'].includes(row.pricingModel)) {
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
        const write = canWrite && eligible(row);
        return {
          items: await invoiceRows(db, id).select(...invoiceFields(db)).orderBy('i.invoice_date', 'desc').orderBy('i.id', 'desc'),
          actions: { record: write, pay: write },
        };
      }, { readOnly: true });
    },
    recordInvoice(rawId, body, actor, ipAddress) {
      const id = readSubscriptionId(rawId);
      const details = readInvoice(body);
      return getDb().transaction(async db => {
        assertCommercialWrite(await subscription(db, id, true));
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
        return {
          items: (await adjustmentRows(db, id).orderBy('effective_date', 'desc').orderBy('id', 'desc')).map(adjustmentView),
          actions: { record: canRecord && eligible(row), post: false },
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
        const document = await db('subscription_documents').where({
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
        const repeated = await adjustmentRows(db, id).where('request_fingerprint', fingerprint).first();
        if (repeated) return adjustmentView(repeated);
        const [adjustmentId] = await db('subscription_financial_adjustments').insert({
          subscription_id: id, original_period_id: input.originalPeriodId, document_id: input.documentId,
          effective_date: input.effectiveDate, reason: input.reason, original_values: JSON.stringify(original),
          corrected_values: JSON.stringify(corrected), request_fingerprint: fingerprint,
          created_by: actor.id,
        });
        const item = adjustmentView(await adjustmentRows(db, id).where('id', adjustmentId).first());
        await writeAuditEvent(db, { actorUserId: actor.id, module: 'subscriptions', action: 'financial_adjustment_created',
          recordId: adjustmentId, previousValues: original, newValues: { subscriptionId: id, ...item },
          remarks: input.reason, ipAddress });
        return item;
      });
    },
  };
}

module.exports = { createSubscriptionFinancialOperations };
