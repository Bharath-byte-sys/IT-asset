'use strict';

const { getDatabase } = require('../../config/database.js');
const { listRolePermissions } = require('../auth/auth.repository.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { readOperationalLicenseMetrics } = require('../licenses/license-operational-metrics.js');

function loadDashboardPermissions(userId, role, permissions, developmentEmployeeCodeLogin) {
  return listRolePermissions(userId, role, permissions, developmentEmployeeCodeLogin);
}

async function hasOrganizationScope(userId, database = getDatabase) {
  try {
    return Boolean(await database()('user_organization_scopes')
      .where('user_id', userId)
      .first('id'));
  } catch (error) {
    if (error?.code === 'ER_NO_SUCH_TABLE') return false;
    throw error;
  }
}

async function loadManagerSummary(database = getDatabase) {
  const db = database();
  try {
    const domainCategory = 'Domain Registration';
    const totals = await operationalSubscriptions(db('subscriptions as s'))
      .join('products as p', join => join.on('p.id', 's.product_id').andOn('p.vendor_id', 's.vendor_id'))
      .leftJoin('product_categories as pc', 'pc.id', 'p.category_id')
      .first(
        db.raw('COUNT(*) AS subscriptionsTotal'),
        db.raw('COUNT(CASE WHEN s.status = ? THEN 1 END) AS subscriptionsDraft', ['draft']),
        db.raw('COUNT(CASE WHEN s.status = ? THEN 1 END) AS subscriptionsActive', ['active']),
        db.raw('COUNT(CASE WHEN pc.category_name = ? THEN 1 END) AS domainsTotal', [domainCategory]),
        db.raw('COUNT(CASE WHEN pc.category_name = ? AND s.status = ? THEN 1 END) AS domainsDraft', [domainCategory, 'draft']),
        db.raw('COUNT(CASE WHEN pc.category_name = ? AND s.status = ? THEN 1 END) AS domainsActive', [domainCategory, 'active']),
        db.raw('(SELECT COUNT(*) FROM vendors) AS vendorsTotal'),
      );
    return {
      subscriptions: { total: Number(totals.subscriptionsTotal), draft: Number(totals.subscriptionsDraft), active: Number(totals.subscriptionsActive) },
      domains: { total: Number(totals.domainsTotal), draft: Number(totals.domainsDraft), active: Number(totals.domainsActive) },
      vendors: { total: Number(totals.vendorsTotal) },
    };
  } catch (error) {
    if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') return null;
    throw error;
  }
}

async function loadDashboardLicenseMetrics(database = getDatabase) {
  try {
    return await readOperationalLicenseMetrics(database());
  } catch (error) {
    if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') return null;
    throw error;
  }
}

async function loadDashboardFinancialMetrics(database = getDatabase) {
  const { readDashboardFinancialSummary } = require('../finance/financial-read.service.js');
  try {
    return await readDashboardFinancialSummary(database());
  } catch (error) {
    if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') return null;
    throw error;
  }
}

module.exports = {
  loadDashboardPermissions, hasOrganizationScope, loadManagerSummary,
  loadDashboardLicenseMetrics, loadDashboardFinancialMetrics,
};
