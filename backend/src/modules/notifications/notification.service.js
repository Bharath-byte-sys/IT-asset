'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { readNotificationPolicy, readPolicyInput, settingKey } = require('./notification-policy.js');
const { createNotificationRepository, readInbox, markRead, markAllRead } = require('./notification.repository.js');

const allowedFilters = new Set(['status', 'type', 'page', 'pageSize']);

function forbidden() {
  return new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
}

function actor(principal) {
  if (!principal || !['admin', 'it_manager', 'business_user'].includes(principal.role) || !/^[1-9][0-9]*$/u.test(String(principal.id))) {
    throw forbidden();
  }
  return { id: Number(principal.id), role: principal.role };
}

function positive(value, fallback, maximum, label) {
  const raw = value === undefined ? String(fallback) : value;
  if (typeof raw !== 'string' || !/^[1-9][0-9]*$/u.test(raw) || Number(raw) > maximum) {
    throw new AuthError(400, 'INVALID_NOTIFICATION_FILTER', 'Select a valid ' + label + '.');
  }
  return Number(raw);
}

function filters(query) {
  if (!query || typeof query !== 'object' || Object.keys(query).some(key => !allowedFilters.has(key))) {
    throw new AuthError(400, 'INVALID_NOTIFICATION_FILTER', 'Use supported notification filters.');
  }
  const status = query.status ?? 'all';
  if (!['all', 'read', 'unread'].includes(status)) {
    throw new AuthError(400, 'INVALID_NOTIFICATION_FILTER', 'Select all, read, or unread notifications.');
  }
  if (query.type !== undefined && (typeof query.type !== 'string' || !/^[a-z][a-z0-9_]{0,79}$/u.test(query.type))) {
    throw new AuthError(400, 'INVALID_NOTIFICATION_FILTER', 'Select a valid notification type.');
  }
  return { status, type: query.type, page: positive(query.page, 1, 4294967295, 'page'),
    pageSize: positive(query.pageSize, 20, 100, 'page size') };
}

function id(value) {
  return positive(String(value), undefined, Number.MAX_SAFE_INTEGER, 'notification');
}

function createNotificationService(repository = createNotificationRepository()) {
  return {
    list(principal, query = {}) {
      const user = actor(principal);
      const input = filters(query);
      return repository.read(async db => ({ ...(await readInbox(db, user.id, input)),
        configuration: (await readNotificationPolicy(db)).configuration }));
    },

    markRead(principal, value) {
      const user = actor(principal);
      const notificationId = id(value);
      return repository.transaction(async db => {
        if (!await markRead(db, user.id, notificationId)) {
          throw new AuthError(404, 'NOTIFICATION_NOT_FOUND', 'The notification could not be found.');
        }
        return { read: true };
      });
    },

    markAllRead(principal) {
      const user = actor(principal);
      return repository.transaction(async db => ({ updated: Number(await markAllRead(db, user.id)) }));
    },

    settings(principal) {
      const user = actor(principal);
      if (user.role !== 'admin') throw forbidden();
      return repository.read(db => readNotificationPolicy(db));
    },

    saveSettings(principal, body, { ipAddress = null } = {}) {
      const user = actor(principal);
      if (user.role !== 'admin') throw forbidden();
      const { expectedRevision, policy } = readPolicyInput(body);
      return repository.transaction(async db => {
        const previous = await readNotificationPolicy(db, { lock: true });
        if (previous.revision !== expectedRevision) {
          throw new AuthError(409, 'NOTIFICATION_SETTINGS_CHANGED', 'Notification settings changed. Reload before saving.');
        }
        const revision = (previous.revision ?? 0) + 1;
        const values = { setting_value: JSON.stringify(policy), revision, updated_by: user.id, updated_at: db.raw('UTC_TIMESTAMP(3)') };
        if (previous.revision == null) await db('app_settings').insert({ setting_key: settingKey, ...values });
        else await db('app_settings').where('setting_key', settingKey).update(values);
        const { writeAuditEvent } = require('../audit/audit.service.js');
        await writeAuditEvent(db, { actorUserId: user.id, module: 'settings', action: 'notification_settings_updated',
          recordId: null, previousValues: previous.revision == null ? null : previous,
          newValues: { ...policy, revision }, ipAddress, remarks: 'Notification schedules and thresholds were updated.' });
        return readNotificationPolicy(db);
      });
    },
  };
}

module.exports = { createNotificationService, filters };
