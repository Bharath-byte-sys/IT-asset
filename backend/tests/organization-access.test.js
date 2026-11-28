'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { createOrganizationAccessPolicy, permissions } = require('../src/modules/organization-access/organization-access.policy.js');
const migration = require('../database/migrations/20261119000003_create_user_organization_scopes.cjs');

const scopedUser = (overrides = {}) => ({
  user: { id: '17', role: 'business_user' },
  passwordChangeRequired: false,
  developmentEmployeeCodeLogin: false,
  ...overrides,
});
const owner = (buhId, divisionId = null, departmentId = null) => ({ buhId, divisionId, departmentId });
const target = (buhId, divisionId = null, departmentId = null, extra = {}) => ({
  ...owner(buhId, divisionId, departmentId), buhHeadEmployeeId: 42, buhStatus: 'Active', ...extra,
});

function fixture({
  grants = [permissions.viewFinance, permissions.decideRequest, permissions.monitorRequests],
  scopes = ['buh:1'],
  targets = [
    ['buh:1', target(1)], ['buh:2', target(2)],
    ['division:10', target(1, 10)], ['division:11', target(1, 11)],
    ['department:100', target(1, 10, 100)], ['department:101', target(1, 10, 101)],
    ['department:200', target(2, 20, 200)],
  ],
  employeeId = 42,
  scopeError,
} = {}) {
  const transaction = Symbol('same work transaction');
  const states = { reads: 0, decisions: 0, transactions: 0 };
  const eligibleAccount = async (userId, role, permission) =>
    userId === 17 && ['business_user', 'admin'].includes(role) && grants.includes(permission) && employeeId
      ? { employeeId } : undefined;
  const queries = {
    findEligibleAccount: eligibleAccount,
    findTarget: async (kind, id) => new Map(targets).get(kind + ':' + id),
    hasScope: async (userId, kind, id) => {
      if (scopeError) throw scopeError;
      return userId === 17 && scopes.includes(kind + ':' + id);
    },
  };

  let inTransaction = false;
  let readOnly = false;
  const policy = createOrganizationAccessPolicy({
    findEligibleAccount: eligibleAccount,
    async transaction(work, options = {}) {
      assert.equal(inTransaction, false);
      inTransaction = true;
      readOnly = options.readOnly === true;
      states.transactions++;
      try { return await work(queries, transaction); }
      finally { inTransaction = false; }
    },
  });

  function finance(organizationOwner, session = scopedUser()) {
    return policy.withFinancialAccess(session, '90', {
      loadResource(connection, id) {
        assert.equal(connection, transaction);
        assert.ok(inTransaction && readOnly);
        assert.equal(id, 90);
        return { id, organizationOwner };
      },
      read(connection, checked) {
        assert.equal(connection, transaction);
        assert.ok(inTransaction && readOnly);
        states.reads++;
        return checked.owner;
      },
    });
  }

  function decide(organizationOwner, action = 'approve', session = scopedUser(), request = {}, remarks) {
    return policy.withSubscriptionDecision(session, action, '91', {
      remarks,
      loadRequestForUpdate(connection, id) {
        assert.equal(connection, transaction);
        assert.ok(inTransaction && !readOnly);
        assert.equal(id, 91);
        return { id, organizationOwner, submittedByUserId: 99, ...request };
      },
      transition(connection, decision) {
        assert.equal(connection, transaction);
        assert.ok(inTransaction && !readOnly);
        assert.equal(decision.request.id, 91);
        assert.equal(decision.userId, 17);
        states.decisions++;
        return { action: decision.action, owner: decision.owner, remarks: decision.remarks };
      },
    });
  }
  return { policy, states, finance, decide };
}

test('finance expands a verified BUH to its descendants only, using the stored ownership snapshot', async () => {
  const { finance, states } = fixture();
  assert.deepEqual(await finance(owner(1)), owner(1));
  assert.deepEqual(await finance(owner(1, 10, 100)), owner(1, 10, 100));
  await assert.rejects(finance(owner(2)), { status: 403, code: 'FORBIDDEN' });
  await assert.rejects(finance(owner(2, 20, 200)), { status: 403, code: 'FORBIDDEN' });
  // Older or moved records do not become visible merely because this division now belongs to BUH 1.
  await assert.rejects(finance(owner(null, 10)), { code: 'FORBIDDEN' });
  await assert.rejects(finance(owner(2, 10, 100)), { code: 'FORBIDDEN' });
  await assert.rejects(finance(owner(1, 11, 100)), { code: 'FORBIDDEN' });
  await assert.rejects(finance({ buhId: 1 }), { code: 'FORBIDDEN' });
  assert.equal(states.reads, 2);
});

