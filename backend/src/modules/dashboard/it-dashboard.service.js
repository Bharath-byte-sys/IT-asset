'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { readDashboardPortfolioFinancials } = require('../finance/financial-read.service.js');
const { readDashboardExpenditure } = require('../reports/official-expenditure.repository.js');
const { readRenewalCalendar } = require('../renewals/renewal.repository.js');
const { loadDashboardPermissions } = require('./dashboard.repository.js');
const { getDashboardPolicy } = require('./dashboard.validation.js');
const { readItDashboardQuery, resolveItDashboardPeriods, validateItDashboardOptions } = require('./it-dashboard-filters.js');
const { readItDashboardFilterOptions, readItDashboardPortfolio, countActiveVendors, readItDashboardSeats } =
  require('./it-dashboard.repository.js');

const staffRoles = ['admin', 'it_manager'];

function forbidden() {
  return new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
}

function renewalView({ subscriptionId, subscriptionName, vendorName, renewalDate, daysUntilRenewal, renewalStatus, termId, isDemo }) {
  return { subscriptionId, subscriptionName, vendorName, renewalDate, daysUntilRenewal, renewalStatus, termId, isDemo };
}

function statusOf(items) {
  return items.length ? 'ready' : 'empty';
}

function createItDashboardService({ database = getDatabase, loadPermissions = loadDashboardPermissions } = {}) {
  return {
    async getOverview(session, role, query = {}) {
      if (!staffRoles.includes(role) || session?.user?.role !== role
          || session.passwordChangeRequired || session.developmentEmployeeCodeLogin) throw forbidden();
      const { permission } = getDashboardPolicy(role);
      const grants = new Set(await loadPermissions(session.user.id, role,
        [permission, 'subscriptions.view', 'licenses.view', 'reports.view'], false));
      if (!grants.has(permission)) throw forbidden();
      const mayReadSubscriptions = role === 'admin' || grants.has('subscriptions.view');
      const mayReadLicenses = grants.has('licenses.view');
      const mayReadExpenditure = role === 'admin' || (mayReadSubscriptions && grants.has('reports.view'));
      const cohortFilters = readItDashboardQuery(query);
      try {
        return await database().transaction(async db => {
          const { asOf } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first();
          const { applied, historical, invoicePeriod } = resolveItDashboardPeriods(cohortFilters, asOf);
          const filterOptions = await readItDashboardFilterOptions(db, { asOf, filters: applied,
            mayReadSubscriptions, mayReadLicenses, mayReadExpenditure });
          if (mayReadSubscriptions || mayReadLicenses) validateItDashboardOptions(cohortFilters, filterOptions);

          const subscriptions = mayReadSubscriptions || mayReadLicenses
            ? await readItDashboardPortfolio(db, cohortFilters, asOf) : [];
          const subscriptionIds = subscriptions.map(row => Number(row.id));
          const seats = mayReadLicenses ? await readItDashboardSeats(db, subscriptionIds) : null;
          const license = seats && { ...seats.totals, status: statusOf(seats.items) };
          let operational = { status: 'forbidden', ...(license && { license }) };
          let financial = { status: 'forbidden' };
          let renewals = { status: 'forbidden', items: [] };
          if (mayReadSubscriptions) {
            const [vendors, calendar, contractCosts] = await Promise.all([
              countActiveVendors(db, cohortFilters, asOf),
              readRenewalCalendar(db, { ...cohortFilters, portfolio: true, status: cohortFilters.status ?? 'active' }, asOf,
                { scheduleOnly: true }),
              readDashboardPortfolioFinancials(db, { asOf, subscriptionIds, invoicePeriod, licenseItems: seats?.items }),
            ]);
            const upcoming = calendar.rows.map(renewalView);
            renewals = { status: statusOf(upcoming), items: upcoming };
            operational = {
              status: vendors > 0 || subscriptions.length > 0 ? 'ready' : 'empty', activeVendors: vendors,
              activeSubscriptions: subscriptions.filter(row => row.status === 'active').length,
              activeDemoSubscriptions: contractCosts.excludedDemoCount,
              expiredSubscriptions: subscriptions.filter(row => row.status === 'expired').length,
              renewalsDue30: calendar.summary.dueWithin30, ...(license && { license }),
            };
            const forecastByCurrency = calendar.summary.expectedByCurrency;
            const allCosts = [contractCosts.recurringByCurrency, contractCosts.invoiceByCurrency,
              contractCosts.oneTimeByCurrency, contractCosts.unusedLicenseByCurrency, forecastByCurrency];
            financial = { status: allCosts.some(rows => rows.length) ? 'ready' : 'empty', ...contractCosts, forecastByCurrency };
          }
          const expenditure = mayReadExpenditure
            ? await readDashboardExpenditure(db, { ...cohortFilters, ...historical }) : {
              status: 'forbidden', monthly: [], buhs: [], divisions: [], departments: [], vendors: [], categories: [], byCurrency: [],
            };
          return {
            asOf, filters: applied, filterOptions, operational, financial,
            charts: { expenditure, license: license ? { ...license, items: seats.items } : { status: 'forbidden', items: [] }, renewals },
          };
        }, { readOnly: true });
      } catch (error) {
        if (!['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error?.code)) throw error;
        throw new AuthError(503, 'DASHBOARD_UNAVAILABLE', 'Dashboard records are unavailable.');
      }
    },
  };
}

module.exports = { createItDashboardService };
