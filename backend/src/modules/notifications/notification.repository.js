'use strict';

const { getDatabase } = require('../../config/database.js');

function utcColumn(db, column, alias) {
  return db.raw("DATE_FORMAT(??, '%Y-%m-%dT%H:%i:%s.%fZ') AS ??", [column, alias]);
}

function json(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function navigationPath(role, target) {
  const home = role === 'admin' ? '/dashboard/admin' : role === 'it_manager' ? '/dashboard/it-manager' : '/dashboard/business-user';
  const suffixes = {
    approvals: '/subscriptions/approval-requests', renewals: '/subscriptions/renewals',
    subscriptions: '/subscriptions', allocations: '/licenses/allocations', exitQueue: '/licenses/exit-queue',
  };
  return role === 'business_user' ? home : home + (suffixes[target] ?? '');
}

function activeNotificationUsers(db) {
  return db('users as u').join('roles as role', 'role.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
    .where({ 'u.status': 'active', 'e.is_active': true,
      'u.password_change_required': false }).whereNull('u.temporary_password_expires_at').whereNull('e.exit_date');
}

function activeStaff(db) {
  return activeNotificationUsers(db).whereIn('role.code', ['admin', 'it_manager']);
}

async function eligibleRecipientIds(db, {
  includeAdmins = false, includeManagers = false, userIds = [], employeeIds = [], permission,
} = {}) {
  const query = activeStaff(db).distinct('u.id');
  if (permission) {
    query.whereExists(db('role_permissions as grant').join('permissions as p', 'p.id', 'grant.permission_id')
      .whereColumn('grant.role_id', 'u.role_id').where('p.code', permission).select('p.id'));
  }
  query.where(group => {
    let clauses = 0;
    if (includeAdmins) { group.orWhere('role.code', 'admin'); clauses++; }
    if (includeManagers) { group.orWhere('role.code', 'it_manager'); clauses++; }
    if (userIds.length) { group.orWhereIn('u.id', [...new Set(userIds.map(Number))]); clauses++; }
    if (employeeIds.length) { group.orWhereIn('u.employee_id', [...new Set(employeeIds.map(Number))]); clauses++; }
    if (!clauses) group.whereRaw('FALSE');
  });
  return (await query).map(row => Number(row.id));
}

async function writeNotifications(db, event) {
  const recipients = [...new Set((event.recipientIds ?? event.recipients?.map(item => item.id) ?? [])
    .map(Number).filter(Number.isSafeInteger))];
  if (!recipients.length) return 0;
  const users = event.recipients ?? await db('users as u').join('roles as role', 'role.id', 'u.role_id')
    .whereIn('u.id', recipients).select('u.id', 'role.code as role');
  if (!users.length) return 0;
  const rows = users.map(user => ({
    recipient_user_id: user.id,
    notification_type: event.type,
    title: event.title,
    message: event.message,
    source_module: event.sourceModule,
    source_record_id: event.sourceRecordId ?? null,
    dedupe_key: event.dedupeKey,
    navigation_path: event.navigationPath ?? navigationPath(user.role, event.target),
    event_type: event.type,
    record_id: event.sourceRecordId ?? null,
    payload: JSON.stringify(event.payload ?? {}),
    created_at: event.createdAt ?? db.raw('UTC_TIMESTAMP(3)'),
    approval_history_id: event.approvalHistoryId ?? null,
  }));
  const result = await db('notification_logs').insert(rows).onConflict(['recipient_user_id', 'dedupe_key']).ignore();
  return Number(result?.[0] ?? 0) === 0 ? 0 : rows.length;
}

function scopedInbox(db, recipientId) {
  return db('notification_logs').where('recipient_user_id', recipientId);
}

function applyFilters(query, filters) {
  if (filters.status === 'read') query.whereNotNull('read_at');
  if (filters.status === 'unread') query.whereNull('read_at');
  if (filters.type) query.where('notification_type', filters.type);
  return query;
}

async function readInbox(db, recipientId, filters) {
  const inbox = scopedInbox(db, recipientId);
  const filtered = applyFilters(inbox.clone(), filters);
  const [{ count: totalCount }, { count: unreadCount }, typeRows] = await Promise.all([
    filtered.clone().count('* as count').first(),
    inbox.clone().whereNull('read_at').count('* as count').first(),
    inbox.clone().distinct('notification_type').orderBy('notification_type'),
  ]);
  const total = Number(totalCount);
  const totalPages = Math.max(1, Math.ceil(total / filters.pageSize));
  const page = Math.min(filters.page, totalPages);
  const rows = await filtered.select(
    'id', 'notification_type as type', 'title', 'message', 'source_module as sourceModule',
    'source_record_id as sourceRecordId', 'navigation_path as navigationPath', 'payload',
    utcColumn(db, 'created_at', 'createdAt'), utcColumn(db, 'read_at', 'readAt'),
  ).orderBy('id', 'desc').limit(filters.pageSize).offset((page - 1) * filters.pageSize);
  return {
    items: rows.map(row => {
      const payload = json(row.payload) ?? {};
      return { id: String(row.id), type: row.type, title: row.title, message: row.message,
        sourceModule: row.sourceModule, sourceRecordId: row.sourceRecordId == null ? null : String(row.sourceRecordId),
        createdAt: row.createdAt, readAt: row.readAt, navigationPath: row.navigationPath,
        ...(payload.remarks != null && { remarks: payload.remarks }),
        ...(payload.requestId != null && { requestId: String(payload.requestId) }),
        ...(payload.action != null && { action: payload.action }),
      };
    }),
    unreadCount: Number(unreadCount), availableTypes: typeRows.map(row => row.notification_type),
    pagination: { total, page, pageSize: filters.pageSize, totalPages },
  };
}

async function markRead(db, recipientId, id) {
  const scoped = scopedInbox(db, recipientId).where({ id });
  const row = await scoped.clone().first('id', 'read_at').forUpdate();
  if (!row) return null;
  if (row.read_at == null) await scoped.update({ read_at: db.raw('UTC_TIMESTAMP(3)') });
  return true;
}

async function markAllRead(db, recipientId) {
  return scopedInbox(db, recipientId).whereNull('read_at').update({ read_at: db.raw('UTC_TIMESTAMP(3)') });
}

function createNotificationRepository(database = getDatabase) {
  return {
    read: work => database().transaction(work, { readOnly: true }),
    transaction: work => database().transaction(work),
  };
}

module.exports = {
  activeNotificationUsers, activeStaff, eligibleRecipientIds, writeNotifications, readInbox, markRead, markAllRead,
  navigationPath, createNotificationRepository,
};
