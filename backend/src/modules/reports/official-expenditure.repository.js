'use strict';

const {
  readDatabaseUtcDate, readDashboardFinanceContext, dashboardFinanceFixtureEnabled, fixtureApprovalReference, fixtureMonth, fixtureNotice,
  buhDemoApprovalReference, buhDemoReferencePrefix, buhDemoReason, buhDemoLabel, buhDemoNotice,
} = require('../../config/dashboard-finance-fixture.js');
const { demoCondition } = require('../finance/financial-read.service.js');
const { readHistoricalVendorExpenses } = require('../finance/vendor-billing-expenses.repository.js');
const { verifiedDashboardFixturePeriods } = require('../finance/dashboard-fixture-finance.js');
const { decimalText, readMoney, roundDivide, sumMoney } = require('../finance/cost-calculation.service.js');
const { restrictToOrganizationGrants } = require('../dashboard/business-dashboard-scope.js');
const { preferBuhNameSql } = require('../organization/buh-name.js');
const { OFFICIAL, SAMPLE, sampleDataEnabled } = require('../finance/financial-data-class.js');

const sampleLabel = 'SAMPLE';
const sampleNotice = 'Fictional sample figures — not approved, invoiced or actual company expenditure, and excluded from official totals.';

const organizationReports = {
  'department-expenditure': { id: 'departmentId', name: 'departmentName', idColumn: 'l.department_id', nameColumn: 'l.department_name' },
  'division-expenditure': { id: 'divisionId', name: 'divisionName', idColumn: 'l.division_id',
    nameColumn: 'l.division_name', missingName: 'Division not recorded' },
  'buh-expenditure': { id: 'buhId', name: 'buhName', idColumn: 'l.buh_id',
    nameColumn: 'l.buh_name', missingName: 'BUH not recorded' },
};
const catalogReports = {
  'vendor-expenditure': { vendorId: 'v.id', vendorName: 'v.vendor_name' },
  'category-expenditure': { categoryId: 'pc.id', categoryName: 'pc.category_name' },
};
const filterColumns = {
  buhId: 'l.buh_id', divisionId: 'l.division_id', departmentId: 'l.department_id',
  subscriptionId: 's.id', vendorId: 'v.id', productId: 'p.id', categoryId: 'pc.id', status: 's.status',
};

function reportMonth(date) {
  return date.slice(0, 7) + '-01';
}

// Official reads see only official rows; the labelled SAMPLE display passes SAMPLE.
function ledgerRows(db, dataClass = OFFICIAL) {
  const rows = db('subscription_cost_allocations as l')
    .innerJoin('subscription_cost_allocation_months as m', join =>
      join.on('m.id', 'l.posting_id').andOn('m.subscription_id', 'l.subscription_id').andOn('m.period_month', 'l.period_month'))
    .innerJoin('subscriptions as s', 's.id', 'l.subscription_id')
    .innerJoin('products as p', join => join.on('p.id', 's.product_id').andOn('p.vendor_id', 's.vendor_id'))
    .innerJoin('vendors as v', 'v.id', 's.vendor_id')
    .leftJoin('product_categories as pc', 'pc.id', 'p.category_id')
    .whereNotNull('m.posted_at')
    .whereRaw('CHAR_LENGTH(TRIM(m.approval_reference)) > 0');
  if (sampleDataEnabled()) return rows.where('l.data_class', dataClass).where('m.data_class', dataClass);
  return dataClass === OFFICIAL ? rows : rows.whereRaw('FALSE');
}

function sampleLedger(db, filters) {
  return filterLedger(ledgerRows(db, SAMPLE), filters);
}

function postedExpenditure(db, filters, fixtureFinance = false) {
  const rows = ledgerRows(db)
    .where(group => {
      group.where(genuine => genuine
        .whereRaw('NOT ??', [demoCondition(db)])
        .whereRaw('CAST(?? AS BINARY) NOT LIKE ?', ['m.approval_reference', 'DASHBOARD-FIXTURE-NOT-ACTUAL-%']));
      if (fixtureFinance) {
        group.orWhere(fixture => fixture
          .whereRaw('CAST(?? AS BINARY) = ?', ['m.approval_reference', fixtureApprovalReference])
          .where('m.period_month', fixtureMonth + '-01')
          .whereIn('l.financial_period_id', verifiedDashboardFixturePeriods(db).select('fp.id')));
      }
    });
  return filterLedger(rows, filters);
}

