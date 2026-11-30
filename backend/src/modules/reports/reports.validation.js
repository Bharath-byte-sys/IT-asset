'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { renewalStatuses, statuses } = require('./reports.definition.js');

const idKeys = ['buhId', 'divisionId', 'departmentId', 'vendorId', 'productId'];
const dateKeys = ['from', 'to', 'financialYear', 'financialYearStartMonth'];
const queryKeys = new Set([...idKeys, ...dateKeys, 'status', 'renewalStatus', 'q', 'sort', 'direction', 'page', 'pageSize']);

function invalid(message) {
  return new AuthError(400, 'INVALID_REPORT_FILTER', message);
}

function positiveInteger(value, max, label) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value) || Number(value) > max) {
    throw invalid('Choose a valid ' + label + '.');
  }
  return Number(value);
}

function isoDate(value, label) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/u.test(value)) {
    throw invalid('Choose a valid ' + label + '.');
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw invalid('Choose a valid ' + label + '.');
  }
  return value;
}

function readDates(query, definition) {
  // Capacity reports are point-in-time snapshots: an optional single "as of" date sent as `to`.
  if (definition.dateMode === 'snapshot') {
    if (dateKeys.some(key => key !== 'to' && Object.hasOwn(query, key))) {
      throw invalid('Choose a single "as of" date for this report.');
    }
    return query.to === undefined ? {} : { to: isoDate(query.to, 'as of date') };
  }
  if (query.financialYear !== undefined) {
    if (query.from !== undefined || query.to !== undefined) {
      throw invalid('Choose either a date range or a financial year.');
    }
    if (typeof query.financialYear !== 'string' || !/^[1-9]\d{3}$/u.test(query.financialYear)
        || Number(query.financialYear) > 9998) {
      throw invalid('Choose a valid financial year.');
    }
    const year = Number(query.financialYear);
    const month = positiveInteger(query.financialYearStartMonth, 12, 'financial year start month');
    return {
      from: new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10),
      to: new Date(Date.UTC(year + 1, month - 1, 0)).toISOString().slice(0, 10),
    };
  }
  if (query.financialYearStartMonth !== undefined) throw invalid('Choose a financial year for the selected start month.');
  const from = query.from === undefined ? undefined : isoDate(query.from, 'start date');
  const to = query.to === undefined ? undefined : isoDate(query.to, 'end date');
  if (from && to && from > to) throw invalid('The start date must be on or before the end date.');
  return { from, to };
}

function readReportQuery(query, definition, { exporting = false } = {}) {
  if (Object.keys(query).some(key => !queryKeys.has(key) && !(exporting && key === 'format'))) {
    throw invalid('The request includes an unsupported report filter.');
  }
  const filters = readDates(query, definition);
  for (const key of idKeys) {
    if (query[key] !== undefined) filters[key] = positiveInteger(query[key], 4294967295, 'organization or catalog filter');
  }
  if (query.status !== undefined) {
    if (!statuses.includes(query.status)) throw invalid('Choose a supported subscription status.');
    filters.status = query.status;
  }
  if (query.renewalStatus !== undefined) {
    if (definition.source !== 'renewals' || !renewalStatuses.includes(query.renewalStatus)) {
      throw invalid('Choose a renewal status on the Renewal Report.');
    }
    filters.renewalStatus = query.renewalStatus;
  }
  if (query.q !== undefined) {
    if (typeof query.q !== 'string' || [...query.q.trim()].length > 160 || /[\u0000-\u001f\u007f]/u.test(query.q)) {
      throw invalid('Enter a search of up to 160 characters.');
    }
    if (query.q.trim()) filters.q = query.q.trim();
  }
  const sort = query.sort ?? definition.defaultSort;
  const column = definition.columns.find(column => column.key === sort);
  if (!column) throw invalid('Choose a report column to sort by.');
  const direction = query.direction ?? (query.sort ? 'asc' : definition.direction);
  if (direction !== 'asc' && direction !== 'desc') throw invalid('Choose ascending or descending order.');

  const format = query.format;
  if (exporting && format !== 'xlsx' && format !== 'pdf') throw invalid('Choose an Excel or PDF export.');
  const page = query.page === undefined ? 1 : positiveInteger(query.page, 2147483647, 'page');
  const pageSize = query.pageSize === undefined ? 15 : positiveInteger(query.pageSize, 100, 'page size');
  return { filters, column, direction, page, pageSize, format };
}

module.exports = { readReportQuery };