test('direct division and department scopes grant no finance access above or outside their target', async () => {
  const division = fixture({ scopes: ['division:10'] });
  assert.deepEqual(await division.finance(owner(1, 10)), owner(1, 10));
  assert.deepEqual(await division.finance(owner(1, 10, 100)), owner(1, 10, 100));
  await assert.rejects(division.finance(owner(1)), { code: 'FORBIDDEN' });
  await assert.rejects(division.finance(owner(1, 11)), { code: 'FORBIDDEN' });

  const department = fixture({ scopes: ['department:100'] });
  assert.deepEqual(await department.finance(owner(1, 10, 100)), owner(1, 10, 100));
  await assert.rejects(department.finance(owner(1, 10, 101)), { code: 'FORBIDDEN' });
  await assert.rejects(department.finance(owner(1, 10)), { code: 'FORBIDDEN' });
  await assert.rejects(department.finance(owner(1)), { code: 'FORBIDDEN' });
});

test('only the active current head with the exact BUH scope can decide requests for that BUH', async () => {
  const { decide, states } = fixture();
  for (const action of ['approve', 'reject', 'send_back']) {
    const remarks = action === 'send_back' ? '  Explain the cost.  ' : undefined;
    assert.deepEqual(await decide(owner(1, 10, 100), action, scopedUser(), {}, remarks), {
      action, owner: owner(1, 10, 100), remarks: remarks?.trim() ?? null,
    });
    await assert.rejects(decide(owner(2, 20, 200), action), { status: 403, code: 'FORBIDDEN' });
  }
  await assert.rejects(decide(owner(1), 'cancel'), { code: 'FORBIDDEN' });
  await assert.rejects(decide(owner(1), 'approve', scopedUser(), { id: 99 }), { code: 'FORBIDDEN' });
  await assert.rejects(decide(owner(1), 'approve', scopedUser(), { submittedByUserId: 17 }), { code: 'FORBIDDEN' });
  await assert.rejects(decide(owner(1), 'approve', scopedUser(), { submittedByUserId: undefined }), { code: 'FORBIDDEN' });
  await assert.rejects(decide(owner(2, 10, 100)), { code: 'FORBIDDEN' });
  assert.equal(states.decisions, 3);

  await assert.rejects(fixture({ scopes: ['division:10', 'department:100'] }).decide(owner(1, 10, 100)), { code: 'FORBIDDEN' });
  await assert.rejects(fixture({ employeeId: 51 }).decide(owner(1)), { code: 'FORBIDDEN' });
  await assert.rejects(fixture({ targets: [['buh:1', target(1, null, null, { buhStatus: 'Inactive' })]] }).decide(owner(1)), { code: 'FORBIDDEN' });
});

test('send-back requires remarks and the transition receives the trimmed text', async () => {
  const { decide, states } = fixture();
  for (const remarks of [undefined, null, ' \r\n\t ', 17]) {
    await assert.rejects(decide(owner(1), 'send_back', scopedUser(), {}, remarks), {
      status: 400, code: 'SUBSCRIPTION_DECISION_REMARKS_REQUIRED',
    });
  }
  assert.equal(states.decisions, 0);
  const decision = await decide(owner(1), 'send_back', scopedUser(), {}, '   Update the term.   ');
  assert.equal(decision.remarks, 'Update the term.');
  assert.equal(states.decisions, 1);
});

test('a head replacement denies the former head even with the same session and BUH grant', async () => {
  const buh = target(1);
  const { finance, decide, states } = fixture({ targets: [['buh:1', buh]] });
  const session = scopedUser();
  await finance(owner(1), session);
  await decide(owner(1), 'approve', session);

  buh.buhHeadEmployeeId = 51;
  await assert.rejects(finance(owner(1), session), { status: 403, code: 'FORBIDDEN' });
  for (const action of ['approve', 'reject', 'send_back']) {
    await assert.rejects(decide(owner(1), action, session), { status: 403, code: 'FORBIDDEN' });
  }
  assert.equal(states.reads, 1);
  assert.equal(states.decisions, 1);
});

