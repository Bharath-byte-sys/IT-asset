'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const knex = require('knex');
const { readDatabaseConfig } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { hashPassword } = require('../modules/auth/auth.service.js');

const demoName = 'it_asset_management_demo';
const pilotId = 48;
const draftExampleId = 3;
const roleCodes = ['admin', 'it_manager', 'business_user'];

async function collectDemoRecords(source) {
  return source.transaction(async db => {
    const subscriptions = await db('subscriptions').whereIn('id', [pilotId, draftExampleId]).orderBy('id');
    const pilot = subscriptions.find(row => row.id === pilotId);
    assert.ok(pilot && subscriptions.length === 2 && subscriptions.every(row => row.status === 'draft'),
      'The selected source subscription records must remain drafts.');
    const terms = await db('subscription_terms').whereIn('subscription_id', subscriptions.map(row => row.id));
    const roles = await db('roles').select('*').orderBy('id');
    const credentialRows = await db('roles as r').join('users as u', 'u.role_id', 'r.id')
      .join('employees as e', 'e.id', 'u.employee_id')
      .where({ 'u.status': 'active', 'e.is_active': true }).whereNull('e.exit_date')
      .select('r.code as role', 'u.id', 'u.employee_id', 'e.work_email as email')
      .whereIn('r.code', roleCodes).orderBy('u.id');
    const accounts = roleCodes.map(role => credentialRows.find(row => row.role === role));
    assert.ok(accounts.every(Boolean), 'An active representative account is required for each demo role.');
    const workers = await db('employees as e').leftJoin('users as u', 'u.employee_id', 'e.id')
      .where({ 'e.is_active': true }).whereNull('e.exit_date').whereNull('u.id')
      .whereNotNull('e.department_id').select('e.id').orderBy('e.id').limit(5);
    assert.equal(workers.length, 5, 'The demo requires existing active employees with saved departments.');

    const saved = Object.fromEntries(['employees', 'users', 'buh_master', 'divisions', 'departments'].map(table => [table, new Map()]));
    const retain = async (table, id, fields = ['*']) => {
      if (id == null || saved[table].has(id)) return undefined;
      const row = await db(table).where('id', id).first(fields);
      assert.ok(row, 'Required demo dependency missing from ' + table);
      saved[table].set(id, row);
      return row;
    };
    async function retainUser(id) {
      const row = await retain('users', id, ['id', 'role_id', 'employee_id']);
      if (row) await retainEmployee(row.employee_id);
    }
    async function retainBuh(id) {
      const row = await retain('buh_master', id);
      if (row) await retainEmployee(row.head_employee_id);
    }
    async function retainDivision(id) {
      const row = await retain('divisions', id);
      if (row) await retainBuh(row.buh_id);
    }
    async function retainDepartment(id) {
      const row = await retain('departments', id);
      if (row) await retainDivision(row.division_id);
    }
    async function retainEmployee(id) {
      const row = await retain('employees', id);
      if (row) {
        await retainDepartment(row.department_id);
        await retainUser(row.exited_by_user_id);
      }
    }
    for (const account of accounts) await retainUser(account.id);
    for (const worker of workers) await retainEmployee(worker.id);
    for (const row of subscriptions) {
      await retainEmployee(row.owner_employee_id);
      await retainUser(row.created_by);
      await retainUser(row.responsible_it_manager_user_id);
      await retainDepartment(row.department_id);
      await retainDivision(row.division_id);
      await retainBuh(row.buh_id);
    }
    const products = await db('products').whereIn('id', subscriptions.map(row => row.product_id));
    const vendors = await db('vendors').whereIn('id', products.map(row => row.vendor_id));
    const categories = await db('product_categories').whereIn('id', products.map(row => row.category_id));
    assert.ok(subscriptions.every(row => products.some(product => product.id === row.product_id && product.vendor_id === row.vendor_id)));
    const permissions = await db('permissions').select('*');
    const grants = await db('role_permissions').select('*');
    return { subscriptions, terms, roles, accounts, workers, saved, products, vendors, categories, permissions, grants };
  }, { readOnly: true });
}

function mysqlArguments(config) {
  return ['--no-defaults', '--protocol=TCP', '--host=' + config.host, '--port=' + config.port, '--user=' + config.user];
}

