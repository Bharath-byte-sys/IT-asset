'use strict';

// SAMPLE/OFFICIAL financial classification: official reads exclude SAMPLE rows once the migration is detected,
// and the same code leaves queries untouched on a database that has not been migrated.
const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const {
  detectFinancialDataClass, officialOn, officialOnly, officialSql, sampleColumn, sampleDataEnabled, setFinancialDataClass,
  FINANCIAL_TABLES,
} = require('../src/modules/finance/financial-data-class.js');

const db = knex({ client: 'mysql2' });
test.afterEach(() => setFinancialDataClass(false));

test('without the migration every query is unchanged', () => {
  setFinancialDataClass(false);
  assert.equal(officialOnly(db('subscription_invoices as i'), 'i').toString(), 'select * from `subscription_invoices` as `i`');
  assert.equal(officialSql('df'), 'TRUE');
  assert.equal(sampleColumn(db, 'a').toString(), 'FALSE AS `isSample`');
});

test('with the migration official reads exclude SAMPLE rows in where, join and raw forms', () => {
  setFinancialDataClass(true);
  assert.equal(officialOnly(db('subscription_invoices as i'), 'i').toString(),
    "select * from `subscription_invoices` as `i` where `i`.`data_class` = 'official'");
  const joined = db('subscriptions as s')
    .join('subscription_terms as t', join => officialOn(join.on('t.subscription_id', 's.id'), 't')).toString();
  assert.match(joined, /on `t`.`subscription_id` = `s`.`id` and `t`.`data_class` = 'official'/);
  assert.equal(officialSql('df'), "df.data_class = 'official'");
  assert.equal(sampleColumn(db, 'a').toString(), "a.data_class = 'sample' AS `isSample`");
});

test('detection requires the column on all seven financial tables', async () => {
  const fake = n => ({ raw: async (sql, bindings) => {
    assert.match(sql, /information_schema\.columns/);
    assert.deepEqual(bindings, FINANCIAL_TABLES);
    return [[{ n }]];
  } });
  assert.equal(await detectFinancialDataClass(fake(6)), false);
  assert.equal(sampleDataEnabled(), false);
  assert.equal(await detectFinancialDataClass(fake(7)), true);
  assert.equal(sampleDataEnabled(), true);
});
