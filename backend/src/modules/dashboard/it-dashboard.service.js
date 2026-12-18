'use strict';

const { getDatabase } = require('../../config/database.js');
const { readDashboardFinanceContext, fixtureNotice } = require('../../config/dashboard-finance-fixture.js');
const { AuthError } = require('../auth/auth.service.js');
const { readDashboardRecurringCosts } = require('../finance/financial-read.service.js');
const { canReadDirectExpenses, combineRecurringCosts, readCurrentVendorExpenses } = require('../finance/vendor-billing-expenses.repository.js');
const { readDashboardExpenditure } = require('../reports/official-expenditure.repository.js');
const { readRenewalCalendar } = require('../renewals/renewal.repository.js');
const { loadDashboardPermissions } = require('./dashboard.repository.js');
const { getDashboardPolicy } = require('./dashboard.validation.js');
const { codesAreProtected } = require('../organization/buh-display-label.js');
const { readItDashboardQuery, resolveItDashboardPeriods, validateItDashboardOptions } = require('./it-dashboard-filters.js');
const {
  readItDashboardFilterOptions, readItDashboardPortfolio, hasGenuinePortfolioFinancialHistory, countActiveVendors, readItDashboardSeats,
} = require('./it-dashboard.repository.js');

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
  async function readAccess(session, role) {
    if (!staffRoles.includes(role) || session?.user?.role !== role || session.passwordChangeRequired
        || session.developmentEmployeeCodeLogin || session.developmentPreview) throw forbidden();
    const { permission } = getDashboardPolicy(role);
    const grants = new Set(await loadPermissions(session.user.id, role,
      [permission, 'subscriptions.view', 'licenses.view', 'reports.view'], false));
    if (!grants.has(permission)) throw forbidden();
    const mayReadSubscriptions = role === 'admin' || grants.has('subscriptions.view');
    return {
      mayReadSubscriptions, mayReadLicenses: grants.has('licenses.view'),
      mayReadExpenditure: role === 'admin' || (mayReadSubscriptions && grants.has('reports.view')),
    };
  }

  return {
    async getOverview(session, role, query = {}) {
      const { mayReadSubscriptions, mayReadLicenses, mayReadExpenditure } = await readAccess(session, role);
      const cohortFilters = readItDashboardQuery(query);
      try {
        return await database().transaction(async db => {
          const { asOf, fixtureFinance } = await readDashboardFinanceContext(db);
          const { applied, historical } = resolveItDashboardPeriods(cohortFilters, asOf);
          const filterOptions = await readItDashboardFilterOptions(db, { asOf, filters: applied,
            mayReadSubscriptions, mayReadLicenses, mayReadExpenditure, hideEmployeeCodes: codesAreProtected(session) });
          if (mayReadSubscriptions || mayReadLicenses) validateItDashboardOptions(cohortFilters, filterOptions);

          const subscriptions = mayReadSubscriptions || mayReadLicenses
            ? await readItDashboardPortfolio(db, cohortFilters, asOf) : [];
          const subscriptionIds = subscriptions.map(row => Number(row.id));
          const seats = mayReadLicenses ? await readItDashboardSeats(db, subscriptionIds) : null;
          const { pending, utilization, unallocatedPercentage, ...capacity } = seats?.totals ?? {};
          const license = seats && { ...capacity, unallocatedPercentage, status: statusOf(seats.items) };
          const licenseChart = seats
            ? { ...capacity, pending, utilization, status: license.status, items: seats.items }
            : { status: 'forbidden', items: [] };
          let operational = { status: 'forbidden', ...(license && { license }) };
          let financial = { status: 'forbidden' };
          let renewals = { status: 'forbidden', items: [] };
          if (mayReadSubscriptions) {
            const [vendors, calendar, contractCosts, directCosts] = await Promise.all([
              countActiveVendors(db, cohortFilters, asOf),
              readRenewalCalendar(db, { ...cohortFilters, portfolio: true, status: cohortFilters.status ?? 'active' }, asOf,
                { scheduleOnly: true }),
              readDashboardRecurringCosts(db, { asOf, subscriptionIds, fixtureFinance }),
              canReadDirectExpenses(cohortFilters) ? readCurrentVendorExpenses(db, asOf, cohortFilters) : [],
            ]);
            const upcoming = calendar.rows.map(renewalView);
            renewals = { status: statusOf(upcoming), items: upcoming };
            operational = {
              status: vendors > 0 || subscriptions.length > 0 ? 'ready' : 'empty', activeVendors: vendors,
              activeSubscriptions: subscriptions.filter(row => row.status === 'active').length,
              activeDemoSubscriptions: contractCosts.excludedDemoCount + (contractCosts.includedFixtureCount ?? 0),
              expiredSubscriptions: subscriptions.filter(row => row.status === 'expired').length,
              renewalsDue30: calendar.summary.dueWithin30, ...(license && { license }),
            };
            const recurringByCurrency = directCosts.length
              ? combineRecurringCosts(contractCosts.recurringByCurrency, directCosts) : contractCosts.recurringByCurrency;
            financial = {
              status: statusOf(recurringByCurrency), ...contractCosts, recurringByCurrency,
              ...(directCosts.length > 0 && { directVendorCount: directCosts.length }),
              draftCount: subscriptions.filter(row => row.status === 'draft').length,
            };
          }
          const expenditure = mayReadExpenditure
            ? await readDashboardExpenditure(db, { ...cohortFilters, ...historical }, fixtureFinance, asOf) : {
              status: 'forbidden', monthly: [], buhs: [], divisions: [], departments: [], vendors: [], categories: [],
            };
          if (expenditure.status === 'empty') {
            const hasFinancialHistory = await hasGenuinePortfolioFinancialHistory(db, subscriptionIds, historical, fixtureFinance);
            expenditure.emptyReason = hasFinancialHistory ? 'no_approved_postings' : 'no_financial_history';
          }
          return {
            asOf, filters: applied, filterOptions, operational, financial,
            ...(fixtureFinance && { environmentNotice: fixtureNotice }),
            charts: { expenditure, license: licenseChart, renewals },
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
