'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { createPhysicalAssetApprovalService } = require('../src/modules/physical-assets/physical-asset-approval.js');
const { createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');

function transactionMock(t, run) {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  compiler.client.runner = query => ({ run: async () => run(query.toSQL()) });
  return () => ({ transaction: work => work(compiler) });
}

const actor = { actorUserId: 1, role: 'admin' };

test('asset return aborts when custody changed before the employee lock was taken', async t => {
  const order = [];
  const repository = createPhysicalAssetRepository(transactionMock(t, ({ sql, bindings }) => {
    if (sql.startsWith('SET ')) return;
    if (sql.includes('from `employees`')) {
      assert.match(sql, /for update$/u);
      order.push('employee ' + bindings[0]);
      return { id: 22 };
    }
    if (sql.includes('from `physical_assets`')) {
      order.push('asset');
      return { id: 5, status: 'assigned' };
    }
    if (sql.includes('from `asset_assignments`')) {
      if (sql.endsWith('for update')) {
        order.push('current assignment');
        return { id: '8', employee_id: 23 };
      }
      order.push('initial assignment');
      return { id: '7', employee_id: 22 };
    }
    assert.fail('Unexpected custody query: ' + sql);
  }));

  await assert.rejects(() => repository.returnAsset(5, { returnDate: '2026-12-01' }, actor),
    { code: 'ASSET_RETURN_ASSIGNMENT_CHANGED' });
  assert.deepEqual(order, ['initial assignment', 'employee 22', 'asset', 'current assignment']);
});

test('transfer completion locks employees in ID order and rejects a recipient who exited after approval', async t => {
  const order = [];
  const transfer = { id: 9, status: 'approved', asset_id: 5, from_assignment_id: '7', from_employee_id: 22,
    to_employee_id: 13, transfer_date: '2000-01-01' };
  const service = createPhysicalAssetApprovalService({ database: transactionMock(t, ({ sql, bindings }) => {
    if (sql.startsWith('SET ')) return;
    if (sql.includes('from `asset_transfers`')) {
      order.push(sql.endsWith('for update') ? 'transfer lock' : 'transfer participants');
      return transfer;
    }
    if (sql.includes('from `employees` as `e`')) {
      assert.match(sql, /`e`\.`exit_date` is null/u);
      assert.match(sql, /lock in share mode$/u);
      order.push('recipient eligibility');
      return undefined;
    }
    if (sql.includes('from `employees`')) {
      assert.match(sql, /for update$/u);
      order.push('employee ' + bindings[0]);
      return { id: bindings[0] };
    }
    if (sql.includes('from `physical_assets`')) {
      order.push('asset');
      return { id: 5, data_class: 'official', status: 'assigned' };
    }
    if (sql.includes('from `asset_assignments`')) {
      order.push('current assignment');
      return { id: '7', employee_id: 22 };
    }
    assert.fail('Unexpected transfer query: ' + sql);
  }) });

  await assert.rejects(() => service.decideTransfer('9', 'complete', {}, actor),
    { status: 409, code: 'ASSET_EMPLOYEE_INELIGIBLE' });
  assert.deepEqual(order, ['transfer participants', 'employee 13', 'employee 22', 'asset', 'transfer lock',
    'current assignment', 'recipient eligibility']);
});
