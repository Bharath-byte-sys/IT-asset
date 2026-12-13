'use strict';

const { demoCondition, subscriptionScope } = require('../finance/financial-read.service.js');
const { restrictToOrganizationGrants } = require('./business-dashboard-scope.js');
const { postedSubscriptionIds } = require('../reports/official-expenditure.repository.js');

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

// Department and division ownership are inherited from their currently saved hierarchy. With includePosted, a
// subscription also counts when approved posted cost is attributed to the scope (a shared organization-wide
// subscription split across departments has no single owner).
function scopedSubscriptions(db, grants, { buhId, divisionId, departmentId }, { includePosted = false } = {}) {
  const scoped = subscriptionScope(db, { includeDomains: true })
    .innerJoin('vendors as vnd', 'vnd.id', 's.vendor_id')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as v', 'v.id', db.raw(
      'CASE WHEN s.department_id IS NOT NULL THEN d.division_id ELSE s.division_id END',
    ))
    .whereRaw('NOT ??', [demoCondition(db)]);
  const ownerBuh = db.raw('CASE WHEN s.department_id IS NOT NULL OR s.division_id IS NOT NULL THEN v.buh_id ELSE s.buh_id END');
  return scoped.where(visible => {
    visible.where(owned => {
      restrictToOrganizationGrants(owned, grants, { buh: ownerBuh, division: 'v.id', department: 'd.id' });
      if (buhId !== undefined) owned.whereRaw('?? = ?', [ownerBuh, buhId]);
      if (divisionId !== undefined) owned.where('v.id', divisionId);
      if (departmentId !== undefined) owned.where('d.id', departmentId);
    });
    if (includePosted) visible.orWhereIn('s.id', postedSubscriptionIds(db, grants, { buhId, divisionId, departmentId }));
  });
}

async function loadBusinessActiveSubscriptions(db, grants, filters = {}) {
  const items = await scopedSubscriptions(db, grants, filters, { includePosted: true }).where('s.status', 'active')
    .select('s.id', 's.subscription_name as subscriptionName', 's.status',
      'p.id as productId', 'p.product_name as productName', 'vnd.id as vendorId', 'vnd.vendor_name as vendorName',
      'pc.id as categoryId', 'pc.category_name as categoryName', 'd.id as departmentId', 'd.department_name as departmentName',
      'v.id as divisionId', 'v.division_name as divisionName')
    .orderBy('s.subscription_name').orderBy('s.id');
  // The dashboard exposes only a count for Drafts. Both counts use the same organization and category scope.
  const drafts = await scopedSubscriptions(db, grants, filters)
    .where('s.status', 'draft').count('s.id as n').first();
  return { status: items.length ? 'ready' : 'empty', items, draftCount: Number(drafts?.n ?? 0) };
}

module.exports = { loadBusinessDashboardScope, hasBusinessDashboardFilterScope, loadBusinessActiveSubscriptions };