// Only the labelled BUH demonstration ledger of the dedicated fixture database. It is never part of postedExpenditure.
function buhDemoLedger(db, filters) {
  const rows = ledgerRows(db)
    .whereRaw('CAST(?? AS BINARY) = ?', ['m.approval_reference', buhDemoApprovalReference])
    .whereRaw('CAST(?? AS BINARY) LIKE ?', ['s.subscription_reference_id', buhDemoReferencePrefix + '%'])
    .whereExists(db('subscription_financial_history as dfp')
      .whereRaw('?? = ??', ['dfp.id', 'l.financial_period_id'])
      .whereRaw('CAST(?? AS BINARY) LIKE ?', ['dfp.change_reason', buhDemoReason + '%']).select(db.raw('1')));
  return filterLedger(rows, filters);
}

function filterLedger(rows, filters) {
  for (const [key, column] of Object.entries(filterColumns)) {
    if (filters[key] != null) rows.where(column, filters[key]);
  }
  if (filters.from) rows.where('l.period_month', '>=', reportMonth(filters.from));
  if (filters.to) rows.where('l.period_month', '<=', reportMonth(filters.to));
  if (filters.q) {
    const pattern = '%' + filters.q.replace(/[!%_]/gu, '!$&') + '%';
    const columns = [
      's.subscription_name', 's.subscription_reference_id', 'p.product_name', 'v.vendor_name', 'pc.category_name',
      'l.department_name', 'l.division_name',
    ];
    rows.where(group => {
      for (const column of columns) group.orWhereRaw("?? LIKE ? ESCAPE '!'", [column, pattern]);
    });
  }
  return rows;
}

function totals(db, query) {
  return query.select('l.currency').sum('l.amount as amount')
    .select(['allocated', 'unused', 'pending', 'unattributed'].map(bucket =>
      db.raw('SUM(CASE WHEN l.bucket = ? THEN l.amount ELSE 0 END) AS ??', [bucket, bucket + 'Amount'])))
    .groupBy('l.currency').orderBy('l.currency');
}

function monthly(db, query) {
  return query.select('l.currency', db.raw("DATE_FORMAT(l.period_month, '%Y-%m') AS month"))
    .sum('l.amount as amount').groupBy('l.period_month', 'l.currency').orderBy('l.period_month').orderBy('l.currency');
}

function groupCatalog(query, fields) {
  return query.select(fields, 'l.currency').sum('l.amount as amount')
    .groupBy([...Object.values(fields), 'l.currency']).orderBy([...Object.keys(fields), 'l.currency']);
}

function recordedName(db, { id, nameColumn }) {
  return id === 'buhId'
    ? db.raw(preferBuhNameSql('l.buh_id', "CASE WHEN EXISTS (SELECT 1 FROM employees code_owner WHERE LOCATE(code_owner.employee_code, l.buh_name) > 0) " +
      "THEN CONCAT('BUH ', l.buh_id) ELSE l.buh_name END"))
    : nameColumn;
}

function groupOrganization(db, query, dimension) {
  const { id, name, idColumn } = dimension;
  const snapshotName = recordedName(db, dimension);
  const scopedRows = query.select({ organizationId: idColumn, snapshotName }, 'l.currency', 'l.amount')
    .select(db.raw('ROW_NUMBER() OVER (PARTITION BY ??, l.currency ORDER BY l.period_month DESC, l.id DESC) AS latest',
      [idColumn]));
  // Pick the most recent label recorded in the included ledger rows when an organization was renamed.
  return db.from(scopedRows.as('scope'))
    .select('organizationId', { [id]: 'organizationId' }, 'currency')
    .select(db.raw('MAX(CASE WHEN latest = 1 THEN snapshotName END) AS ??', [name]))
    .sum('amount as amount').groupBy('organizationId', 'currency').orderBy('organizationId').orderBy('currency');
}

