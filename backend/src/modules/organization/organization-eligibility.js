'use strict';

function activeRecord(query, alias, status = 'active') {
  return query.where(alias + '.status', status).whereNull(alias + '.archived_at');
}

function eligibleBuh(query, alias) {
  return activeRecord(query, alias, 'Active');
}

function eligibleDivision(query, alias) {
  return eligibleBuh(activeRecord(query, alias)
    .join('buh_master as eligible_buh', 'eligible_buh.id', alias + '.buh_id'), 'eligible_buh');
}

function eligibleDepartment(query, alias) {
  return eligibleDivision(activeRecord(query, alias)
    .join('divisions as eligible_division', 'eligible_division.id', alias + '.division_id'), 'eligible_division');
}

function eligibleCostCenter(query, alias) {
  return eligibleDepartment(activeRecord(query, alias)
    .join('departments as eligible_department', 'eligible_department.id', alias + '.department_id'), 'eligible_department');
}

module.exports = { eligibleBuh, eligibleDivision, eligibleDepartment, eligibleCostCenter };
