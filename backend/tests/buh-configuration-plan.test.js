'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateManifest, buildPlan, applyReviewedPlan, parseArguments } = require('../src/scripts/apply-buh-configuration.js');

const syntheticUnit = {
  buhCode: 'Test-BUH',
  status: 'Active',
  head: { employeeId: 20, employeeCode: 'TEST-EMP' },
  divisions: [{ id: 4, name: 'Synthetic Division' }],
  grantUserId: 70,
};
const input = () => ({ buhs: [structuredClone(syntheticUnit)] });

function fixture() {
  let state = {
    employees: new Map([[20, { employeeCode: 'TEST-EMP', active: true }]]),
    accounts: new Map([[70, { employeeId: 20 }]]),
    divisions: new Map([[4, { name: 'Synthetic Division', buhId: null }]]),
    buhs: new Map(),
    scopes: new Set(),
  };
  const writes = [];
  const options = { failAssignment: false };
  const repository = (snapshot) => ({
    verifyDatabase: () => undefined,
    equivalentCodes: (left, right) => left.toLowerCase() === right.toLowerCase(),
    findHead: id => snapshot.employees.get(id),
    findBuh: code => snapshot.buhs.get(code.toLowerCase()),
    findDivision: id => snapshot.divisions.get(id),
    findEligibleAccount(userId, permission) {
      assert.equal(permission, 'requests.decide');
      return snapshot.accounts.get(userId);
    },
    hasBuhScope: (userId, buhId) => snapshot.scopes.has([userId, buhId].join(':')),
    createBuh(data) {
      writes.push(['buh_master', data.buhCode]);
      const id = 100 + snapshot.buhs.size;
      snapshot.buhs.set(data.buhCode.toLowerCase(), { id, ...data });
      return id;
    },
    appointNullHead(id, employeeId) {
      writes.push(['buh_master', id]);
      const row = [...snapshot.buhs.values()].find(buh => buh.id === id);
      if (row.headEmployeeId !== null) return 0;
      row.headEmployeeId = employeeId;
      return 1;
    },
    assignNullDivision(divisionId, buhId) {
      writes.push(['divisions', divisionId]);
      const row = snapshot.divisions.get(divisionId);
      if (row.buhId !== null || options.failAssignment) return 0;
      row.buhId = buhId;
      return 1;
    },
    createScope(userId, buhId) {
      writes.push(['user_organization_scopes', userId]);
      snapshot.scopes.add([userId, buhId].join(':'));
    },
  });
  return {
    get state() { return state; },
    async plan(manifest) { return buildPlan(manifest, repository(state)); },
    async apply(manifest, digest) {
      const snapshot = structuredClone(state);
      const result = await applyReviewedPlan(manifest, digest, repository(snapshot));
      state = snapshot;
      return result;
    },
    options,
    writes,
  };
}

test('an empty manifest is a non-actionable dry run and requires no official codes', async () => {
  const fixtureData = fixture();
  const review = await fixtureData.plan({ buhs: [] });
  assert.equal(review.ready, false);
  assert.deepEqual(review.counts, { buhsToCreate: 0, vacantHeadsToAppoint: 0, divisionsToAssign: 0, scopesToGrant: 0 });
  await assert.rejects(fixtureData.apply({ buhs: [] }, review.planSha256), /No confirmed BUH records/);
  assert.deepEqual(fixtureData.writes, []);
  assert.deepEqual(parseArguments(['--manifest', 'buh-input.json']), {
    mode: '--dry-run', manifest: 'buh-input.json', report: undefined,
  });
  assert.throws(() => parseArguments(['--execute', '--manifest', 'buh-input.json']), /Execute requires/);
});