async function groupOrganizationPeriods(db, query, type, deferBuhLabel) {
  // Partition by recorded parent IDs as well as the leaf so later organizational moves cannot rewrite a report.
  const dimensions = Object.values(organizationReports);
  const index = Object.keys(organizationReports).indexOf(type);
  const metadata = dimensions.slice(index);
  const partitionColumns = metadata.map(level => level.idColumn);
  const groups = metadata.map(level => level.id);
  const counts = [db.raw('COUNT(DISTINCT subscriptionId) AS subscriptionCount')];
  if (index >= 1) counts.push(db.raw('COUNT(DISTINCT recordedDepartmentId) AS departmentCount'));
  if (index >= 2) counts.push(db.raw('COUNT(DISTINCT recordedDivisionId) AS divisionCount'));
  const labels = deferBuhLabel ? metadata.filter(level => level.id !== 'buhId') : metadata;
  const snapshots = query.select(Object.fromEntries([
    ...metadata.map(level => [level.id, level.idColumn]),
    ...labels.map(level => [level.name, recordedName(db, level)]),
  ]))
    .select('l.currency', 'l.amount', 'l.period_month as periodMonth', 'l.subscription_id as subscriptionId',
      'l.department_id as recordedDepartmentId', 'l.division_id as recordedDivisionId')
    .select(db.raw('ROW_NUMBER() OVER (PARTITION BY ' + partitionColumns.map(() => '??').join(', ') +
      ', l.period_month, l.currency ORDER BY l.id DESC) AS latest', partitionColumns));
  if (deferBuhLabel) snapshots.select('l.id as snapshotId');
  const grouped = db.from(snapshots.as('scope'))
    .select(...groups, 'currency', db.raw("DATE_FORMAT(periodMonth, '%Y-%m') AS month"),
      ...labels.map(level => db.raw('MAX(CASE WHEN latest = 1 THEN ?? END) AS ??', [level.name, level.name])), ...counts)
    .sum('amount as amount').groupBy([...groups, 'periodMonth', 'currency']).orderBy([...groups, 'periodMonth', 'currency']);
  if (deferBuhLabel) grouped.select(db.raw('MAX(CASE WHEN latest = 1 THEN snapshotId END) AS snapshotId'));
  const rows = await grouped;
  return rows.map(row => {
    const unrecordedNames = Object.fromEntries(metadata
      .filter(({ id, missingName }) => row[id] == null && missingName)
      .map(({ name, missingName }) => [name, missingName]));
    return {
      ...row, ...unrecordedNames, organizationId: row[metadata[0].id], subscriptionCount: Number(row.subscriptionCount),
      ...(row.departmentCount != null && { departmentCount: Number(row.departmentCount) }),
      ...(row.divisionCount != null && { divisionCount: Number(row.divisionCount) }),
      annualizedAmount: decimalText(readMoney(row.amount) * 12n),
    };
  });
}

function isOrganizationExpenditureReport(type) {
  return Object.hasOwn(organizationReports, type);
}

