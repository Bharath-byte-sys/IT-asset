'use strict';

const { AuthError } = require('../auth/auth.service.js');

const forms = {
  allocate: ['poolId', 'employeeId', 'allocationDate', 'effectiveDate', 'expiryDate', 'reason', 'notes'],
  revoke: ['revocationDate', 'reason'],
  reassign: ['employeeId', 'effectiveDate', 'reason', 'notes'],
  revokeAll: ['revocationDate', 'reason'],
};

function invalidAllocation(message) {
  return new AuthError(400, 'INVALID_LICENSE_ALLOCATION', message);
}

function readId(value, label) {
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      !/^[1-9][0-9]*$/u.test(value) || Number(value) > 4294967295) {
    throw invalidAllocation('Select a valid ' + label + '.');
  }
  return Number(value);
}

function readCalendarDate(value, label) {
  if (typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/u.test(value)) {
    const date = new Date(value + 'T00:00:00Z');
    if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) return value;
  }
  throw invalidAllocation('Enter a valid ' + label + '.');
}

function readAllocationText(value, label, limit, optional = false) {
  if (optional && (value == null || value === '')) return null;
  if (typeof value !== 'string') throw invalidAllocation('Enter ' + label + '.');
  const text = value.trim().replace(/\r\n?/gu, '\n');
  if (optional && !text) return null;
  if (!text || [...text].length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) {
    throw invalidAllocation('Enter ' + label + ' of up to ' + limit + ' characters.');
  }
  return text;
}

function readAllocationChange(body, actorUserId, action) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !forms[action].includes(key))) {
    throw invalidAllocation('Send the allocation fields for this action.');
  }
  const input = {
    reason: readAllocationText(body.reason ?? (action === 'revokeAll' ? 'Employee exit' : undefined), 'a reason', 400),
    actorUserId: readId(actorUserId, 'operator'),
  };
  if (action === 'revoke' || action === 'revokeAll') {
    return { ...input, revocationDate: readCalendarDate(body.revocationDate, 'revocation date') };
  }
  const effectiveDate = readCalendarDate(body.effectiveDate, 'effective date');
  const employeeId = readId(body.employeeId, 'employee');
  const notes = readAllocationText(body.notes, 'notes', 500, true);
  if (action === 'reassign') return { ...input, employeeId, effectiveDate, notes };
  return {
    ...input, employeeId, effectiveDate, notes, poolId: readId(body.poolId, 'license pool'),
    allocationDate: body.allocationDate == null ? null : readCalendarDate(body.allocationDate, 'allocation date'),
    expiryDate: body.expiryDate == null || body.expiryDate === '' ? null : readCalendarDate(body.expiryDate, 'expiry date'),
  };
}

module.exports = { readAllocationChange, readCalendarDate, readAllocationText, invalidAllocation, readId };
