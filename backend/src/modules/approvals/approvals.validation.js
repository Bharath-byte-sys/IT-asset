'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { decimalText, readMoney } = require('../finance/cost-calculation.service.js');

const statuses = ['pending', 'approved', 'rejected', 'returned', 'withdrawn'];
const requestTypes = ['subscription', 'renewal', 'status_change'];
const outcomes = Object.freeze({ approve: 'approved', reject: 'rejected', return: 'returned', withdraw: 'withdrawn' });
const sorting = [
  'id', 'requestType', 'subscriptionName', 'vendorName', 'productName', 'requesterName', 'buhName', 'divisionName',
  'departmentName', 'requestedAmount', 'currency', 'submittedAt', 'status',
];
const filters = ['buhId', 'divisionId', 'departmentId', 'vendorId', 'productId'];

function invalid(message) {
  return new AuthError(400, 'INVALID_APPROVAL_INPUT', message);
}

function expectFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !allowed.includes(key))) {
    throw invalid('The request contains unsupported fields.');
  }
}

function idValue(value, max, label) {
  if (!['number', 'string'].includes(typeof value) || (typeof value === 'number' && !Number.isSafeInteger(value)) ||
      !/^[1-9][0-9]{0,19}$/u.test(String(value)) || BigInt(value) > max) {
    throw invalid(label + ' must be a valid positive ID.');
  }
  return String(value);
}

function readUserId(value, label = 'User ID') {
  return Number(idValue(value, 4294967295n, label));
}

function readApprovalId(value, label = 'Request ID') {
  return idValue(value, 18446744073709551615n, label);
}

function readApprovalQuery(query) {
  expectFields(query, [...filters, 'q', 'status', 'requestType', 'sort', 'direction', 'page', 'pageSize']);
  const { q, status, requestType, sort = 'submittedAt', direction = 'desc' } = query;
  if (q !== undefined && (typeof q !== 'string' || Array.from(q.trim()).length > 200)) throw invalid('Search is limited to 200 characters.');
  if (status !== undefined && !statuses.includes(status)) throw invalid('Choose a supported request status.');
  if (requestType !== undefined && !requestTypes.includes(requestType)) throw invalid('Choose a supported request type.');
  if (!sorting.includes(sort) || !['asc', 'desc'].includes(direction)) throw invalid('Choose a supported sort order.');
  const page = readUserId(query.page ?? 1, 'Page');
  const pageSize = readUserId(query.pageSize ?? 15, 'Page size');
  if (pageSize > 100) throw invalid('Page size cannot exceed 100.');
  return { q: q?.trim(), status, requestType, sort, direction, page, pageSize,
    ...Object.fromEntries(filters.filter(key => query[key] !== undefined).map(key => [key, readUserId(query[key], key)])) };
}

function approvalCurrency(value) {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/u.test(value)) throw invalid('Enter a three-letter currency code.');
  return value;
}

function approvalAmount(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,2})?$/u.test(value)) {
    throw invalid('Enter a nonnegative amount with at most two decimal places.');
  }
  return decimalText(readMoney(value));
}

function readPolicyInput(body) {
  expectFields(body, ['mode', 'thresholdAmount', 'currency', 'adminDirectActivation', 'approverUserIds', 'expectedRevision']);
  const { mode, thresholdAmount, currency, adminDirectActivation = false, approverUserIds, expectedRevision } = body;
  if (!['disabled', 'always_required', 'threshold'].includes(mode)) throw invalid('Choose an approval policy.');
  if (mode !== 'threshold' && (thresholdAmount != null || currency != null)) throw invalid('Threshold amount and currency apply only to threshold mode.');
  if (typeof adminDirectActivation !== 'boolean' || (adminDirectActivation && mode === 'disabled')) {
    throw invalid('Direct IT Admin activation applies only when purchases require approval.');
  }
  if (!Array.isArray(approverUserIds) || approverUserIds.length > 100) throw invalid('Select up to 100 authorized IT Admins.');
  const ids = [...new Set(approverUserIds.map(value => readUserId(value)))];
  if (expectedRevision === undefined) throw invalid('Reload the current approval policy before saving.');
  return {
    policy: { mode, thresholdAmount: mode === 'threshold' ? approvalAmount(thresholdAmount) : null,
      currency: mode === 'threshold' ? approvalCurrency(currency) : null, basis: 'contract_total',
      ...(adminDirectActivation && { adminDirectActivation }) },
    approverUserIds: ids,
    expectedRevision: expectedRevision === null ? null : readUserId(expectedRevision, 'Policy revision'),
  };
}

function readDecision(body, outcome, { requireRemarks = false } = {}) {
  expectFields(body ?? {}, ['remarks']);
  const remarks = body?.remarks;
  if (remarks != null && (typeof remarks !== 'string' || Array.from(remarks.trim()).length > 255)) {
    throw invalid('Remarks are limited to 255 characters.');
  }
  // Remarks are optional. Rejected and returned requests still store a value, which the database requires.
  const value = remarks?.trim() || null;
  if (requireRemarks || ['rejected', 'returned'].includes(outcome)) {
    return value == null ? 'No reason given' : Array.from(value).length < 10 ? 'Reason given: ' + value : value;
  }
  return value;
}

module.exports = {
  statuses, outcomes, filters, invalid, expectFields, readApprovalId, readUserId,
  readApprovalQuery, readPolicyInput, readDecision, approvalAmount, approvalCurrency,
};