async function readFinancialReport(db, type, filters = {}, selectRows) {
  const { asOf, fixtureFinance } = await readDashboardFinanceContext(db);
  const query = postedExpenditure(db, filters, fixtureFinance);
  const environment = fixtureFinance ? { environmentNotice: fixtureNotice } : {};
  const deferBuhLabel = Boolean(selectRows && isOrganizationExpenditureReport(type));
  let breakdown;
  if (isOrganizationExpenditureReport(type)) {
    // Keep department allocations with missing parent snapshots in every staff organization rollup.
    query.whereNotNull('l.department_id');
    breakdown = groupOrganizationPeriods(db, query.clone(), type, deferBuhLabel);
  } else if (Object.hasOwn(catalogReports, type)) {
    breakdown = groupCatalog(query.clone(), catalogReports[type]);
  } else if (type === 'monthly-cost-trends') {
    breakdown = monthly(db, query.clone());
  } else {
    throw new TypeError('Unsupported expenditure report.');
  }
  const [rows, byCurrency] = await Promise.all([breakdown, totals(db, query)]);
  const summary = { status: rows.length ? 'ready' : 'empty', byCurrency };
  if (!deferBuhLabel) return { rows, summary, asOf, ...environment };
  const visible = selectRows(rows);
  if (!visible.length) return { rows: visible, total: rows.length, summary, asOf, ...environment };
  // Use the exact label source of each selected group and apply the same redaction in MySQL.
  const snapshots = await db('subscription_cost_allocations as l').whereIn('l.id', visible.map(row => row.snapshotId))
    .select('l.id', db.raw('?? AS buhName', [recordedName(db, organizationReports['buh-expenditure'])]));
  const names = new Map(snapshots.map(row => [String(row.id), row.buhName]));
  return {
    rows: visible.map(({ snapshotId, ...row }) => ({
      ...row,
      buhName: row.buhId == null ? organizationReports['buh-expenditure'].missingName : names.get(String(snapshotId)) ?? null,
    })),
    total: rows.length, summary, asOf, ...environment,
  };
}

function previousMonth(month) {
  const previous = new Date(month + '-01T00:00:00.000Z');
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  return previous.toISOString().slice(0, 7);
}

function sumByCurrency(rows) {
  const byCurrency = new Map();
  for (const row of rows) {
    if (!byCurrency.has(row.currency)) byCurrency.set(row.currency, []);
    byCurrency.get(row.currency).push(row.amount);
  }
  return [...byCurrency].sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, amounts]) => ({ currency, amount: sumMoney(amounts) }));
}

function monthChanges(current, previous) {
  const byCurrency = new Map(previous.map(({ currency, amount }) => [currency, readMoney(amount)]));
  return current.flatMap(({ currency, amount }) => {
    if (!byCurrency.has(currency)) return [];
    const prior = byCurrency.get(currency);
    const difference = readMoney(amount) - prior;
    return [{
      currency, amount: decimalText(difference),
      percentage: prior === 0n ? null : decimalText(roundDivide(difference * 10000n, prior)),
    }];
  });
}

function organizationRows(rows, { id, name, missingName }) {
  return rows.map(row => ({
    id: row[id], name: row[id] == null ? missingName : row[name], currency: row.currency, amount: row.amount,
  }));
}

function catalogRows(rows, id, name, missingName = null) {
  return rows.map(row => ({ id: row[id], name: row[name] ?? missingName, currency: row.currency, amount: row.amount }));
}

async function readDashboardExpenditure(db, filters, fixtureFinance, asOf) {
  let scoped = postedExpenditure(db, filters, fixtureFinance);
  let series = await monthly(db, scoped.clone());
  let illustrative = false;
  if (!series.length && sampleDataEnabled()) {
    scoped = sampleLedger(db, filters);
    series = await monthly(db, scoped.clone());
    illustrative = series.length > 0;
  }
  // SAMPLE organization totals include unassigned lines so each chart reconciles with the monthly series.
  const organization = illustrative ? scoped : scoped.clone().whereNotNull('l.department_id');
  const [departments, divisions, buhs, vendors, categories, directVendors] = await Promise.all([
    ...Object.values(organizationReports).map(dimension => groupOrganization(db, organization.clone(), dimension)),
    groupCatalog(scoped.clone(), catalogReports['vendor-expenditure']),
    groupCatalog(scoped.clone(), catalogReports['category-expenditure']),
    readHistoricalVendorExpenses(db, filters, asOf, (vendorIds, from, to) =>
      postedExpenditure(db, { from, to })
        .join('subscription_financial_history as f', 'f.id', 'l.financial_period_id')
        .join('subscription_terms as t', 't.id', 'f.subscription_term_id')
        .whereNot('t.billing_cycle', 'one_time').whereIn('v.id', vendorIds)
        .distinct('v.id as vendorId', db.raw("DATE_FORMAT(l.period_month, '%Y-%m') AS month"))),
  ]);
  return {
    status: series.length ? 'ready' : 'empty', monthly: series,
    ...(illustrative && { source: SAMPLE }),
    departments: organizationRows(departments, { ...organizationReports['department-expenditure'], missingName: 'Department not recorded' }),
    divisions: organizationRows(divisions, organizationReports['division-expenditure']),
    buhs: organizationRows(buhs, organizationReports['buh-expenditure']),
    vendors: catalogRows(vendors, 'vendorId', 'vendorName'),
    ...(directVendors.length > 0 && { directVendors }),
    categories: catalogRows(categories, 'categoryId', 'categoryName', 'Uncategorized'),
  };
}

