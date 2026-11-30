'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { AuthError, newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createRenewalRoutes } = require('../src/modules/renewals/renewal.routes.js');

test('renewal routes enforce existing staff edit grants and keep approval separate', async t => {
  const origin = 'http://localhost:5173';
  const csrf = newAuthToken();
  const accounts = [
    ['admin', ['dashboard.admin.view', 'settings.manage']],
    ['admin', ['dashboard.admin.view']],
    ['it_manager', ['subscriptions.view', 'subscriptions.update', 'requests.submit']],
    ['it_manager', ['subscriptions.view']],
    ['business_user', ['dashboard.admin.view', 'settings.manage', 'subscriptions.view', 'subscriptions.update']],
    ['admin', ['dashboard.admin.view', 'settings.manage'], true],
    ['it_manager', ['subscriptions.view', 'subscriptions.update']],
    ['admin', ['dashboard.admin.view', 'settings.manage']],
  ].map(([role, grants, developmentEmployeeCodeLogin], i) => ({
    token: newAuthToken(), user: { id: String(i + 1), role }, grants, developmentEmployeeCodeLogin,
  }));
  const calls = [];
  const service = {
    async list(query) {
      return { items: [{ termId: 8, canReview: true, canCancel: true }], summary: {}, filter: query.renewalStatus };
    },
    async detail(id) { return { termId: Number(id), canReview: true, canCancel: true, canSubmit: true, canComplete: Number(id) === 9 }; },
    async canComplete(actor) { return actor === '1'; },
    async review(id, body, actor) {
      calls.push(['review', id, actor]);
      return { termId: Number(id), renewalStatus: 'review_required' };
    },
    async submit(id, body, actor, { ipAddress }) {
      calls.push(['submit', id, actor]);
      assert.equal(body.revision, 'quote-8');
      assert.ok(ipAddress);
      return { item: { termId: Number(id), approvalRequestId: '34', approvalRequestStatus: 'pending' }, approvalRequestId: '34' };
    },
    async decide(id, body, actor) {
      if (body.decision !== 'cancelled') throw new AuthError(409, 'RENEWAL_APPROVAL_REQUIRED', 'Approval not configured.');
      calls.push(['cancel', id, actor]);
      return { termId: Number(id), renewalStatus: 'cancelled' };
    },
    async complete() { throw new AuthError(409, 'RENEWAL_APPROVAL_REQUIRED', 'Approval not configured.'); },
  };
  const auth = { enabled: true, origin, service: { async getSession(token) {
    return accounts.find(account => account.token === token);
  } } };
  const app = express();
  app.use(express.json());
  app.use('/api/v1/renewals', createRenewalRoutes(auth, async (id, _role, codes) =>
    codes.filter(code => accounts[Number(id) - 1].grants.includes(code)), service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });

  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/renewals';
  function request(path, index, { body, verified = true } = {}) {
    const principal = accounts[index];
    const headers = { Origin: origin };
    if (principal) headers.Cookie = 'iam_session=' + principal.token + '; iam_csrf=' + csrf;
    if (body) {
      headers['Content-Type'] = 'application/json';
      if (verified) headers['X-CSRF-Token'] = csrf;
    }
    return fetch(base + path, { headers, ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  }

  assert.equal((await request('')).status, 401);
  assert.equal((await request('', 4)).status, 403);
  assert.equal((await request('', 5)).status, 403);
  const managerSchedule = await (await request('?renewalStatus=expired', 2)).json();
  assert.deepEqual(managerSchedule.actions, { review: true, cancel: false, submit: true, approve: false, complete: false });
  assert.deepEqual(managerSchedule.items, [{ termId: 8, canReview: true, canCancel: false }]);
  assert.deepEqual((await (await request('/terms/8', 3)).json()).actions,
    { review: false, cancel: false, submit: false, approve: false, complete: false });
  assert.equal((await (await request('/terms/9', 0)).json()).actions.complete, true);
  const managerDetail = await (await request('/terms/9', 2)).json();
  assert.equal(managerDetail.actions.complete, false);
  assert.equal(managerDetail.item.canCancel, false);
  assert.equal(managerDetail.item.canComplete, false);
  assert.equal((await (await request('/terms/9', 0)).json()).item.canCancel, true);
  const viewerDetail = await (await request('/terms/9', 3)).json();
  assert.equal(viewerDetail.item.canReview, false);
  assert.equal(viewerDetail.item.canCancel, false);
  assert.equal(viewerDetail.item.canSubmit, false);
  for (const index of [1, 3, 4, 5]) {
    assert.equal((await request('/terms/8/review', index, { body: {} })).status, 403);
  }
  assert.equal((await request('/terms/8/review', 2, { body: {}, verified: false })).status, 403);
  assert.equal((await request('/terms/8/review', 2, { body: {} })).status, 200);
  const submission = '/terms/8/submit';
  for (const index of [1, 3, 4, 5, 6]) {
    assert.equal((await request(submission, index, { body: { revision: 'quote-8' } })).status, 403);
  }
  assert.equal((await request(submission, 2, { body: { revision: 'quote-8' }, verified: false })).status, 403);
  const submitted = await request(submission, 2, { body: { revision: 'quote-8' } });
  assert.equal(submitted.status, 201);
  assert.equal((await submitted.json()).approvalRequestId, '34');
  const decision = '/terms/8/decision';
  assert.equal((await request(decision, 2, { body: { decision: 'renewal_approved' } })).status, 403);
  assert.equal((await request(decision, 2, { body: { decision: 'renewal_rejected' } })).status, 403);
  assert.equal((await request(decision, 2, { body: { decision: 'cancelled' } })).status, 403);
  assert.equal((await request(decision, 0, { body: { decision: 'cancelled' } })).status, 200);
  assert.equal((await request('/terms/8/complete', 7, { body: {} })).status, 403);
  assert.equal((await request('/terms/8/complete', 2, { body: {} })).status, 403);
  for (const [route, body] of [
    [decision, { decision: 'renewal_approved' }],
    [decision, { decision: 'renewal_rejected' }],
    ['/terms/8/complete', {}],
  ]) {
    const response = await request(route, 0, { body });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'RENEWAL_APPROVAL_REQUIRED');
  }
  assert.deepEqual(calls, [['review', '8', '3'], ['submit', '8', '3'], ['cancel', '8', '1']]);
});
