'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');
const { demoCondition } = require('../finance/financial-read.service.js');

const { randomUUID } = require('node:crypto');
const { getDatabase } = require('../../config/database.js');
const { logServerError } = require('../../config/server-error-log.js');
const { readOperationalPoolMetrics } = require('../licenses/license-operational-metrics.js');
const { createSubscriptionLifecycleService } = require('../subscription-lifecycle/subscription-lifecycle.service.js');
const { activeNotificationUsers, writeNotifications } = require('./notification.repository.js');
const { readNotificationPolicy, weekDays } = require('./notification-policy.js');

const jobKeys = Object.freeze({
  renewal: 'notification_renewal_reminders', expiry: 'notification_subscription_expiry',
  payment: 'notification_pending_payments', unused: 'notification_unused_capacity',
});

function isoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) ||
      Number.isNaN(Date.parse(value + 'T00:00:00.000Z'))) throw new TypeError('asOf must be an ISO calendar date.');
  return value;
}

async function recipientDirectory(db) {
  const rows = await activeNotificationUsers(db).select('u.id', 'u.employee_id as employeeId', 'role.code as role').orderBy('u.id');
  return rows.map(row => ({ id: Number(row.id), employeeId: Number(row.employeeId), role: row.role }));
}

function recipients(directory, { admins = true, managers = false, userIds = [], employeeIds = [] } = {}) {
  const users = new Set(userIds.filter(value => value != null).map(Number));
  const employees = new Set(employeeIds.filter(value => value != null).map(Number));
  return directory.filter(item => (admins && item.role === 'admin') || (managers && item.role === 'it_manager') ||
    users.has(item.id) || employees.has(item.employeeId)).map(({ id, role }) => ({ id, role }));
}

function reminderThreshold(daysRemaining, configured, ownNotice) {
  const thresholds = [...new Set([...configured, ...(Number(ownNotice) > 0 ? [Number(ownNotice)] : [])])]
    .filter(value => value >= daysRemaining).sort((a, b) => a - b);
  return thresholds[0] ?? null;
}

function currentRenewalRows(db, asOf) {
  const latest = db('subscription_renewals').select('subscription_term_id').max('id as renewal_id')
    .groupBy('subscription_term_id').as('latest_renewal');
  return db('subscription_terms as t').join('subscriptions as s', 's.id', 't.subscription_id')
    .leftJoin(latest, 'latest_renewal.subscription_term_id', 't.id')
    .leftJoin('subscription_renewals as r', 'r.id', 'latest_renewal.renewal_id')
    .whereRaw("TRIM(t.status) = 'current'").whereIn('s.status', ['active', 'suspended'])
    // SAMPLE (SMP-) and DEMO subscriptions never produce scheduled notifications.
    .whereRaw('NOT ??', [demoCondition(db)])
    .where(function latestRenewalIsOpen() {
      this.whereNull('r.id').orWhereNotIn('r.renewal_status', ['renewed', 'cancelled']);
    })
    .whereRaw('COALESCE(r.renewal_date, t.renewal_date, t.end_date) IS NOT NULL')
    .select('t.id as termId', 's.id as subscriptionId', 's.subscription_name as subscriptionName',
      's.responsible_it_manager_user_id as responsibleManagerUserId', 's.owner_employee_id as ownerEmployeeId',
      't.renewal_notice_days as ownNoticeDays',
      db.raw("DATE_FORMAT(COALESCE(r.renewal_date, t.renewal_date, t.end_date), '%Y-%m-%d') AS dueDate"),
      db.raw('DATEDIFF(COALESCE(r.renewal_date, t.renewal_date, t.end_date), ?) AS daysRemaining', [asOf]))
    .having('daysRemaining', '>=', 0).orderBy('t.id');
}

async function runRenewalReminders(db, asOf, policy) {
  const [rows, directory] = await Promise.all([currentRenewalRows(db, asOf), recipientDirectory(db)]);
  let candidates = 0;
  for (const row of rows) {
    const threshold = reminderThreshold(Number(row.daysRemaining), policy.renewalReminderDays, row.ownNoticeDays);
    if (threshold == null) continue;
    candidates++;
    await writeNotifications(db, {
      recipients: recipients(directory, { userIds: [row.responsibleManagerUserId], employeeIds: [row.ownerEmployeeId] }),
      type: 'renewal_due', title: 'Subscription renewal approaching',
      message: row.subscriptionName + ' is due for renewal on ' + row.dueDate + '.',
      sourceModule: 'renewals', sourceRecordId: row.termId,
      dedupeKey: 'renewal_due:term:' + row.termId + ':notice:' + threshold,
      target: 'renewals', payload: { termId: String(row.termId), dueDate: row.dueDate, noticeDays: threshold },
    });
  }
  return { candidates };
}

