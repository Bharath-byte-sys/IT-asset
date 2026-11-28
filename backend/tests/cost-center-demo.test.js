'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { confirmDemoDatabase, demoCostCenters, planOrApplyCostCenterDemo } = require('../src/scripts/seed-main-cost-center-demo.js');
const costCenterMigration = require('../database/migrations/20261127030001_add_cost_centers.cjs');

const empty = { total: 0, active: 0, inactive: 0 };
const seeded = { total: 10, active: 8, inactive: 2 };

test('the Cost Center seed connects only to the confirmed loopback development database', async () => {
  const environment = { NODE_ENV: 'development', DB_HOST: '127.0.0.1', DB_NAME: 'it_asset_management',
    DB_USER: 'fixture', DB_PASSWORD: 'fixture' };
  let probes = 0;
  const database = { async raw() {
    probes++;
    return [[{ name: 'it_asset_management', version: '8.0.46' }]];
  } };
  for (const settings of [{ NODE_ENV: 'production' }, { DB_HOST: 'db.example.invalid' }, { DB_NAME: 'other' }]) {
    await assert.rejects(confirmDemoDatabase(database, { ...environment, ...settings }), /loopback development/u);
  }
  assert.equal(probes, 0);
  assert.equal((await confirmDemoDatabase(database, environment)).name, 'it_asset_management');
  const unexpected = { raw: async () => [[{ name: 'other', version: '8.0.46' }]] };
  await assert.rejects(confirmDemoDatabase(unexpected, environment), /selected MySQL/u);
});

async function createFixtureSchema(db) {
  await db.raw('CREATE TABLE buh_master (id INT UNSIGNED PRIMARY KEY, status VARCHAR(8) NOT NULL) ENGINE=InnoDB');
  await db.raw('CREATE TABLE divisions (id INT UNSIGNED PRIMARY KEY, division_name VARCHAR(150), buh_id INT UNSIGNED) ENGINE=InnoDB');
  await db.raw('CREATE TABLE departments (id INT UNSIGNED PRIMARY KEY, department_name VARCHAR(150), division_id INT UNSIGNED) ENGINE=InnoDB');
  await db.raw('CREATE TABLE subscriptions (id INT UNSIGNED PRIMARY KEY, department_id INT UNSIGNED NULL) ENGINE=InnoDB');
  await costCenterMigration.up(db);
  const uniqueRows = (key, map) => [...new Map(demoCostCenters.map(row => [row[key], map(row)])).values()];
  await db('buh_master').insert(uniqueRows('buhId', row => ({ id: row.buhId, status: 'Active' })));
  await db('divisions').insert(uniqueRows('divisionId', row => ({
    id: row.divisionId, division_name: row.divisionName, buh_id: row.buhId,
  })));
  await db('departments').insert(uniqueRows('departmentId', row => ({
    id: row.departmentId, department_name: row.departmentName, division_id: row.divisionId,
  })));
  await db('subscriptions').insert({ id: 1, department_id: 16 });
}

test('isolated MySQL seeds exact connected demo records once and detects existing data or drift', {
  skip: process.env.COST_CENTER_DEMO_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  const { database: _mainSchema, ...connection } = config.connection;
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(connection.host), 'Use a local MySQL test server.');
  const schema = 'cost_center_demo_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  let created = false;
  let db;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await createFixtureSchema(db);
    const runSeed = (options = {}) => planOrApplyCostCenterDemo(db, options);
    const apply = { apply: true };
    const plan = await runSeed();
    assert.equal(plan.outcome, 'ready');
    assert.deepEqual(plan.before, empty);
    assert.deepEqual(plan.after, empty);
    assert.equal(plan.rows.length, 10);
    assert.equal((await db('cost_centers').select('id')).length, 0);

    await db('departments').where({ id: 9 }).update({ department_name: 'Renamed department fixture' });
    await assert.rejects(runSeed(apply), /organization hierarchy changed for DEMO-CC-001/u);
    assert.equal((await db('cost_centers').select('id')).length, 0);
    await db('departments').where({ id: 9 }).update({ department_name: 'PV Design (S)' });

    const [existingId] = await db('cost_centers').insert({ department_id: 16, cost_center_code: 'FIXTURE-EXISTING',
      cost_center_name: 'Previously existing Cost Center', status: 'active' });
    await assert.rejects(runSeed(apply), /already contains Cost Centers and differs/u);
    assert.equal((await db('cost_centers').select('id')).length, 1);
    await db('cost_centers').where({ id: existingId }).delete();

    const competing = await Promise.all([runSeed(apply), runSeed(apply)]);
    const first = competing.find(result => result.outcome === 'created');
    assert.ok(first);
    assert.ok(competing.some(result => result.outcome === 'already_seeded'));
    assert.deepEqual(first.before, empty);
    assert.deepEqual(first.after, seeded);
    assert.deepEqual(first.rows.map(row => row.departmentId), [9, 3, 5, 21, 16, 16, 12, 25, 15, 27]);
    assert.deepEqual(first.rows.map(row => row.buhId), [3, 3, 5, 3, 1, 1, 4, 6, 4, 7]);
    assert.deepEqual(first.rows.filter(row => row.status === 'inactive').map(row => row.costCenterCode), ['DEMO-CC-006', 'DEMO-CC-010']);
    assert.deepEqual(await db('subscriptions').first('id', 'department_id', 'cost_center_id'),
      { id: 1, department_id: 16, cost_center_id: null });

    await assert.rejects(db('cost_centers').insert({ department_id: 16, cost_center_code: 'DEMO-CC-001',
      cost_center_name: 'Unique name', status: 'active' }), { code: 'ER_DUP_ENTRY' });
    await assert.rejects(db('cost_centers').insert({ department_id: 16, cost_center_code: 'UNIQUE-CODE',
      cost_center_name: 'IT Infrastructure', status: 'active' }), { code: 'ER_DUP_ENTRY' });
    assert.deepEqual((await runSeed(apply)).rows, first.rows);
    await db('cost_centers').insert({ department_id: 16, cost_center_code: 'FIXTURE-EXISTING',
      cost_center_name: 'Previously existing Cost Center', status: 'active' });
    assert.equal((await runSeed(apply)).outcome, 'already_seeded');
    assert.deepEqual((await runSeed()).after, { total: 11, active: 9, inactive: 2 });

    await db('cost_centers').where('cost_center_code', 'DEMO-CC-001').update({ status: 'inactive' });
    await assert.rejects(runSeed(apply), /differs from the complete demo set/u);
    assert.equal((await db('cost_centers').where('cost_center_code', 'DEMO-CC-001').first('status')).status, 'inactive');
    assert.equal((await db('cost_centers').select('id')).length, 11);
  } finally {
    if (db) await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