test('only exact requested identity, ownership, and eligible BUH scope enter the plan', async () => {
  const fixtureData = fixture();
  const approved = input();
  const review = await fixtureData.plan(approved);
  assert.match(review.planSha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(review.counts, { buhsToCreate: 1, vacantHeadsToAppoint: 0, divisionsToAssign: 1, scopesToGrant: 1 });
  assert.equal(review.units[0].before, null);
  assert.equal(review.units[0].headEmployeeCode, 'TEST-EMP');
  assert.deepEqual(fixtureData.writes, []);
  const result = await fixtureData.apply(approved, review.planSha256);
  assert.equal(result.changed, true);
  assert.deepEqual(fixtureData.writes.map(([table]) => table), ['buh_master', 'divisions', 'user_organization_scopes']);
  assert.equal(fixtureData.state.divisions.get(4).buhId, 100);
  assert.ok(fixtureData.state.scopes.has('70:100'));
  const retry = await fixtureData.apply(approved, review.planSha256);
  assert.equal(retry.changed, false);
  assert.equal(fixtureData.writes.length, 3);
});

test('manifest must specify an official code, a single head and non-conflicting division targets', async () => {
  const fixtureData = fixture();
  const noOfficial = input();
  noOfficial.buhs[0].buhCode = ' ';
  assert.throws(() => validateManifest(noOfficial), /Official BUH code/);
  const multiHead = input();
  multiHead.buhs[0].head.employeeIds = [20, 21];
  assert.throws(() => validateManifest(multiHead), /unsupported/);
  const duplicateDivision = input();
  duplicateDivision.buhs.push({ ...syntheticUnit, buhCode: 'Another-Test-BUH' });
  assert.throws(() => validateManifest(duplicateDivision), /appears more than once/);
  const duplicateCode = input();
  duplicateCode.buhs.push({ ...syntheticUnit, buhCode: 'test-buh', divisions: [] });
  await assert.rejects(fixtureData.plan(duplicateCode), /repeats a BUH code/);
});

test('existing division ownership, wrong employee identity, and ineligible login never become writes', async () => {
  const fixtureData = fixture();
  const approved = input();
  fixtureData.state.divisions.get(4).buhId = 31;
  await assert.rejects(fixtureData.plan(approved), /different owner/);
  fixtureData.state.divisions.get(4).buhId = null;
  fixtureData.state.employees.get(20).employeeCode = 'WRONG-CODE';
  await assert.rejects(fixtureData.plan(approved), /must match an active employee/);
  fixtureData.state.employees.get(20).employeeCode = 'TEST-EMP';
  fixtureData.state.accounts.delete(70);
  await assert.rejects(fixtureData.plan(approved), /existing decision permission/);
  assert.deepEqual(fixtureData.writes, []);
});

test('stale digest refuses all writes and a write conflict rolls back the attempted creation', async () => {
  const fixtureData = fixture();
  const approved = input();
  const review = await fixtureData.plan(approved);
  await assert.rejects(fixtureData.apply(approved, '0'.repeat(64)), /no longer matches/);
  assert.deepEqual(fixtureData.writes, []);
  fixtureData.options.failAssignment = true;
  await assert.rejects(fixtureData.apply(approved, review.planSha256), /changed after it was verified/);
  assert.equal(fixtureData.state.buhs.size, 0);
  assert.equal(fixtureData.state.divisions.get(4).buhId, null);
  assert.equal(fixtureData.state.scopes.size, 0);
});

test('an approved BUH can be created headless, then an explicitly approved first head can be appointed', async () => {
  const fixtureData = fixture();
  const { grantUserId, ...unit } = syntheticUnit;
  const headless = { buhs: [{ ...unit, head: null, divisions: [] }] };
  const draft = await fixtureData.plan(headless);
  assert.equal(draft.units[0].after.headEmployeeId, null);
  assert.equal(draft.counts.scopesToGrant, 0);
  await fixtureData.apply(headless, draft.planSha256);
  assert.equal(fixtureData.state.buhs.get('test-buh').headEmployeeId, null);
  assert.throws(() => validateManifest({ buhs: [{ ...headless.buhs[0], grantUserId }] }), /scope requires a confirmed head/);

  const appointment = { buhs: [{ ...unit, divisions: [] }] };
  const review = await fixtureData.plan(appointment);
  assert.equal(review.counts.vacantHeadsToAppoint, 1);
  await fixtureData.apply(appointment, review.planSha256);
  assert.equal(fixtureData.state.buhs.get('test-buh').headEmployeeId, 20);
  assert.deepEqual([...fixtureData.state.scopes], []);
  assert.equal((await fixtureData.apply(appointment, review.planSha256)).changed, false);
  await assert.rejects(fixtureData.plan(headless), /Review the change separately/);
});