async function runExpiryNotifications(db, asOf) {
  const [rows, directory] = await Promise.all([
    db('subscription_terms as t').join('subscriptions as s', 's.id', 't.subscription_id')
      .whereRaw("TRIM(t.status) = 'current'").whereIn('s.status', ['active', 'suspended', 'expired'])
      .whereRaw('NOT ??', [demoCondition(db)])
      .whereNotNull('t.end_date').where('t.end_date', '<', asOf)
      .whereNotExists(db('subscription_renewals as completed').whereColumn('completed.subscription_term_id', 't.id')
        .where('completed.renewal_status', 'renewed').select('completed.id'))
      .select('t.id as termId', 's.id as subscriptionId', 's.subscription_name as subscriptionName',
        's.responsible_it_manager_user_id as responsibleManagerUserId',
        db.raw("DATE_FORMAT(t.end_date, '%Y-%m-%d') AS endDate")).orderBy('t.id'),
    recipientDirectory(db),
  ]);
  // During a rolling deployment, the previous schema still supports the notice.
  const lifecycle = await db.schema.hasColumn('subscriptions', 'cancelled_on')
    ? createSubscriptionLifecycleService(() => db) : null;
  let transitioned = 0;
  for (const row of rows) {
    if (lifecycle) {
      if (await lifecycle.expireDue(row.subscriptionId, row.termId, asOf)) transitioned++;
      continue;
    }
    await writeNotifications(db, {
      recipients: recipients(directory, { userIds: [row.responsibleManagerUserId] }),
      type: 'subscription_expired', title: 'Subscription expired',
      message: row.subscriptionName + ' reached its recorded end date on ' + row.endDate + '.',
      sourceModule: 'subscriptions', sourceRecordId: row.subscriptionId,
      dedupeKey: 'subscription_expired:term:' + row.termId,
      target: 'renewals', payload: { termId: String(row.termId), endDate: row.endDate },
    });
  }
  return { candidates: rows.length, transitioned };
}

async function runPaymentReminders(db, asOf, policy) {
  if (policy.paymentReminderDays == null) return { candidates: 0, configured: false };
  const [rows, directory] = await Promise.all([
    officialOnly(db('subscription_invoices as invoice'), 'invoice').join('subscriptions as s', 's.id', 'invoice.subscription_id')
      .where('invoice.payment_status', 'unpaid').whereNotNull('invoice.invoice_date')
      .whereRaw('DATEDIFF(?, COALESCE(invoice.payment_due_date, invoice.invoice_date)) >= ?',
        [asOf, policy.paymentReminderDays])
      .whereNotIn('s.status', ['draft', 'pending_approval', 'cancelled', 'archived'])
      .whereRaw('NOT ??', [demoCondition(db)])
      .select('invoice.id as invoiceId', 's.id as subscriptionId', 's.subscription_name as subscriptionName',
        's.responsible_it_manager_user_id as responsibleManagerUserId',
        db.raw("DATE_FORMAT(invoice.invoice_date, '%Y-%m-%d') AS invoiceDate"),
        db.raw("DATE_FORMAT(invoice.payment_due_date, '%Y-%m-%d') AS paymentDueDate")).orderBy('invoice.id'),
    recipientDirectory(db),
  ]);
  for (const row of rows) {
    await writeNotifications(db, {
      recipients: recipients(directory, { userIds: [row.responsibleManagerUserId] }),
      type: 'payment_pending', title: 'Subscription payment pending',
      message: 'A recorded invoice for ' + row.subscriptionName + ' remains unpaid beyond the configured reminder period.',
      sourceModule: 'subscription_invoices', sourceRecordId: row.invoiceId,
      dedupeKey: 'payment_pending:invoice:' + row.invoiceId,
      target: 'subscriptions', payload: { invoiceId: String(row.invoiceId) },
    });
  }
  return { candidates: rows.length, configured: true };
}

function exceedsThreshold(pool, threshold) {
  if (pool.purchasedSeats === 0) return false;
  const hundredths = BigInt(Math.round(Number(threshold) * 100));
  return BigInt(pool.availableSeats) * 10000n > BigInt(pool.purchasedSeats) * hundredths;
}

async function runUnusedCapacityAlerts(db, asOf, runFor, policy) {
  if (policy.unusedCapacityThresholdPercent == null) return { candidates: 0, configured: false };
  const [pools, directory] = await Promise.all([readOperationalPoolMetrics(db), recipientDirectory(db)]);
  const demoIds = new Set((await db('subscriptions as s').whereRaw('??', [demoCondition(db)]).select('s.id')).map(row => Number(row.id)));
  const above = pools.filter(pool => !demoIds.has(Number(pool.subscriptionId))
    && exceedsThreshold(pool, policy.unusedCapacityThresholdPercent));
  for (const pool of above) {
    await writeNotifications(db, {
      recipients: recipients(directory, { userIds: [pool.responsibleManagerUserId] }),
      type: 'unused_capacity', title: 'Unused license capacity threshold exceeded',
      message: pool.subscriptionName + ' has unused capacity above the configured threshold.',
      sourceModule: 'subscription_license_pools', sourceRecordId: pool.poolId,
      dedupeKey: 'unused_capacity:pool:' + pool.poolId + ':week:' + runFor + ':threshold:' +
        Math.round(Number(policy.unusedCapacityThresholdPercent) * 100),
      target: 'allocations', payload: {
        poolId: String(pool.poolId), checkedOn: asOf, purchasedSeats: pool.purchasedSeats,
        assignedSeats: pool.assignedSeats, pendingReservations: pool.pendingReservations,
        occupiedSeats: pool.occupiedSeats, availableSeats: pool.availableSeats,
        unusedCapacityPercentage: pool.unusedCapacityPercentage,
      },
    });
  }
  return { candidates: above.length, configured: true };
}

