'use strict';

const { assignedOrganizations, assignmentScope } = require('../licenses/license-seat-organization.repository.js');

const organizationFields = ['buhId', 'divisionId', 'departmentId'];

function addOwnerFilters(db, query, filters, alias) {
  const department = alias + '.department_id';
  const savedDivision = alias + '.division_id';
  const division = db.raw('CASE WHEN ?? IS NOT NULL THEN (SELECT division_id FROM departments WHERE id = ??) ELSE ?? END',
    [department, department, savedDivision]);
  if (filters.departmentId != null) query.where(department, filters.departmentId);
  if (filters.divisionId != null) query.whereRaw('?? = ?', [division, filters.divisionId]);
  if (filters.buhId != null) {
    const buh = db.raw('CASE WHEN ?? IS NOT NULL OR ?? IS NOT NULL THEN (SELECT buh_id FROM divisions WHERE id = ??) ELSE ?? END',
      [department, savedDivision, division, alias + '.buh_id']);
    query.whereRaw('?? = ?', [buh, filters.buhId]);
  }
  return query;
}

function consumingOrganization(db, filters, asOf, alias) {
  const query = assignedOrganizations(db, asOf)
    .join('subscription_license_pools as organization_pool', 'organization_pool.id', 'assigned.license_pool_id')
    .join('license_types as organization_type', 'organization_type.id', 'organization_pool.license_type_id')
    .where({ 'organization_pool.status': 'active', 'organization_type.status': 'active' })
    .whereColumn('organization_pool.subscription_id', alias + '.id')
    .select(db.raw('1'));
  for (const [field, column] of [['buhId', 'buh_id'], ['divisionId', 'division_id'], ['departmentId', 'department_id']]) {
    if (filters[field] != null) query.whereRaw('?? = ?', [assignmentScope(db, column), filters[field]]);
  }
  return query;
}

function filterDashboardSubscriptions(db, query, filters, asOf, alias = 's') {
  if (filters.vendorId != null) query.where(alias + '.vendor_id', filters.vendorId);
  if (filters.status != null) query.where(alias + '.status', filters.status);
  if (organizationFields.some(field => filters[field] != null)) {
    query.where(scope => scope.where(owner => addOwnerFilters(db, owner, filters, alias))
      .orWhere(consuming => consuming.where(alias + '.status', 'active')
        .whereExists(consumingOrganization(db, filters, asOf, alias))));
  }
  return query;
}

module.exports = { filterDashboardSubscriptions, organizationFields };
