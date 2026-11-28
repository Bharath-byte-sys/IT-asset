'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createNotificationRoutes } = require('../src/modules/notifications/notification.routes.js');
const { filters } = require('../src/modules/notifications/notification.service.js');
const { readPolicyInput } = require('../src/modules/notifications/notification-policy.js');
const { reminderThreshold, exceedsThreshold, mostRecentWeeklyDate } = require('../src/modules/notifications/notification-jobs.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');

const origin = 'http://127.0.0.1:5173';

async function fixture(t) {
  const sessions = new Map();
  const permissions = new Map();
  function session(role, grants = [], flags = {}) {
    const token = newAuthToken();
    const id = String(sessions.size + 1);
    sessions.set(token, { user: { id, role }, passwordChangeRequired: false, ...flags });
    permissions.set(id, grants);
    return token;
  }
  const calls = [];
  const service = {
    async list(user, query) { calls.push(['list', user.id, { ...query }]); return { items: [], unreadCount: 0 }; },
    async markRead(user, id) { calls.push(['read', user.id, id]); return { read: true }; },
    async markAllRead(user) { calls.push(['read-all', user.id]); return { updated: 2 }; },
    async settings(user) { calls.push(['settings', user.id]); return { revision: null }; },
    async saveSettings(user, body) { calls.push(['save', user.id, body]); return { revision: 1 }; },
  };
  const auth = { enabled: true, origin, secureCookies: false, service: { async getSession(token) {
    return sessions.get(token) ?? null;
  } } };
  const app = express();
  app.use(express.json());
  app.use('/api/v1/notifications', createNotificationRoutes(auth, async id => permissions.get(String(id)) ?? [], service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  function request(path, { method = 'GET', token, body, csrf = false } = {}) {
    const csrfToken = newAuthToken();
    const cookies = token ? ['iam_session=' + token] : [];
    if (csrf) cookies.push('iam_csrf=' + csrfToken);
    return fetch('http://127.0.0.1:' + server.address().port + '/api/v1/notifications' + path, {
      method, headers: { Origin: origin, ...(cookies.length && { Cookie: cookies.join('; ') }),
        ...(csrf && { 'X-CSRF-Token': csrfToken }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  return { session, request, calls };
}

async function error(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

test('central notification endpoints scope inbox actions and reserve settings for authorized Admins', async t => {
  const { session, request, calls } = await fixture(t);
  const admin = session('admin', ['settings.manage']);
  const observer = session('admin');
  const manager = session('it_manager');
  const business = session('business_user');
  const restricted = session('it_manager', [], { passwordChangeRequired: true });

  await error(await request('/'), 401, 'UNAUTHENTICATED');
  for (const token of [admin, manager, business]) assert.equal((await request('/?status=unread', { token })).status, 200);
  await error(await request('/', { token: restricted }), 403, 'PASSWORD_CHANGE_REQUIRED');
  await error(await request('/settings', { token: manager }), 403, 'FORBIDDEN');
  await error(await request('/settings', { token: observer }), 403, 'FORBIDDEN');
  assert.equal((await request('/settings', { token: admin })).status, 200);
  await error(await request('/8/read', { method: 'POST', token: manager }), 403, 'CSRF_REJECTED');
  assert.equal((await request('/8/read', { method: 'POST', token: manager, csrf: true, body: {} })).status, 200);
  assert.equal((await request('/mark-all-read', { method: 'POST', token: business, csrf: true, body: {} })).status, 200);
  await error(await request('/settings', { method: 'PUT', token: admin, body: {}, csrf: false }), 403, 'CSRF_REJECTED');
  assert.equal((await request('/settings', { method: 'PUT', token: admin, body: { expectedRevision: null }, csrf: true })).status, 200);
  assert.deepEqual(calls.slice(0, 3).map(call => call[0]), ['list', 'list', 'list']);
});

test('notification filters and settings reject ambiguous values and retain explicit null thresholds', () => {
  assert.deepEqual(filters({ status: 'unread', type: 'renewal_due', page: '2', pageSize: '10' }),
    { status: 'unread', type: 'renewal_due', page: 2, pageSize: 10 });
  assert.throws(() => filters({ scope: 'all' }), { code: 'INVALID_NOTIFICATION_FILTER' });
  assert.throws(() => filters({ status: 'pending' }), { code: 'INVALID_NOTIFICATION_FILTER' });
  const settings = readPolicyInput({
    renewalReminderDays: [60, 30, 15, 7], paymentReminderDays: null,
    unusedCapacityThresholdPercent: null, dailyScheduleUtc: '00:15',
    weeklyScheduleUtc: { day: 'monday', time: '00:45' }, expectedRevision: null,
  });
  assert.equal(settings.policy.paymentReminderDays, null);
  assert.equal(settings.policy.unusedCapacityThresholdPercent, null);
  assert.throws(() => readPolicyInput({ ...settings.policy, weeklyScheduleUtc: { day: 'funday', time: '00:45' }, expectedRevision: null }),
    { code: 'INVALID_NOTIFICATION_SETTINGS' });
});

test('reminder and capacity helpers implement catch-up windows, strict thresholds, and weekly recovery dates', () => {
  for (const day of [60, 30, 15, 7]) assert.equal(reminderThreshold(day, [60, 30, 15, 7], null), day);
  assert.equal(reminderThreshold(29, [60, 30, 15, 7], null), 30);
  assert.equal(reminderThreshold(44, [60, 30, 15, 7], 45), 45);
  assert.equal(reminderThreshold(45, [60, 30, 15, 7], 45), 45);
  assert.equal(reminderThreshold(61, [60, 30, 15, 7], null), null);
  assert.equal(exceedsThreshold({ purchasedSeats: 10, availableSeats: 4 }, 40), false);
  assert.equal(exceedsThreshold({ purchasedSeats: 10, availableSeats: 5 }, 40), true);
  assert.equal(mostRecentWeeklyDate(new Date('2026-11-24T09:00:00.000Z'),
    { weeklyScheduleUtc: { day: 'monday', time: '00:45' } }), '2026-11-23');
  assert.equal(mostRecentWeeklyDate(new Date('2026-11-23T00:30:00.000Z'),
    { weeklyScheduleUtc: { day: 'monday', time: '00:45' } }), '2026-11-16');
});
