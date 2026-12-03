'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixtureAccountEnvironment, planAccountUpdates } = require('../src/scripts/sync-dashboard-fixture-accounts.js');
const { fixtureDatabaseName, fixtureFrontendOrigin } = require('../src/config/dashboard-finance-fixture.js');

const originalEnvironment = {
  NODE_ENV: 'development', DB_HOST: '127.0.0.1', DB_NAME: 'it_asset_management',
  FRONTEND_ORIGIN: 'http://localhost:5173',
};

function account(overrides = {}) {
  return {
    id: 5,
    employee_id: 12,
    role_id: 3,
    employee_code: 'test-employee',
    is_active: 1,
    work_email: 'buh@example.test',
    password_hash: 'synthetic-original-hash',
    status: 'active',
    password_change_required: 1,
    temporary_password_expires_at: '2026-11-19 16:51:34.413',
    ...overrides,
  };
}

test('sync targets a separate loopback fixture using the original profile only as the source', () => {
  const source = { ...originalEnvironment };
  const fixture = fixtureAccountEnvironment(source);
  assert.equal(source.DB_NAME, 'it_asset_management');
  assert.equal(fixture.DB_NAME, fixtureDatabaseName);
  assert.equal(fixture.FRONTEND_ORIGIN, fixtureFrontendOrigin);
  assert.equal(fixture.DASHBOARD_FINANCE_FIXTURE, '1');
  for (const override of [{ NODE_ENV: 'production' }, { DB_HOST: '192.0.2.10' }, { DB_NAME: fixtureDatabaseName }]) {
    assert.throws(() => fixtureAccountEnvironment({ ...source, ...override }));
  }
});

test('sync retains original credentials and exact expiration but leaves matching users and sessions alone', () => {
  const source = account();
  const fixture = account({
    work_email: 'old-fixture@example.test',
    status: 'disabled',
    password_hash: 'synthetic-fixture-hash',
    password_change_required: 0,
    temporary_password_expires_at: null,
  });
  const update = planAccountUpdates([source], [fixture])[0];
  assert.deepEqual(update, {
    id: 5, employeeId: 12, email: 'buh@example.test', emailChanged: true,
    credentials: {
      role_id: 3, password_hash: source.password_hash, status: 'active',
      password_change_required: 1, temporary_password_expires_at: source.temporary_password_expires_at,
    },
  });
  assert.deepEqual(planAccountUpdates([source], [account()]), []);
});

test('sync rejects divergent account inventories, employee identity and employee status', () => {
  const source = account();
  assert.throws(() => planAccountUpdates([source], []), /inventories differ/);
  for (const override of [{ id: 6 }, { employee_id: 13 }, { employee_code: 'other' }, { is_active: 0 }]) {
    assert.throws(() => planAccountUpdates([source], [account(override)]), /different employee identity or status/);
  }
});
