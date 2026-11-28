# Notifications and scheduled jobs

The notification subsystem extends the approval-era `notification_logs` table in place. Approval notification IDs, foreign keys, payloads and unique delivery rules are retained; they are presented through the same central inbox as renewal, payment, license and capacity alerts.

## Data relationships

- `notification_logs.id` is the primary key.
- `notification_logs.recipient_user_id -> users.id` owns the row. Inbox reads and read-state writes always include this key.
- `notification_logs.approval_history_id -> approval_history.id` remains optional and unique per recipient for approval events.
- `(notification_logs.recipient_user_id, notification_logs.dedupe_key)` is unique for every event source.
- `source_module` plus `source_record_id` is a non-foreign-key reference because the source can be a subscription, term, invoice, pool, allocation, employee or approval request. The service creates this pair; clients cannot submit it.
- `subscription_invoices.payment_status` is nullable. Existing rows stay unclassified and are not payment-reminder candidates. Only an explicitly recorded `unpaid` row is eligible.
- `scheduled_job_state.job_key` is the primary key. Its watermark, failure fields and expiring lease make repeated runs, multiple backend processes and restart recovery safe.
- `app_settings.setting_key = notification_policy` stores an explicitly saved settings revision. Absence means renewal reminder defaults from Technical Design section 13.8 are effective, while payment and unused-capacity alerts remain unconfigured.

Notification content is immutable. The only permitted update is the one-way `read_at: null -> timestamp` transition; deletion is rejected by MySQL triggers.

## Recipient and trigger matrix

| Trigger | Type | Recipients | Dedupe anchor |
|---|---|---|---|
| Renewal reaches the next configured or term-specific notice window | `renewal_due` | Active permanent Admins, responsible IT Manager, active renewal owner account | term + notice day |
| Current term end date has passed without a completed renewal | `subscription_expired` | Active permanent Admins and responsible IT Manager | term |
| Explicitly unpaid invoice exceeds configured period | `payment_pending` | Active permanent Admins and responsible IT Manager | invoice |
| Allocation or reservation commits | `license_allocated` | Operator and responsible IT Manager | allocation |
| Revocation/reassignment commits | `license_revoked` | Operator and responsible IT Manager | allocation |
| Employee exit flags open assignments | `employee_exit_licenses` | Active permanent Admins and IT Managers with `licenses.view` | employee + exit date |
| Weekly active-pool unused capacity strictly exceeds the configured percentage | `unused_capacity` | Active permanent Admins and the responsible IT Manager | pool + scheduled week + threshold |
| Approval action commits | `approval_requested`, `approved`, `rejected`, `returned`, `withdrawn` | Existing approval recipients | approval history row |

Messages identify the operational record without invoice amounts, employee contact data, approval snapshots or credentials. Navigation is generated server-side. A renewal owner with a Business User account receives only `/dashboard/business-user`; no IT administration route is stored for that role.

## Settings and disabled policy behavior

`GET /api/v1/notifications` includes:

```json
{
  "configuration": {
    "paymentReminderConfigured": false,
    "unusedCapacityConfigured": false,
    "missing": [
      { "key": "paymentReminderDays", "message": "..." },
      { "key": "unusedCapacityThresholdPercent", "message": "..." }
    ]
  }
}
```

An Admin with `settings.manage` can use `GET/PUT /api/v1/notifications/settings`. The update is revision-checked and audited. Supported settings are:

- renewal reminder days (technical default `60, 30, 15, 7`);
- payment reminder days (`null` until authorized);
- unused-capacity threshold percentage (`null` until authorized);
- daily UTC time (technical default `00:15`);
- weekly UTC day/time (technical default Monday `00:45`).

No migration or seed enables payment or unused-capacity thresholds.

## Runtime and restart behavior

`src/server.js` starts the scheduler after the authenticated main Node.js backend begins listening and stops it when the HTTP server closes. The isolated License Demo explicitly does not start portfolio notification jobs. The scheduler wakes every minute, reads the current settings revision and executes due work:

- daily: renewal reminders, expiry checks and pending payments;
- weekly: unused-capacity thresholds.

Daily work catches up on the current UTC day after a restart. Renewal selection chooses the closest already-due notice window, so a missed exact-day run is delivered once without emitting every older reminder. Weekly work uses the most recent configured weekday/time, so a service started after that point catches up the missed week. The state row is locked before an expiring ten-minute lease is saved. A competing process skips a live lease; a restart may reclaim an expired lease. A successful watermark prevents another run for the same period, and deterministic notification keys remain a second line of duplicate protection. Failures save a timestamp and non-sensitive error code, release the lease, and are retried on the next scheduler tick.

Production should run exactly the same backend entry point (`node src/server.js`) under a supervisor. All instances may keep the scheduler enabled because the database lease is the concurrency authority. Host clocks must be synchronized to UTC. MySQL and the backend must be monitored for saved `last_failed_at` values; process logging records the complete server-side exception.

Tests call `runNotificationJobs` with a controlled `asOf` date. The isolated-MySQL suite covers reminder windows, unclassified versus unpaid invoices, active-pool metrics, recipient scope, duplicate keys, expired-lease recovery, live-lease exclusion, read ownership and database immutability.
