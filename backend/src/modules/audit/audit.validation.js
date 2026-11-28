'use strict';

const { AuthError } = require('../auth/auth.service.js');

const textPattern = /^[A-Za-z0-9_.:-]+$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const sortable = new Set(['id', 'userName', 'module', 'action', 'recordId', 'occurredAt', 'remarks']);

function invalid(message) {
  return new AuthError(400, 'INVALID_AUDIT_FILTER', message);
}

function integer(value, name, { minimum = 1, maximum = Number.MAX_SAFE_INTEGER } = {}) {
  if (value == null || value === '') return undefined;
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw invalid(name + ' must be a whole number.');
  const parsed = Number(value);
  if (parsed < minimum || parsed > maximum) throw invalid(name + ' is outside the supported range.');
  return parsed;
}

function shortText(value, name, maximum, pattern) {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string') throw invalid(name + ' must be text.');
  const parsed = value.trim();
  if (!parsed || parsed.length > maximum || (pattern && !pattern.test(parsed))) throw invalid(name + ' is invalid.');
  return parsed;
}

function date(value, name) {
  const parsed = shortText(value, name, 10, datePattern);
  if (!parsed) return undefined;
  const test = new Date(parsed + 'T00:00:00.000Z');
  if (Number.isNaN(test.valueOf()) || test.toISOString().slice(0, 10) !== parsed) throw invalid(name + ' must be a valid date.');
  return parsed;
}

function readAuditQuery(query = {}, { exporting = false } = {}) {
  const supported = new Set(['q', 'from', 'to', 'userId', 'module', 'action', 'sort', 'direction', 'page', 'pageSize']);
  for (const key of Object.keys(query)) if (!supported.has(key)) throw invalid('Unsupported audit filter: ' + key + '.');
  const from = date(query.from, 'From date');
  const to = date(query.to, 'To date');
  if (from && to && from > to) throw invalid('From date cannot be after to date.');
  const sort = shortText(query.sort, 'Sort field', 20, textPattern) ?? 'occurredAt';
  if (!sortable.has(sort)) throw invalid('Sort field is not supported.');
  const direction = shortText(query.direction, 'Sort direction', 4, /^(asc|desc)$/) ?? 'desc';
  return {
    q: shortText(query.q, 'Search', 100), from, to,
    userId: integer(query.userId, 'User ID'),
    module: shortText(query.module, 'Module', 80, textPattern),
    action: shortText(query.action, 'Action', 80, textPattern),
    sort, direction,
    page: exporting ? 1 : (integer(query.page, 'Page', { maximum: 1000000 }) ?? 1),
    pageSize: exporting ? 100000 : (integer(query.pageSize, 'Page size', { maximum: 100 }) ?? 25),
  };
}

module.exports = { readAuditQuery };