test('IT Admin can monitor without being able to make BUH decisions and operations grant no scoped access', async () => {
  const { policy, decide, finance, states } = fixture();
  const admin = scopedUser({ user: { id: '17', role: 'admin' } });
  const manager = scopedUser({ user: { id: '17', role: 'it_manager' } });
  await policy.requireMonitoring(admin);
  await assert.rejects(policy.requireMonitoring(manager), { code: 'FORBIDDEN' });
  for (const session of [admin, manager]) {
    await assert.rejects(finance(owner(1), session), { code: 'FORBIDDEN' });
    for (const action of ['approve', 'reject', 'send_back']) {
      await assert.rejects(decide(owner(1), action, session), { status: 403, code: 'FORBIDDEN' });
    }
  }
  await assert.rejects(fixture({ grants: [] }).policy.requireMonitoring(admin), { code: 'FORBIDDEN' });
  assert.equal(states.transactions, 0);
});

test('sensitive actions fail closed for missing grants, inactive principals and development or recovery sessions', async () => {
  const { finance, decide } = fixture();
  for (const session of [scopedUser({ passwordChangeRequired: true }), scopedUser({ developmentEmployeeCodeLogin: true })]) {
    await assert.rejects(finance(owner(1), session), { code: 'FORBIDDEN' });
    await assert.rejects(decide(owner(1), 'approve', session), { code: 'FORBIDDEN' });
  }
  await assert.rejects(finance(owner(1), null), { code: 'UNAUTHENTICATED' });
  await assert.rejects(fixture({ grants: [] }).finance(owner(1)), { code: 'FORBIDDEN' });
  const inactive = fixture({ employeeId: null });
  await assert.rejects(inactive.finance(owner(1)), { status: 403, code: 'FORBIDDEN' });
  await assert.rejects(inactive.decide(owner(1)), { status: 403, code: 'FORBIDDEN' });

  const absent = fixture({ scopeError: { code: 'ER_NO_SUCH_TABLE' } });
  await assert.rejects(absent.finance(owner(1)), { code: 'ORGANIZATION_ACCESS_UNAVAILABLE' });
  await assert.rejects(absent.decide(owner(1)), { code: 'ORGANIZATION_ACCESS_UNAVAILABLE' });
  assert.equal(absent.states.reads, 0);
  assert.equal(absent.states.decisions, 0);
});

test('the scope migration defines a single target, unique grants and same-type FKs in one SQL statement', async () => {
  const compiler = knex({ client: 'mysql2' });
  try {
    const source = await migration.up({
      schema: { hasTable: async () => false },
      // The raw builder compiles locally. Never await a database client query.
      raw: sql => compiler.raw(sql).toSQL().sql,
    });
    assert.match(source, /CREATE TABLE user_organization_scopes/u);
    assert.match(source, /user_id INT UNSIGNED NOT NULL/u);
    assert.match(source, /\(buh_id IS NOT NULL\) \+ \(division_id IS NOT NULL\) \+ \(department_id IS NOT NULL\) = 1/u);
    assert.match(source, /FOREIGN KEY \(user_id\) REFERENCES users \(id\)/u);
    for (const [targetColumn, table] of [['buh_id', 'buh_master'], ['division_id', 'divisions'], ['department_id', 'departments']]) {
      assert.match(source, new RegExp(targetColumn + ' INT UNSIGNED NULL', 'u'));
      assert.match(source, new RegExp('UNIQUE KEY \\w+ \\(user_id, ' + targetColumn + '\\)', 'u'));
      assert.match(source, new RegExp('FOREIGN KEY \\(' + targetColumn + '\\) REFERENCES ' + table + ' \\(id\\)', 'u'));
    }
    assert.doesNotMatch(source, /ON DELETE|ON UPDATE|CASCADE|SET NULL/u);
    await assert.rejects(
      migration.up({ schema: { hasTable: async () => true } }),
      /already exists/u,
    );
  } finally {
    await compiler.destroy();
  }
});
