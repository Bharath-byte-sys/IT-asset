'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { loadEnvironment } = require('../src/config/env.js');
const { readDatabaseConfig } = require('../src/config/database.js');
const { withCurrentAssetDepreciation } = require('../src/modules/physical-assets/asset-depreciation-projection.js');

const schema = 'it_asset_management_demo_20261205';
const amountColumns = new Set(['capitalized_cost', 'depreciable_cost', 'closing_book_value', 'accumulated_depreciation']);

function fixtureRows(db, columns, rows) {
  const select = 'SELECT ' + columns.map(column => amountColumns.has(column) ? 'CAST(? AS DECIMAL(18,2)) AS ??' : '? AS ??').join(', ');
  const values = rows.flatMap(row => row.flatMap((value, index) => [value, columns[index]]));
  return db.raw(rows.map(() => select).join(' UNION ALL '), values);
}

test('the current balance validates the latest posting without hiding a mismatched snapshot', {
  skip: process.env.PHASE2_DEPRECIATION_SQL_READONLY_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.equal(config.connection.database, 'it_asset_management');
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const db = knex({ ...config, connection: { ...config.connection, database: schema } });
  t.after(() => db.destroy());

  await db.transaction(async trx => {
    const [[{ name }]] = await trx.raw('SELECT DATABASE() AS name');
    assert.equal(name, schema);
    // CTEs shadow the financial tables for this SELECT. They persist no fixture rows.
    const query = trx('physical_assets as a').select('a.id')
      .with('physical_assets', fixtureRows(trx, ['id', 'capitalization_status', 'capitalized_cost', 'currency'], [
        [1, 'capitalized', '100.00', 'INR'],
        [2, 'capitalized', '100.00', 'INR'],
        [3, 'capitalized', '100.00', 'INR'],
        [4, 'capitalized', '100.00', 'INR'],
        [5, 'capitalized', '101.00', 'INR'],
      ]))
      .with('asset_depreciation_schedules', fixtureRows(trx, ['id', 'depreciable_cost'],
        [[11, '100.00'], [12, '100.00'], [22, '100.00'], [33, '100.00'], [44, '100.00'], [55, '100.00']]))
      .with('app_settings', fixtureRows(trx, ['setting_key', 'setting_value'], [
        ['physical_assets.depreciation.schedule.12', '{"currency":"USD"}'],
        ['physical_assets.depreciation.schedule.22', '{"currency":"INR"}'],
      ]))
      .with('asset_depreciation_entries', fixtureRows(trx,
        ['id', 'asset_id', 'schedule_id', 'status', 'posted_by_user_id', 'posted_at', 'period_end', 'reversal_of_entry_id',
          'closing_book_value', 'accumulated_depreciation'], [
          [101, 1, 11, 'posted', 1, '2026-10-31', '2026-10-31', null, '90.00', '10.00'],
          [102, 1, 12, 'posted', 1, '2026-11-30', '2026-11-30', null, '80.00', '20.00'],
          [201, 2, 22, 'posted', 1, '2026-11-30', '2026-11-30', null, '80.00', '20.00'],
          [301, 3, 33, 'posted', 1, '2026-10-31', '2026-10-31', null, '90.00', '10.00'],
          [302, 3, 33, 'posted', 1, '2026-11-30', '2026-11-30', null, '80.00', '20.00'],
          [303, 3, 33, 'posted', 1, '2026-12-01', '2026-11-30', 302, '90.00', '10.00'],
          [401, 4, 44, 'posted', 1, '2026-11-30', '2026-11-30', null, '95.00', '10.00'],
          [501, 5, 55, 'posted', 1, '2026-11-30', '2026-11-30', null, '90.00', '10.00'],
        ]));

    const balance = await withCurrentAssetDepreciation(trx, query, {
      asOf: '2026-12-09', postedThrough: '2026-12-09 12:00:00',
    }).orderBy('a.id');
    assert.deepEqual(balance.map(row => row.net_book_value), [null, '80.00', '90.00', null, '91.00']);
  }, { readOnly: true });
});
