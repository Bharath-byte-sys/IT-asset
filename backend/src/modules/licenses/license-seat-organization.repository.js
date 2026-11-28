'use strict';

function assignmentScope(db, column, snapshotColumn = column) {
  // Keep the whole effective hierarchy together, including missing levels.
  return db.raw('CASE WHEN membership.id IS NULL THEN ?? ELSE ?? END',
    ['assigned.' + snapshotColumn, 'membership.' + column]);
}

function assignedOrganizations(db, asOf) {
  // The correlated date lookup can otherwise scan all history for every assigned seat.
  const history = db.raw('?? AS ?? FORCE INDEX (??)', [
    'employee_organization_history', 'effective', 'idx_employee_org_history_start',
  ]);
  const effectiveMembership = db(history)
    .whereColumn('effective.employee_id', 'assigned.employee_id')
    .where('effective.effective_from', '<=', asOf)
    .where(end => end.whereNull('effective.effective_to').orWhere('effective.effective_to', '>', asOf))
    .select('effective.id').orderBy('effective.effective_from', 'desc').orderBy('effective.id', 'desc').limit(1);
  return db('license_allocations as assigned')
    .leftJoin('employee_organization_history as membership', 'membership.id', effectiveMembership)
    .where('assigned.status', 'allocated').whereNotNull('assigned.active_seat_number');
}

module.exports = { assignedOrganizations, assignmentScope };