async function acquireLease(db, jobKey, runFor, force) {
  await db('scheduled_job_state').insert({ job_key: jobKey, updated_at: db.raw('UTC_TIMESTAMP(3)') })
    .onConflict('job_key').ignore();
  const owner = randomUUID();
  return db.transaction(async tx => {
    const row = await tx('scheduled_job_state').where('job_key', jobKey).first(
      tx.raw("DATE_FORMAT(last_succeeded_for, '%Y-%m-%d') AS lastSucceededFor"),
      tx.raw('(lease_expires_at IS NOT NULL AND lease_expires_at > UTC_TIMESTAMP(3)) AS leased'),
    ).forUpdate();
    if (Number(row.leased) === 1 || (!force && row.lastSucceededFor != null && row.lastSucceededFor >= runFor)) return null;
    await tx('scheduled_job_state').where('job_key', jobKey).update({
      last_started_for: runFor, last_started_at: tx.raw('UTC_TIMESTAMP(3)'), last_error: null,
      lease_owner: owner, lease_expires_at: tx.raw('DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE)'),
      updated_at: tx.raw('UTC_TIMESTAMP(3)'),
    });
    return owner;
  });
}

async function finishLease(db, jobKey, owner, runFor, error) {
  const values = error ? {
    last_failed_at: db.raw('UTC_TIMESTAMP(3)'), last_error: 'Job failed: ' + String(error.code ?? error.name ?? 'ERROR').slice(0, 480),
  } : {
    last_succeeded_for: runFor, last_succeeded_at: db.raw('UTC_TIMESTAMP(3)'), last_error: null,
  };
  await db('scheduled_job_state').where({ job_key: jobKey, lease_owner: owner }).update({
    ...values, lease_owner: null, lease_expires_at: null, updated_at: db.raw('UTC_TIMESTAMP(3)'),
  });
}

async function runLeasedJob(db, jobKey, runFor, force, operation) {
  const owner = await acquireLease(db, jobKey, runFor, force);
  if (!owner) return { jobKey, status: 'skipped' };
  try {
    const result = await operation();
    await finishLease(db, jobKey, owner, runFor);
    return { jobKey, status: 'completed', ...result };
  } catch (error) {
    await finishLease(db, jobKey, owner, runFor, error);
    throw error;
  }
}

async function runNotificationJobs(db, { asOf, weeklyRunFor = asOf, jobs = Object.values(jobKeys), force = false } = {}) {
  const day = isoDate(asOf);
  const weekly = isoDate(weeklyRunFor);
  const policy = await readNotificationPolicy(db);
  const operations = {
    [jobKeys.renewal]: () => runRenewalReminders(db, day, policy),
    [jobKeys.expiry]: () => runExpiryNotifications(db, day),
    [jobKeys.payment]: () => runPaymentReminders(db, day, policy),
    [jobKeys.unused]: () => runUnusedCapacityAlerts(db, day, weekly, policy),
  };
  const results = [];
  for (const jobKey of jobs) {
    if (!operations[jobKey]) throw new TypeError('Unknown notification job: ' + jobKey);
    results.push(await runLeasedJob(db, jobKey, jobKey === jobKeys.unused ? weekly : day, force, operations[jobKey]));
  }
  return { asOf: day, policyRevision: policy.revision, configuration: policy.configuration, jobs: results };
}

function utcParts(now) {
  const iso = now.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), weekDay: now.getUTCDay() };
}

function mostRecentWeeklyDate(now, policy) {
  const { weekDay, time } = utcParts(now);
  const targetDay = weekDays.indexOf(policy.weeklyScheduleUtc.day);
  let offset = (weekDay - targetDay + 7) % 7;
  if (offset === 0 && time < policy.weeklyScheduleUtc.time) offset = 7;
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset));
  return target.toISOString().slice(0, 10);
}

function startNotificationScheduler(database = getDatabase, { intervalMs = 60000, now = () => new Date(),
  onError = error => logServerError('Notification scheduled job failed.', error) } = {}) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const db = database();
      const policy = await readNotificationPolicy(db);
      const current = now();
      const { date, time } = utcParts(current);
      if (time >= policy.dailyScheduleUtc) {
        await runNotificationJobs(db, { asOf: date, jobs: [jobKeys.renewal, jobKeys.expiry, jobKeys.payment] });
      }
      const weeklyRunFor = mostRecentWeeklyDate(current, policy);
      await runNotificationJobs(db, { asOf: date, weeklyRunFor, jobs: [jobKeys.unused] });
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

module.exports = {
  jobKeys, reminderThreshold, exceedsThreshold, runRenewalReminders, runExpiryNotifications,
  runPaymentReminders, runUnusedCapacityAlerts, runNotificationJobs, startNotificationScheduler, mostRecentWeeklyDate,
};