function compareCategories(current, previous) {
  const byCategory = new Map();
  for (const [rows, amountKey] of [[previous, 'previousAmount'], [current, 'currentAmount']]) {
    for (const { id, name, currency, amount } of rows) {
      const key = id + ':' + currency;
      const record = byCategory.get(key) ?? { id, name, currency, currentAmount: null, previousAmount: null };
      byCategory.set(key, { ...record, name, [amountKey]: amount });
    }
  }
  return [...byCategory.values()].sort((left, right) => left.id - right.id || left.currency.localeCompare(right.currency))
    .map(row => {
      const hasBoth = row.currentAmount != null && row.previousAmount != null;
      const [change] = hasBoth ? monthChanges(
        [{ currency: row.currency, amount: row.currentAmount }],
        [{ currency: row.currency, amount: row.previousAmount }],
      ) : [];
      return { ...row, varianceAmount: change?.amount ?? null, variancePercentage: change?.percentage ?? null };
    });
}

async function readPostedUnusedByCurrency(db, { subscriptionIds } = {}, month) {
  if (!subscriptionIds?.length) return [];
  return postedExpenditure(db, { from: month, to: month }).whereIn('s.id', subscriptionIds)
    .where('l.bucket', 'unused').select('l.currency').sum('l.amount as amount').groupBy('l.currency').orderBy('l.currency');
}

const ledgerOwnership = { buh: 'l.buh_id', division: 'l.division_id', department: 'l.department_id' };

const monthText = value => value ? String(value instanceof Date ? value.toISOString() : value).slice(0, 7) : null;

// Latest month (not after `through`) with posted rows in the caller's scope and organization filters.
async function latestPostedMonth(db, grants, { buhId, divisionId, departmentId }, through, ledger) {
  const latest = await restrictToOrganizationGrants(ledger(db, { buhId, divisionId, departmentId, to: through }),
    grants, ledgerOwnership).max('l.period_month as month').first();
  return monthText(latest?.month);
}

// Without a month filter the dashboard opens on the current calendar month. A month is posted only after it closes,
// so when the current month has no posting yet the report opens on the latest posted month and says so.
async function readBusinessExpenditure(db, grants, filters = {}) {
  const asOf = await readDatabaseUtcDate(db);
  if (filters.month != null) return summarizeBusinessLedger(db, grants, filters, asOf, postedExpenditure);
  const currentMonth = asOf.slice(0, 7);
  const latest = await latestPostedMonth(db, grants, filters, currentMonth, postedExpenditure);
  if (!latest || latest === currentMonth) return summarizeBusinessLedger(db, grants, filters, asOf, postedExpenditure);
  const report = await summarizeBusinessLedger(db, grants, { ...filters, month: latest }, asOf, postedExpenditure);
  return { ...report, periods: { ...report.periods, calendarMonth: currentMonth, latestPosted: true } };
}

// Active subscriptions whose approved posted cost is attributed to the caller's scope, including shared
// organization-wide subscriptions that no single department owns.
function postedSubscriptionIds(db, grants, { buhId, divisionId, departmentId } = {}) {
  return restrictToOrganizationGrants(postedExpenditure(db, { buhId, divisionId, departmentId }), grants, ledgerOwnership)
    .distinct('s.id');
}

