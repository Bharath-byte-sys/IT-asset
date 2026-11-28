'use strict';

const { demoCondition, subscriptionScope } = require('../finance/financial-read.service.js');
const { restrictToOrganizationGrants } = require('./business-dashboard-scope.js');

function scopedDivisions(db, grants) {
  return restrictToOrganizationGrants(db('divisions as v'), grants, { buh: 'v.buh_id', division: 'v.id' });
}

function scopedDepartments(db, grants) {
  return restrictToOrganizationGrants(
    db('departments as d').innerJoin('divisions as v', 'v.id', 'd.division_id'),
    grants, { buh: 'v.buh_id', division: 'v.id', department: 'd.id' },
  );
}

async function loadBusinessDashboardScope(db, grants) {
  const divisions = await scopedDivisions(db, grants)
    .select('v.id', 'v.division_name as name')
    .orderBy('v.division_name').orderBy('v.id');
  const departments = await scopedDepartments(db, grants)
    .select('d.id', 'd.department_name as name', 'd.division_id as divisionId')
    .orderBy('d.department_name').orderBy('d.id');
  return { grants, divisions, departments };
}

async function hasBusinessDashboardFilterScope(db, grants, { buhId, divisionId, departmentId }) {
  if (buhId !== undefined && !grants.some(grant => grant.level === 'buh' && grant.id === buhId)) return false;
  if (departmentId !== undefined) {
    const department = scopedDepartments(db, grants).where('d.id', departmentId);
    if (divisionId !== undefined) department.where('v.id', divisionId);
    if (buhId !== undefined) department.where('v.buh_id', buhId);
    return Boolean(await department.first('d.id'));
  }
  if (divisionId === undefined) return true;
  const division = scopedDivisions(db, grants).where('v.id', divisionId);
  if (buhId !== undefined) division.where('v.buh_id', buhId);
  return Boolean(await division.first('v.id'));
}

async function loadBusinessActiveSubscriptions(db, grants, { buhId, divisionId, departmentId } = {}) {
  // Department and division ownership are inherited from their currently saved hierarchy.
  const scoped = subscriptionScope(db)
    .innerJoin('vendors as vnd', 'vnd.id', 's.vendor_id')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as v', 'v.id', db.raw(
      'CASE WHEN s.department_id IS NOT NULL THEN d.division_id ELSE s.division_id END',
    ))
    .where('s.status', 'active')
    .whereRaw('NOT ??', [demoCondition(db)]);
  const ownerBuh = db.raw('CASE WHEN s.department_id IS NOT NULL OR s.division_id IS NOT NULL THEN v.buh_id ELSE s.buh_id END');
  restrictToOrganizationGrants(scoped, grants, { buh: ownerBuh, division: 'v.id', department: 'd.id' });
  if (buhId !== undefined) scoped.whereRaw('?? = ?', [ownerBuh, buhId]);
  if (divisionId !== undefined) scoped.where('v.id', divisionId);
  if (departmentId !== undefined) scoped.where('d.id', departmentId);

  const items = await scoped
    .select('s.id', 's.subscription_name as subscriptionName', 's.status',
      'p.id as productId', 'p.product_name as productName', 'vnd.id as vendorId', 'vnd.vendor_name as vendorName',
      'pc.id as categoryId', 'pc.category_name as categoryName', 'd.id as departmentId', 'd.department_name as departmentName',
      'v.id as divisionId', 'v.division_name as divisionName')
    .orderBy('s.subscription_name').orderBy('s.id');
  return { status: items.length ? 'ready' : 'empty', items };
}

module.exports = { loadBusinessDashboardScope, hasBusinessDashboardFilterScope, loadBusinessActiveSubscriptions };
