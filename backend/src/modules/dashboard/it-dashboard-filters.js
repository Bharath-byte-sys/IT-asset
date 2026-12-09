'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { readId } = require('../organization/organization.validation.js');
const { statuses } = require('../reports/reports.definition.js');

const idOptions = { buhId: 'BUH', divisionId: 'Division', departmentId: 'Department', vendorId: 'Vendor' };
const supported = new Set([...Object.keys(idOptions), 'status', 'calendarYear', 'financialYear', 'month']);
const yearPattern = /^(?:19\d{2}|[2-9]\d{3})$/u;
const monthPattern = /^(?:0?[1-9]|1[0-2])$/u;
const financialYearPattern = /^(\d{4})-(\d{2})$/u;
// The organization reports on an April-March financial year (the same year the depreciation engine uses).
const financialYearStartMonth = 4;

function financialYearLabel(startYear) {
  return startYear + '-' + String((startYear + 1) % 100).padStart(2, '0');
}

function financialYearRange(label) {
  const startYear = Number(label.slice(0, 4));
  const start = startYear + '-' + String(financialYearStartMonth).padStart(2, '0') + '-01';
  const end = new Date(Date.UTC(startYear + 1, financialYearStartMonth - 1, 0)).toISOString().slice(0, 10);
  return { start, end };
}

function financialYearOf(date) {
  const year = Number(date.slice(0, 4));
  return financialYearLabel(Number(date.slice(5, 7)) >= financialYearStartMonth ? year : year - 1);
}

function invalidDashboardFilter(message) {
  return new AuthError(400, 'INVALID_DASHBOARD_FILTER', message);
}

function readItDashboardQuery(query) {
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(key => !supported.has(key))) {
    throw invalidDashboardFilter('The request includes an unsupported dashboard filter.');
  }
  const filters = {};
  if (query.financialYear !== undefined) {
    const match = typeof query.financialYear === 'string' && query.financialYear.match(financialYearPattern);
    if (!match || !yearPattern.test(match[1]) || (Number(match[1]) + 1) % 100 !== Number(match[2])) {
      throw invalidDashboardFilter('Choose a valid financial year, such as 2026-27.');
    }
    if (query.calendarYear !== undefined || query.month !== undefined) {
      throw invalidDashboardFilter('Choose either a financial year or a calendar year and month.');
    }
    filters.financialYear = query.financialYear;
  }
  for (const [key, name] of Object.entries(idOptions)) {
    if (query[key] === undefined) continue;
    try {
      filters[key] = readId(query[key], name);
    } catch (error) {
      if (error?.code !== 'INVALID_ORGANIZATION_INPUT') throw error;
      throw invalidDashboardFilter('Choose a valid ' + name + '.');
    }
  }
  if (query.status !== undefined) {
    if (!statuses.includes(query.status)) throw invalidDashboardFilter('Choose a supported subscription status.');
    filters.status = query.status;
  }
  if (query.calendarYear !== undefined) {
    if (typeof query.calendarYear !== 'string' || !yearPattern.test(query.calendarYear)) {
      throw invalidDashboardFilter('Choose a valid calendar year.');
    }
    filters.calendarYear = Number(query.calendarYear);
  }
  if (query.month !== undefined) {
    if (typeof query.month !== 'string') throw invalidDashboardFilter('Choose a valid calendar month.');
    if (monthPattern.test(query.month)) filters.month = Number(query.month);
    else {
      const [year, month] = query.month.split('-');
      if (query.month.length !== 7 || !yearPattern.test(year) || !monthPattern.test(month)
          || (filters.calendarYear !== undefined && filters.calendarYear !== Number(year))) {
        throw invalidDashboardFilter('Choose a month within the selected calendar year.');
      }
      filters.calendarYear = Number(year);
      filters.month = Number(month);
    }
  }
  return filters;
}

function resolveItDashboardPeriods(filters, asOf) {
  if (filters.financialYear !== undefined) {
    const { start, end } = financialYearRange(filters.financialYear);
    const historical = { from: start, to: end < asOf ? end : asOf };
    return { applied: { ...filters, ...historical }, historical };
  }
  const year = filters.calendarYear ?? Number(asOf.slice(0, 4));
  let historical;
  if (filters.month !== undefined) {
    const monthText = String(filters.month).padStart(2, '0');
    const monthEnd = new Date(Date.UTC(year, filters.month, 0)).toISOString().slice(0, 10);
    historical = { from: year + '-' + monthText + '-01', to: monthEnd };
  } else {
    historical = { from: year + '-01-01', to: filters.calendarYear === undefined ? asOf : year + '-12-31' };
  }
  const applied = { ...filters, ...(filters.month !== undefined && { calendarYear: year }), ...historical };
  return { applied, historical };
}

function validateItDashboardOptions(filters, { buhs, divisions, departments, vendors }) {
  const selectedBuh = filters.buhId === undefined ? undefined : buhs.find(row => row.id === filters.buhId);
  const selectedDivision = filters.divisionId === undefined ? undefined : divisions.find(row => row.id === filters.divisionId);
  const selectedDepartment = filters.departmentId === undefined ? undefined : departments.find(row => row.id === filters.departmentId);
  if ((filters.buhId !== undefined && !selectedBuh)
      || (filters.divisionId !== undefined && !selectedDivision)
      || (filters.departmentId !== undefined && !selectedDepartment)) {
    throw invalidDashboardFilter('Choose an existing BUH, Division, or Department.');
  }
  if ((selectedBuh && selectedDivision && selectedDivision.buhId !== selectedBuh.id)
      || (selectedBuh && selectedDepartment && selectedDepartment.buhId !== selectedBuh.id)
      || (selectedDivision && selectedDepartment && selectedDepartment.divisionId !== selectedDivision.id)) {
    throw invalidDashboardFilter('Choose matching BUH, Division, and Department filters.');
  }
  if (filters.vendorId !== undefined && !vendors.some(row => row.id === filters.vendorId)) {
    throw invalidDashboardFilter('Choose an existing vendor.');
  }
}

module.exports = {
  financialYearLabel, financialYearOf, financialYearStartMonth, readItDashboardQuery, resolveItDashboardPeriods,
  validateItDashboardOptions,
};
