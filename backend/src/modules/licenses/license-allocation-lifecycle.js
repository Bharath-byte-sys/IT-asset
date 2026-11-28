'use strict';

const { getDatabase } = require('../../config/database.js');
const { logServerError } = require('../../config/server-error-log.js');
const { assignmentIsEligible, currentLicenseDate, elapsedCurrentTerm, historyEvent, openStatuses, readySubscription,
} = require('./license-allocation-mutations.js');

function dueCandidates(db, today, limit) {
  const eligible = db('subscription_license_pools as pool')
    .join('subscriptions as s', 's.id', 'pool.subscription_id')
    .join('license_types as lt', 'lt.id', 'pool.license_type_id')
    .join('employees as e', 'e.id', 'a.employee_id')
    .whereColumn('pool.id', 'a.license_pool_id').where({
      'pool.status': 'active', 's.status': 'active', 'lt.status': 'active', 'e.is_active': true,
    }).whereNull('e.exit_date').whereNotExists(elapsedCurrentTerm(db, 's.id', today)).select('pool.id');

  return db('license_allocations as a').whereIn('a.status', openStatuses)
    .where(due => {
      due.where('a.expiry_date', '<', today).orWhere(activate => {
        activate.where({ 'a.status': 'pending', 'a.pending_deallocation': false })
          .where('a.effective_date', '<=', today).whereExists(eligible);
      });
    })
    .select('a.id', 'a.license_pool_id as poolId').orderBy('a.id').limit(limit);
}

function dateFields(db) {
  return [
    'id', 'status', 'employee_id', 'pending_deallocation',
    db.raw("DATE_FORMAT(effective_date, '%Y-%m-%d') AS effectiveDate"),
    db.raw("DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiryDate"),
  ];
}

function dueEvent(allocation, today) {
  if (!allocation || !openStatuses.includes(allocation.status)) return null;
  if (allocation.expiryDate && allocation.expiryDate < today) return 'expired';
  if (allocation.status === 'pending' && !allocation.pending_deallocation && allocation.effectiveDate <= today) return 'activated';
  return null;
}

async function activateEligible(db, pool, employeeId, today) {
  const subscription = await readySubscription(db, pool.subscription_id, today);
  const type = await db('license_types').where({ id: pool.license_type_id }).first('status').forShare();
  const employee = await db('employees').where({ id: employeeId }).first('is_active', 'exit_date').forShare();
  return assignmentIsEligible(pool, subscription, type, employee);
}

async function advanceOne(db, { id, poolId }, today) {
  return db.transaction(async tx => {
    const pool = await tx('subscription_license_pools').where({ id: poolId })
      .first('status', 'subscription_id', 'license_type_id').forUpdate();
    if (!pool) return null;
    const row = tx('license_allocations').where({ id, license_pool_id: poolId });
    const candidate = await row.clone().first(...dateFields(tx));
    const expected = dueEvent(candidate, today);
    if (!expected) return null;

    // Activation needs the current employee lock before the reservation row.
    // An explicit exit takes the employee lock when flagging their assignments.
    if (expected === 'activated' && !await activateEligible(tx, pool, candidate.employee_id, today)) return null;
    const allocation = await row.clone().first(...dateFields(tx)).forUpdate();
    if (dueEvent(allocation, today) !== expected) return null;

    const previousStatus = allocation.status;
    const status = expected === 'expired' ? 'expired' : 'allocated';
    await row.update({ status, pending_deallocation: false });
    const remark = expected === 'expired' ? 'The recorded expiry date passed.' : 'The recorded effective date arrived.';
    await tx('license_allocation_history').insert(
      historyEvent(id, expected, null, remark, { previousStatus, newStatus: status }),
    );
    return expected;
  }, { isolationLevel: 'read committed' });
}

async function advanceLicenseAllocationLifecycle(db, { limit = 100 } = {}) {
  const today = await currentLicenseDate(db);
  const candidates = await dueCandidates(db, today, limit);
  const result = { activated: 0, expired: 0 };
  for (const candidate of candidates) {
    const event = await advanceOne(db, candidate, today);
    if (event) result[event]++;
  }
  return result;
}

function startLicenseAllocationLifecycle(database = getDatabase, { intervalMs = 30000,
  onError = error => logServerError('License lifecycle check failed.', error) } = {}) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await advanceLicenseAllocationLifecycle(database());
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  }
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

module.exports = { advanceLicenseAllocationLifecycle, startLicenseAllocationLifecycle };
