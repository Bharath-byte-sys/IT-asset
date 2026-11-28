'use strict';

const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const directory = path.resolve(__dirname, '../database/migrations');
const tables = [
  'vendors', 'vendor_contacts', 'product_categories', 'products', 'subscriptions',
  'subscription_terms', 'subscription_financial_history', 'subscription_invoices',
  'subscription_renewals', 'subscription_cost_allocation_rules', 'subscription_cost_allocations',
];
const filenames = tables.map((table, index) =>
  '20261123' + String(index + 1).padStart(6, '0') + '_create_' + table + '.cjs');

function recorder({ populated = false } = {}) {
  const statements = [];
  const dropped = [];
  const fakeKnex = table => ({
    async first(column) {
      assert.ok(tables.includes(table));
      assert.equal(column, 'id');
      return populated ? { id: 1 } : undefined;
    },
  });
  fakeKnex.raw = async sql => { statements.push(sql.trim()); };
  fakeKnex.schema = {
    async hasTable(table) {
      assert.ok(tables.includes(table));
      return populated;
    },
    async dropTable(table) { dropped.push(table); },
  };
  return { fakeKnex, statements, dropped };
}

async function plan() {
  const actual = readdirSync(directory)
    .filter(name => tables.some(table => name.endsWith('_create_' + table + '.cjs'))).sort();
  assert.deepEqual(actual, filenames);
  return Promise.all(filenames.map(async (filename, index) => {
    const migration = require(path.join(directory, filename));
    assert.equal(migration.config.transaction, false);
    const { fakeKnex, statements } = recorder();
    await migration.up(fakeKnex);
    return { table: tables[index], migration, statements, createTable: statements[0] };
  }));
}

test('Phase 1 creates exactly the requested InnoDB tables in dependency order', async () => {
  const available = new Set(['employees', 'users', 'buh_master', 'divisions', 'departments']);
  for (const { table, statements, createTable } of await plan()) {
    assert.match(createTable, new RegExp('^CREATE TABLE ' + table + ' \\('));
    assert.match(createTable, /id INT UNSIGNED NOT NULL AUTO_INCREMENT,/);
    assert.match(createTable, /PRIMARY KEY \(id\)/);
    assert.match(createTable, /ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci/);
    assert.doesNotMatch(createTable, /\b(?:FLOAT|DOUBLE|cost_centers|license_types)\b/i);
    for (const sql of statements.slice(1)) {
      assert.match(sql, new RegExp('^CREATE TRIGGER [a-z_]+\\s+BEFORE (?:INSERT|UPDATE|DELETE) ON ' + table + '\\b'));
    }
    for (const [, columns, parent] of createTable.matchAll(/FOREIGN KEY \(([^)]+)\)\s+REFERENCES ([a-z_]+) \([^)]+\)/g)) {
      assert.ok(available.has(parent), table + ' must follow ' + parent);
      for (const column of columns.split(', ')) {
        assert.match(createTable, new RegExp('^\\s+' + column + ' INT UNSIGNED (?:NOT )?NULL\\b', 'm'));
      }
    }
    available.add(table);
  }
});

test('catalog and subscription rules enforce unique names, matched products and one current term', async () => {
  const [vendors, , categories, products, subscriptions, terms] = await plan();
  assert.match(vendors.createTable, /UNIQUE KEY \w+ \(\(TRIM\(vendor_name\)\)\)/);
  assert.match(vendors.createTable, /UNIQUE KEY \w+ \(vendor_code\)/);
  assert.match(categories.createTable, /UNIQUE KEY \w+ \(category_name\)/);
  assert.match(products.createTable, /UNIQUE KEY \w+ \(vendor_id, \(TRIM\(product_name\)\)\)/);
  assert.match(products.createTable, /UNIQUE KEY \w+ \(vendor_id, id\)/);
  assert.match(subscriptions.createTable, /FOREIGN KEY \(vendor_id, product_id\) REFERENCES products \(vendor_id, id\)/);
  assert.match(subscriptions.createTable, /UNIQUE KEY \w+ \(subscription_reference_id\)/);
  assert.match(subscriptions.createTable, /status VARCHAR\(30\) NOT NULL DEFAULT 'draft'/);
  assert.match(subscriptions.statements[1], /FROM departments AS department\s+LEFT JOIN divisions AS division/);
  assert.match(subscriptions.statements[1], /SET NEW\.division_id = resolved_division_id, NEW\.buh_id = resolved_buh_id/);
  assert.match(subscriptions.statements[2], /Invalid subscription status transition/);
  assert.match(terms.createTable, /UNIQUE KEY \w+ \(\(CASE WHEN TRIM\(status\) = 'current' THEN subscription_id END\)\)/);
  assert.match(terms.createTable, /'monthly', 'quarterly', 'half_yearly', 'yearly', 'two_year', 'three_year', 'other_multi_year', 'one_time'/);
});

test('finance migrations preserve decimal amounts, original financial history and locked allocations', async () => {
  const [, , , , , , history, invoices, renewals, rules, allocations] = await plan();
  assert.match(history.createTable, /total_amount DECIMAL\(14,2\) NOT NULL/);
  assert.match(history.createTable, /tax_percentage DECIMAL\(7,4\) NULL/);
  assert.match(history.statements[1], /OLD\.effective_to IS NOT NULL/);
  assert.match(history.statements[1], /CAST\(NEW\.currency AS BINARY\) <=> CAST\(OLD\.currency AS BINARY\)/);
  assert.match(history.statements[2], /cannot be deleted/);
  assert.match(invoices.createTable, /invoice_amount DECIMAL\(14,2\) NOT NULL/);
  assert.match(renewals.createTable, /expected_renewal_cost DECIMAL\(14,2\) NULL/);
  assert.match(rules.createTable, /allocation_percentage DECIMAL\(7,4\) NULL/);
  assert.match(rules.createTable, /allocation_percentage BETWEEN 0 AND 100/);
  assert.match(allocations.createTable, /DAYOFMONTH\(period_month\) = 1/);
  assert.match(allocations.createTable, /'organization_wide', 'unallocated'/);
  assert.match(allocations.statements[1], /IF OLD\.is_locked = TRUE THEN/);
  assert.match(allocations.statements[2], /IF OLD\.is_locked = TRUE THEN/);
});

test('each Phase 1 rollback refuses to drop its populated table', async () => {
  for (const { table, migration } of await plan()) {
    const { fakeKnex, dropped } = recorder({ populated: true });
    await assert.rejects(migration.down(fakeKnex), new RegExp('Cannot drop ' + table));
    assert.deepEqual(dropped, []);
  }
});