function runMysql(binary, args, config, input) {
  const bin = path.join('C:/Program Files/MySQL/MySQL Server 8.0/bin', binary + '.exe');
  const result = spawnSync(bin, [...mysqlArguments(config), ...args], {
    input, windowsHide: true, env: { ...process.env, MYSQL_PWD: config.password }, maxBuffer: 8 * 1024 * 1024,
  });
  const codes = result.stderr?.toString().match(/\bERROR\s*\d+|\bGot error:\s*\d+/gi) ?? [];
  if (result.error || result.status !== 0) throw new Error(binary + ' failed ' + codes.join(', '));
  return result.stdout;
}

async function populateDemo(db, records, logins) {
  const { accounts, categories, grants, permissions, products, roles, saved, subscriptions, terms, vendors, workers } = records;
  const entries = table => [...saved[table].values()];
  const allowed = new Map(logins.map(account => [account.id, account]));
  return db.transaction(async trx => {
    async function insertMany(table, rows) {
      if (rows.length) await trx(table).insert(rows);
    }
    await insertMany('roles', roles);
    await insertMany('permissions', permissions);
    await insertMany('role_permissions', grants);
    await insertMany('vendors', vendors);
    await insertMany('product_categories', categories);
    await insertMany('products', products);
    await insertMany('buh_master', entries('buh_master').map(row => ({ ...row, head_employee_id: null })));
    await insertMany('divisions', entries('divisions'));
    await insertMany('departments', entries('departments'));
    await insertMany('employees', entries('employees').map(row => ({ ...row, exit_date: null, exit_remarks: null, exited_by_user_id: null })));
    const disabledHash = await hashPassword(randomBytes(24).toString('base64url'));
    const accountsToCopy = await Promise.all(entries('users').map(async user => {
      const account = allowed.get(user.id);
      return { ...user, status: account ? 'active' : 'disabled',
        password_hash: account ? await hashPassword(account.password) : disabledHash };
    }));
    await insertMany('users', accountsToCopy);
    for (const row of entries('buh_master')) {
      if (row.head_employee_id != null) {
        await trx('buh_master').where('id', row.id).update({ head_employee_id: row.head_employee_id, updated_at: row.updated_at });
      }
    }
    // The connection returns DATE fields as strings for this fixture to preserve their date boundaries.
    for (const row of entries('employees').filter(row => row.exit_date != null)) {
      await trx('employees').where('id', row.id).update({
        exit_date: row.exit_date, exit_remarks: row.exit_remarks, exited_by_user_id: row.exited_by_user_id, updated_at: row.updated_at,
      });
    }
    await insertMany('subscriptions', subscriptions.map(row => ({ ...row, status: row.id === pilotId ? 'active' : row.status })));
    await insertMany('subscription_terms', terms);
    const adminId = accounts.find(row => row.role === 'admin').id;
    const [typeId] = await trx('license_types').insert({
      code: 'DEMO-NAMED-SEAT', name: 'Demo named seat', is_exclusive: true, description: 'Synthetic demo license type',
    });
    await trx('license_types').insert({
      code: 'DEMO-SHARED-SEAT', name: 'Demo shared seat', is_exclusive: false, description: 'Synthetic demo license type',
    });
    const [poolId] = await trx('subscription_license_pools').insert({
      subscription_id: pilotId, license_type_id: typeId, purchased_quantity: 3,
    });
    const currentTerm = await trx('subscription_terms').where({ subscription_id: pilotId, status: 'current' }).first('id', 'billing_cycle');
    assert.ok(currentTerm, 'The demo subscription requires a saved current term.');
    await trx('subscription_financial_history').insert({
      subscription_term_id: currentTerm.id, currency: 'INR', unit_price: '100.00', quantity: 3,
      tax_percentage: '0.0000', tax_amount: '0.00', discount_amount: '0.00', total_amount: '300.00',
      effective_from: trx.raw('DATE_SUB(UTC_DATE(), INTERVAL 35 DAY)'), change_reason: 'Synthetic demo opening price and seats',
      changed_by: adminId,
    });
    const allocations = [];
    for (const [index, worker] of workers.slice(0, 2).entries()) {
      const [id] = await trx('license_allocations').insert({
        license_pool_id: poolId, subscription_id: pilotId, employee_id: worker.id, seat_number: index + 1,
        is_exclusive: true, status: 'allocated', allocated_by_user_id: adminId, effective_date: trx.raw('UTC_DATE()'),
        notes: 'Synthetic demo assignment',
      });
      await trx('license_allocation_history').insert({
        license_allocation_id: id, event_type: 'allocated', actor_user_id: adminId, remarks: 'Demo opening assignment',
      });
      allocations.push(id);
    }
    await trx('employees').where('id', workers[0].id).update({
      is_active: false, exit_date: trx.raw('UTC_DATE()'), exit_remarks: 'Simulated demo exit', exited_by_user_id: adminId,
    });
    await trx('license_allocations').where('id', allocations[0]).update({ pending_deallocation: true });
    const sourcePool = await trx('subscription_license_pools').where('id', poolId).first();
    assert.equal(sourcePool.subscription_id, pilotId);
    assert.equal(await trx('users').count({ count: '*' }).first().then(row => Number(row.count)), accountsToCopy.length);
    return {
      poolId, purchased: 3, reserved: 2, available: 1, exitQueue: 1,
      sourceSubscriptions: [draftExampleId, pilotId], sourceUsers: accountsToCopy.length,
      sourceEmployees: entries('employees').length,
    };
  });
}

