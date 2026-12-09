'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createConfiguredApprovedPolicy } = require('../src/modules/cost-allocation/cost-allocation.service.js');

test('configured posting policy stays disabled without an approval reference', async () => {
  assert.equal(await createConfiguredApprovedPolicy({})(), null);
  assert.equal(await createConfiguredApprovedPolicy({ COST_ALLOCATION_POSTING_APPROVAL_REFERENCE: '   ' })(), null);
});

test('configured posting policy rejects fixture and oversized references', async () => {
  assert.equal(await createConfiguredApprovedPolicy({
    COST_ALLOCATION_POSTING_APPROVAL_REFERENCE: 'DASHBOARD-FIXTURE-NOT-ACTUAL-2026-11',
  })(), null);
  assert.equal(await createConfiguredApprovedPolicy({ COST_ALLOCATION_POSTING_APPROVAL_REFERENCE: 'X'.repeat(121) })(), null);
});

test('configured posting policy returns the full approved accounting policy', async () => {
  const policy = await createConfiguredApprovedPolicy({ COST_ALLOCATION_POSTING_APPROVAL_REFERENCE: ' FIN-POLICY-2026-01 ' })();
  assert.equal(policy.approvalReference, 'FIN-POLICY-2026-01');
  assert.equal(policy.recognitionMethod, 'calendar_days');
  assert.equal(policy.closingMethod, 'completed_month');
});