// The DEMO / PROJECTED view of the BUH dashboard. Returns null outside the dedicated fixture database, so the main
// database never exposes or mixes it. Without a month filter it opens on the latest demonstration month.
async function readBusinessDemoExpenditure(db, grants, filters = {}) {
  const fixture = await dashboardFinanceFixtureEnabled(db);
  if (!fixture && !sampleDataEnabled()) return null;
  const ledger = fixture ? buhDemoLedger : sampleLedger;
  const asOf = await readDatabaseUtcDate(db);
  const latestMonth = await latestPostedMonth(db, grants, {}, null, ledger);
  // SAMPLE rows are shown only to a BUH whose organization has some.
  if (!fixture && !latestMonth) return null;
  const scoped = filters.month == null && latestMonth ? { ...filters, month: latestMonth } : filters;
  const report = await summarizeBusinessLedger(db, grants, scoped, asOf, ledger);
  return fixture ? { ...report, source: 'demo', label: buhDemoLabel, notice: buhDemoNotice }
    : { ...report, source: 'sample', label: sampleLabel, notice: sampleNotice };
}

async function summarizeBusinessLedger(db, grants, { buhId, divisionId, departmentId, month } = {}, asOf, ledger) {
  const currentMonth = month == null ? asOf.slice(0, 7) : (month.length === 7 ? month : asOf.slice(0, 4) + '-' + month.padStart(2, '0'));
  const priorMonth = previousMonth(currentMonth);
  const yearStart = currentMonth.slice(0, 4) + '-01';
  // Filter against the ownership frozen into each approved posting.
  const inScope = (from, to) => restrictToOrganizationGrants(
    ledger(db, { buhId, divisionId, departmentId, from, to }),
    grants, { buh: 'l.buh_id', division: 'l.division_id', department: 'l.department_id' },
  );
  const currentScope = inScope(currentMonth, currentMonth);
  const earliestMonth = priorMonth < yearStart ? priorMonth : yearStart;
  const priorScope = inScope(priorMonth, priorMonth);
  const [series, departmentGroups, divisionGroups, buhGroups, categoryGroups, priorCategoryGroups,
    vendorGroups, subscriptionGroups, postedActive] = await Promise.all([
    monthly(db, inScope(earliestMonth, currentMonth)),
    ...Object.values(organizationReports).map(dim => groupOrganization(db, currentScope.clone().whereNotNull(dim.idColumn), dim)),
    groupCatalog(currentScope.clone(), catalogReports['category-expenditure']),
    groupCatalog(priorScope, catalogReports['category-expenditure']),
    groupCatalog(currentScope.clone(), catalogReports['vendor-expenditure']),
    groupCatalog(currentScope.clone(), { id: 's.id', name: 's.subscription_name' }),
    currentScope.where('s.status', 'active').countDistinct('s.id as count').first(),
  ]);
  const inMonth = selected => series.filter(row => row.month === selected).map(({ currency, amount }) => ({ currency, amount }));
  const current = inMonth(currentMonth);
  const previous = inMonth(priorMonth);
  const yearSeries = series.filter(row => row.month >= yearStart);
  const categories = catalogRows(categoryGroups, 'categoryId', 'categoryName', 'Uncategorized');
  const priorCategories = catalogRows(priorCategoryGroups, 'categoryId', 'categoryName', 'Uncategorized');
  return {
    status: series.length ? 'ready' : 'empty', asOf,
    periods: { currentMonth, previousMonth: priorMonth, yearStart },
    currentMonth: current, previousMonth: previous, yearToDate: sumByCurrency(yearSeries),
    monthChange: monthChanges(current, previous), monthly: yearSeries,
    departments: organizationRows(departmentGroups, organizationReports['department-expenditure']),
    divisions: organizationRows(divisionGroups, organizationReports['division-expenditure']),
    buhs: organizationRows(buhGroups, organizationReports['buh-expenditure']),
    categories, categoryComparison: compareCategories(categories, priorCategories),
    vendors: catalogRows(vendorGroups, 'vendorId', 'vendorName'), subscriptions: subscriptionGroups,
    postedActiveSubscriptions: { count: Number(postedActive.count), month: currentMonth },
  };
}

module.exports = { isOrganizationExpenditureReport, readFinancialReport, readBusinessExpenditure, readBusinessDemoExpenditure,
  readDashboardExpenditure, readPostedUnusedByCurrency, postedSubscriptionIds };