async function main() {
  const liveConfig = readDatabaseConfig(loadEnvironment()).connection;
  assert.equal(liveConfig.database, 'it_asset_management');
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(liveConfig.host), 'Use a loopback MySQL connection.');
  const local = process.env.LOCALAPPDATA;
  assert.ok(path.isAbsolute(local ?? '') && !/onedrive/i.test(local), 'A private local AppData folder is required.');
  const folder = path.join(local, 'ITAssetManagement', 'Demo');
  const credentialPath = path.join(folder, 'license-demo-logins.json');
  assert.equal(existsSync(credentialPath), false, 'The private demo credentials file already exists.');
  const source = knex({ client: 'mysql2', connection: { ...liveConfig, dateStrings: ['DATE', 'TIMESTAMP', 'DATETIME'] } });
  const destination = knex({ client: 'mysql2', connection: { ...liveConfig, database: demoName, dateStrings: ['DATE', 'TIMESTAMP', 'DATETIME'] } });
  let created = false;
  try {
    const exists = await source('information_schema.SCHEMATA').where('SCHEMA_NAME', demoName).first('SCHEMA_NAME');
    assert.equal(exists, undefined, 'The demo schema already exists. This script never resets it.');
    const records = await collectDemoRecords(source);
    const logins = records.accounts.map(({ role, id, email }) => ({ role, id, email, password: randomBytes(24).toString('base64url') }));
    const ddl = runMysql('mysqldump', ['--no-data', '--triggers', '--no-tablespaces', '--set-gtid-purged=OFF',
      '--column-statistics=0', liveConfig.database], liveConfig);
    const sql = ddl.toString('utf8');
    assert.ok(!/^\s*(?:CREATE DATABASE|USE\s|INSERT\s+INTO|REPLACE\s+INTO)/mi.test(sql));
    assert.ok(!/it_asset_management[^\w ]?\s*\.\s*[\x60]/i.test(sql), 'Schema export contains a live-qualified name.');
    const [[defaults]] = await source.raw('SELECT DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=DATABASE()');
    await source.raw('CREATE DATABASE ?? CHARACTER SET ?? COLLATE ??', [demoName, defaults.charset, defaults.collation]);
    created = true;
    runMysql('mysql', ['--database=' + demoName, '--binary-mode', '--local-infile=0'], liveConfig, ddl);
    const [[identity]] = await destination.raw('SELECT DATABASE() AS name');
    assert.equal(identity.name, demoName);
    const seeded = await populateDemo(destination, records, logins);
    mkdirSync(folder, { recursive: true });
    writeFileSync(credentialPath, JSON.stringify(logins.map(({ role, email, password }) => ({ role, email, password })), null, 2) + '\n',
      { flag: 'wx', mode: 0o600 });
    return { schema: demoName, ...seeded, credentialPath };
  } catch (error) {
    if (created) {
      await destination.destroy();
      await source.raw('DROP DATABASE ??', [demoName]);
    }
    throw error;
  } finally {
    await Promise.all([source.destroy(), destination.destroy()]);
  }
}

if (require.main === module) {
  main().then(summary => console.log(JSON.stringify(summary))).catch(error => {
    console.error(error.code || error.name, error.name === 'AssertionError' ? error.message.split('\n')[0] : '');
    process.exitCode = 1;
  });
}
