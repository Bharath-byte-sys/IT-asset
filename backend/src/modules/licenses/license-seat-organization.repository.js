'use strict';

const { allocationStatusAt } = require('../reports/license-report-history.js');

function assignmentScope(db, column, snapshotColumn = column) {
  // Keep the whole effective hierarchy together, including missing levels.
  return db.raw('CASE WHEN membership.id IS NULL THEN ?? ELSE ?? END',
    ['assigned.' + snapshotColumn, 'membership.' + column]);
}

// `at` (an end-of-day UTC instant) selects seats assigned at that moment from the allocation event
// timeline; without it, seats are those currently assigned.
function assignedOrganizations(db, asOf, at = null) {
  // The correlated date lookup can otherwise scan all history for every assigned seat.
  const history = db.raw('?? AS ?? FORCE INDEX (??)', [
    'employee_organization_history', 'effective', 'idx_employee_org_history_start',
  ]);
  const effectiveMembership = db(history)
    .whereColumn('effective.employee_id', 'assigned.employee_id')
    .where('effective.effective_from', '<=', asOf)
    .where(end => end.whereNull('effective.effective_to').orWhere('effective.effective_to', '>', asOf))
    .select('effective.id').orderBy('effective.effective_from', 'desc').orderBy('effective.id', 'desc').limit(1);
  const assigned = db('license_allocations as assigned')
    .leftJoin('employee_organization_history as membership', 'membership.id', effectiveMembership);
  if (!at) return assigned.where('assigned.status', 'allocated').whereNotNull('assigned.active_seat_number');
  return assigned.where('assigned.allocated_at', '<=', at)
    .whereRaw("?? = 'allocated'", [allocationStatusAt(db, 'assigned.id', at)]);
}

module.exports = { assignedOrganizations, assignmentScope };
