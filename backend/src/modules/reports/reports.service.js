'use strict';

const { getDatabase } = require('../../config/database.js');
const { dashboardFinanceFixtureEnabled, fixtureNotice } = require('../../config/dashboard-finance-fixture.js');
const { AuthError } = require('../auth/auth.service.js');
const { createOrganizationRepository } = require('../organization/organization.repository.js');
const { prepareAllocationReport, readLicenseReport } = require('./license-reports.repository.js');
const { isOrganizationExpenditureReport, readFinancialReport, readPostedUnusedByCurrency } = require('./official-expenditure.repository.js');
const { readSubscriptionReport } = require('./subscription-reports.repository.js');
const { readRenewalCalendar } = require('../renewals/renewal.repository.js');
const { publicReportDefinition, renewalStatuses, statuses } = require('./reports.definition.js');
const { readReportQuery } = require('./reports.validation.js');
const { sortReportRows } = require('./report-sort.js');

function reportResponse(definition, rows, asOf, summary) {
  return { ...publicReportDefinition(definition), rows, asOf, summary, emptyMessage: definition.emptyMessage };
}

function pageBounds({ page, pageSize }, total) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const actualPage = Math.min(page, totalPages);
  return { start: (actualPage - 1) * pageSize, pagination: { page: actualPage, pageSize, total, totalPages } };
}

async function readCatalog(db, { hideEmployeeCodes = true } = {}) {
  const organization = createOrganizationRepository(() => db);
  const options = { hideEmployeeBuhCodes: hideEmployeeCodes };
  const [buhRows, divisionRows, departmentRows, vendors, products, clock] = await Promise.all([
    organization.listBuh(options),
    organization.listDivisions(options),
    organization.listDepartments(options),
    db('vendors').select('id', 'vendor_name as name').orderBy('vendor_name').orderBy('id'),
    db('products').select('id', 'product_name as name', 'vendor_id as vendorId').orderBy('product_name').orderBy('id'),
    db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first(),
  ]);
  const buhs = buhRows.map(row => ({
    id: row.id, name: row.displayLabel,
  }));
  const divisions = divisionRows.map(row => ({ id: row.id, name: row.divisionName, buhId: row.buh?.id ?? null }));
  const departments = departmentRows.map(row => ({ id: row.id, name: row.departmentName,
    buhId: row.buh?.id ?? null, divisionId: row.division?.id ?? null }));
  const fixtureFinance = await dashboardFinanceFixtureEnabled(db);
  return { asOf: clock.asOf, ...(fixtureFinance && { environmentNotice: fixtureNotice }),
    filters: { buhs, divisions, departments, vendors, products, statuses, renewalStatuses, financialYearStartMonth: null } };
}

function createReportsService({ database = getDatabase, licenseReader = readLicenseReport, financialReader = readFinancialReport,
  subscriptionReader = readSubscriptionReport, renewalReader = readRenewalCalendar, catalogReader = readCatalog } = {}) {
  const readers = {
    license: licenseReader,
    finance: financialReader,
    subscriptions: subscriptionReader,
    renewals: (db, _type, filters) => renewalReader(db, filters),
  };

  async function read(work) {
    try {
      return await database().transaction(work, { readOnly: true });
    } catch (error) {
      if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error?.code)) {
        throw new AuthError(503, 'REPORTS_UNAVAILABLE', 'The report data is unavailable.');
      }
      throw error;
    }
  }

  function usesAllocationPages(definition) {
    return licenseReader === readLicenseReport
      && (definition.type === 'employee-allocations' || definition.type === 'license-movements');
  }

  async function load(definition, request, selectRows) {
    const reader = readers[definition.source];
    const result = await read(async db => {
      const data = await reader(db, definition.type, request.filters, selectRows);
      if (definition.type !== 'unused-licenses') return data;
      const [year, month] = data.asOf.slice(0, 7).split('-').map(Number);
      const postedUnusedMonth = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
      const subscriptionIds = [...new Set(data.rows.map(row => row.subscriptionId))];
      const postedUnusedByCurrency = await readPostedUnusedByCurrency(db, { subscriptionIds }, postedUnusedMonth);
      return { ...data, summary: { ...data.summary, postedUnusedMonth, postedUnusedByCurrency } };
    });
    const rows = selectRows ? result.rows : sortReportRows(result.rows, request.column, request.direction);
    return { ...reportResponse(definition, rows, result.asOf, result.summary),
      ...(result.environmentNotice && { environmentNotice: result.environmentNotice }),
      ...(selectRows && { pagination: pageBounds(request, result.total).pagination }) };
  }

  async function withExportData(definition, query, consume, { signal } = {}) {
    const request = readReportQuery(query, definition, { exporting: true });
    const { filters, format } = request;
    if (!usesAllocationPages(definition)) {
      const response = await load(definition, request);
      return consume({ ...response, format, filters, totalRows: response.rows.length });
    }
    return read(async db => {
      const report = await prepareAllocationReport(db, definition.type, request);
      return consume({ ...reportResponse(definition, report.batches(signal), report.asOf),
        format, filters, totalRows: report.total });
    });
  }

  return {
    async catalog(choices, { hideEmployeeCodes = true } = {}) {
      return { ...await read(db => catalogReader(db, { hideEmployeeCodes })), reports: choices.map(publicReportDefinition) };
    },
    async report(definition, query) {
      const request = readReportQuery(query, definition);
      if (usesAllocationPages(definition)) {
        return read(async db => {
          const report = await prepareAllocationReport(db, definition.type, request);
          const { start, pagination } = pageBounds(request, report.total);
          const rows = await report.range(start, request.pageSize);
          return { ...reportResponse(definition, rows, report.asOf), pagination };
        });
      }
      // The selected sort key must be available before deciding which rows to hydrate.
      const pageUtilization = licenseReader === readLicenseReport && definition.type === 'license-utilization'
        && request.column.key !== 'allocationOrganizationSummary';
      const pageExpenditure = financialReader === readFinancialReport && isOrganizationExpenditureReport(definition.type)
        && request.column.key !== 'buhName';
      if (pageUtilization || pageExpenditure) {
        return load(definition, request, rows => {
          const { start } = pageBounds(request, rows.length);
          return sortReportRows(rows, request.column, request.direction).slice(start, start + request.pageSize);
        });
      }
      const response = await load(definition, request);
      const { start, pagination } = pageBounds(request, response.rows.length);
      return { ...response, rows: response.rows.slice(start, start + request.pageSize), pagination };
    },
    withExportData,
    async exportData(definition, query) {
      return withExportData(definition, query, async ({ rows, totalRows: _total, ...response }) => {
        if (Array.isArray(rows)) return { ...response, rows };
        const collected = [];
        for await (const row of rows) collected.push(row);
        return { ...response, rows: collected };
      });
    },
  };
}

module.exports = { createReportsService };
