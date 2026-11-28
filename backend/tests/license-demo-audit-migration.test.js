'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const migration = require('../database/migrations/20261126000005_add_license_demo_audit_actor.cjs');

function recordMigration(presentTable) {
  const sql = [];
  const knex = table => {
    const query = {
      whereNull: () => query,
      whereNotIn: () => query,
      first: async () => table === presentTable ? { id: 1 } : undefined,
    };
    return query;
  };
  knex.raw = async statement => { sql.push(statement); };
  return { knex, sql };
}

test('installs demo-only allocation and history guards before admitting null actors', async () => {
  const { knex, sql } = recordMigration();
  assert.equal(migration.config.transaction, false);
  await migration.up(knex);
  const [insert, update, history, allocationChecks, historyCheck] = sql;
  assert.match(insert, /FOLLOWS trg_license_allocations_validate_insert/);
  assert.match(insert, /NEW\.allocated_by_user_id IS NULL/);
  assert.match(insert, /NEW\.notes.*DEMO \/ NOT REAL PROCUREMENT%/);
  assert.match(insert, /s\.id = NEW\.subscription_id AND .*DEMO-LICENSE-%/);
  assert.match(update, /FOLLOWS trg_license_allocations_preserve_assignment/);
  assert.match(update, /NEW\.revoked_by_user_id IS NULL AND NEW\.allocated_by_user_id IS NOT NULL/);
  assert.match(history, /NEW\.actor_user_id IS NULL AND NEW\.event_type NOT IN \('activated', 'expired'\)/);
  assert.match(history, /NEW\.remarks.*DEMO \/ NOT REAL PROCUREMENT%/);
  assert.match(history, /s\.subscription_reference_id.*DEMO-LICENSE-%/);
  assert.match(history, /NEW\.event_type = 'revoked' AND a\.status = 'revoked' AND a\.revoked_by_user_id IS NULL/);
  assert.match(allocationChecks, /MODIFY COLUMN allocated_by_user_id INT UNSIGNED NULL/);
  assert.match(historyCheck, /actor_user_id IS NOT NULL OR event_type IN \('activated', 'expired', 'allocated', 'reserved', 'revoked'\)/);
});

test('refuses a rollback that would lose demo audit history', async () => {
  for (const table of ['license_allocations', 'license_allocation_history']) {
    const { knex, sql } = recordMigration(table);
    await assert.rejects(migration.down(knex), /Cannot remove demo actor support/);
    assert.deepEqual(sql, []);
  }
});
