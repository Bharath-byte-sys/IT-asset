'use strict';

// Builds an ISOLATED demonstration database (it_asset_management_demo) filled with FICTIONAL
// records, so every AssetCentral page can be reviewed with data before the real company
// records are imported. It never connects to it_asset_management for writing.
//
//   npm.cmd run setup:sample-fixture     (one time; refuses if the demo schema already exists)
//   npm.cmd run start:sample-fixture     (API on 127.0.0.1:5017)
//   npm.cmd --prefix ../frontend run dev:demo   (UI on http://localhost:5177, "Demo data" banner)
//
// The empty schema, triggers, migration state and role/permission configuration are copied from
// the main database with a read-only mysqldump (the migrations refuse other database names).
// Organization, employees and sign-in accounts are inserted directly (fixture setup). All
// business records are created through the running API with the same importer and workflows
// as the real import: purchase approval, activation, allocation, renewal review and exit.

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const knex = require('knex');
const { loadEnvironment } = require('../config/env.js');
const { hashPassword } = require('../modules/auth/auth.password.js');
const { validatePermanentPassword } = require('../modules/auth/auth.service.js');
const { buildWorkbook, readWorkbook } = require('./business-import/workbook.js');
const { buildPlan, readSnapshot } = require('./business-import/plan.js');
const { applyPlan, createApiClient } = require('./business-import/apply.js');

const MAIN_DB = 'it_asset_management';
const SAMPLE_DB = 'it_asset_management_demo';
const API = 'http://127.0.0.1:5017/api/v1';
const ORIGIN = 'http://localhost:5177';
const backendRoot = path.resolve(__dirname, '../..');
const privateRoot = path.join(process.env.LOCALAPPDATA ?? backendRoot, 'AssetCentral', 'private');
const credentialFile = path.join(privateRoot, 'sample-fixture-logins.txt');
const workbookFile = path.join(backendRoot, 'private-imports', 'sample-fixture-workbook.xlsx');

// ---------------------------------------------------------------- fictional organization
const buhs = [['SMP-BUH-01', 'Technology'], ['SMP-BUH-02', 'Operations'], ['SMP-BUH-03', 'Corporate Services']];
const divisions = [['Engineering', 1], ['Service Delivery', 2], ['Corporate Functions', 3]];
const departments = [['Product Engineering', 1], ['Quality Assurance', 1], ['Customer Support', 2], ['Field Services', 2],
  ['Finance and Accounts', 3], ['People and Culture', 3], ['IT Infrastructure', 3]];
const first = ['Aarav', 'Meera', 'Kabir', 'Ishita', 'Rohan', 'Ananya', 'Vikram', 'Diya', 'Arjun', 'Kavya', 'Nikhil', 'Sneha',
  'Rahul', 'Pooja', 'Siddharth', 'Nisha', 'Karthik', 'Lakshmi', 'Varun', 'Priya', 'Aditya', 'Tara', 'Manoj', 'Ritu',
  'Harish', 'Divya', 'Sanjay', 'Asha', 'Gautam', 'Neha', 'Prakash', 'Swati', 'Deepak', 'Revathi', 'Ajay', 'Bhavna'];
const last = ['Raman', 'Iyer', 'Menon', 'Kulkarni', 'Nair', 'Pillai', 'Rao', 'Shetty', 'Bose', 'Das', 'Joshi', 'Verma'];
const designations = ['Engineer', 'Senior Engineer', 'Analyst', 'Specialist', 'Associate', 'Team Lead'];
const employees = first.map((name, index) => {
  const surname = last[index % last.length];
  return { employee_code: 'SMP' + String(index + 1).padStart(4, '0'), full_name: name + ' ' + surname,
    work_email: (name + '.' + surname).toLowerCase() + '@sample.assetcentral.test', is_active: 1,
    department_id: (index % departments.length) + 1, designation: designations[index % designations.length] };
});
// Users: two IT Admins (so purchase approvals have an independent approver), an IT Manager, a BUH head.
const accounts = [[0, 'admin', 'Sample IT Admin'], [1, 'admin', 'Sample IT Admin (approver)'], [2, 'it_manager', 'Sample IT Manager'], [3, 'business_user', 'Sample BUH head (Technology)']];

// ---------------------------------------------------------------- fictional business records
function dates(today) {
  const d = new Date(today + 'T00:00:00Z');
  const day = (n) => new Date(d.getTime() + n * 86400000).toISOString().slice(0, 10);
  const month = (n) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
  const monthStart = (n) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)); return x.toISOString().slice(0, 10); };
  return { day, month, monthStart };
}

function sampleRows(today) {
  const { day, month, monthStart } = dates(today);
  const vendors = [
    ['Northwind Cloud Services', 'SMP-V01', 'SaaS', 'https://northwind.example.com', '29AAACN1234F1Z5'],
    ['Brightline Software', 'SMP-V02', 'Developer tools', 'https://brightline.example.com', '27AAACB2345G1Z7'],
    ['Tessera Design Labs', 'SMP-V03', 'Engineering software', 'https://tessera.example.com', '33AAACT3456H1Z2'],
    ['Kestrel Security Systems', 'SMP-V04', 'Security', 'https://kestrel.example.com', '07AAACK4567J1Z9'],
    ['Orbit Comms', 'SMP-V05', 'Communication', 'https://orbit.example.com', null],
    ['Lumen Analytics Inc', 'SMP-V06', 'Analytics', 'https://lumen.example.com', null],
  ].map(([vendorName, vendorCode, vendorCategory, website, gstNumber], i) => ({
    vendorName, vendorCode, vendorCategory, website, gstNumber, status: 'active', address: 'Sample address ' + (i + 1) + ', Bengaluru',
    notes: 'FICTIONAL SAMPLE VENDOR', contactName: 'Account Manager ' + (i + 1), contactEmail: 'accounts' + (i + 1) + '@vendor.example.com',
    contactPhone: '+91 80 4000 00' + String(i + 10) }));
  const categories = ['Productivity and Collaboration', 'Design and Engineering', 'Security', 'Communication', 'Analytics']
    .map(categoryName => ({ categoryName, description: 'Sample category', status: 'active' }));
  const licenseTypes = [['NAMED-USER', 'Named User', 'Yes'], ['DEVICE', 'Device', 'No'], ['CONCURRENT', 'Concurrent User', 'No']]
    .map(([code, name, isExclusive]) => ({ code, name, description: 'Sample license type', isExclusive }));
  const products = [
    ['Northwind Workspace', 'Northwind Cloud Services', 'Productivity and Collaboration', 'NAMED-USER', 'yearly'],
    ['Northwind Cloud Storage', 'Northwind Cloud Services', 'Productivity and Collaboration', 'NAMED-USER', 'yearly'],
    ['Brightline Code Studio', 'Brightline Software', 'Design and Engineering', 'NAMED-USER', 'yearly'],
    ['Tessera CAD Pro', 'Tessera Design Labs', 'Design and Engineering', 'NAMED-USER', 'yearly'],
    ['Kestrel Endpoint Shield', 'Kestrel Security Systems', 'Security', 'DEVICE', 'yearly'],
    ['Orbit Team Chat', 'Orbit Comms', 'Communication', 'NAMED-USER', 'monthly'],
    ['Lumen Insight BI', 'Lumen Analytics Inc', 'Analytics', 'CONCURRENT', 'quarterly'],
  ].map(([productName, vendorName, categoryName, defaultLicenseTypeCode, defaultBillingType]) => ({
    productName, vendorName, categoryName, defaultLicenseTypeCode, defaultBillingType, status: 'active', description: 'Sample product' }));
  const costCenters = [['SMP-CC-ENG', 'Engineering Tools', 'Product Engineering'], ['SMP-CC-QA', 'Test Tooling', 'Quality Assurance'],
    ['SMP-CC-SUP', 'Support Tools', 'Customer Support'], ['SMP-CC-IT', 'IT Platforms', 'IT Infrastructure']]
    .map(([costCenterCode, costCenterName, departmentName]) => ({ costCenterCode, costCenterName, departmentName, status: 'active' }));

  const manager = employees[2].work_email;
  const sub = (key, name, vendorName, productName, billingCycle, scopeType, scopeName, startDate, endDate, renewalDate, extra = {}) => ({
    key, subscriptionName: name, vendorName, productName, billingCycle, scopeType, scopeName, startDate, endDate, renewalDate,
    responsibleManagerEmail: manager, ownerEmployeeCode: employees[4].employee_code, autoRenewal: 'No', renewalNoticeDays: 30,
    planName: extra.planName ?? 'Standard', purchaseOrderNumber: 'SMP-PO-' + key.slice(-3), description: 'FICTIONAL SAMPLE SUBSCRIPTION', ...extra });
  const subscriptions = [
    sub('SMP-SUB-001', 'Northwind Workspace - Company', 'Northwind Cloud Services', 'Northwind Workspace', 'yearly', 'organization', null, month(-8), month(4), month(4), { maximumAllowedUsers: 50 }),
    sub('SMP-SUB-002', 'Brightline Code Studio - Engineering', 'Brightline Software', 'Brightline Code Studio', 'yearly', 'department', 'Product Engineering', month(-5), month(7), month(7), { costCenterCode: 'SMP-CC-ENG' }),
    sub('SMP-SUB-003', 'Tessera CAD Pro - Engineering', 'Tessera Design Labs', 'Tessera CAD Pro', 'yearly', 'division', 'Engineering', month(-2), month(10), month(10), { planName: 'Professional' }),
    sub('SMP-SUB-004', 'Kestrel Endpoint Shield', 'Kestrel Security Systems', 'Kestrel Endpoint Shield', 'yearly', 'organization', null, day(-345), day(20), day(20)),
    sub('SMP-SUB-005', 'Orbit Team Chat - Support', 'Orbit Comms', 'Orbit Team Chat', 'monthly', 'department', 'Customer Support', month(-10), month(2), monthStart(1), { costCenterCode: 'SMP-CC-SUP', autoRenewal: 'Yes' }),
    sub('SMP-SUB-006', 'Lumen Insight BI - Technology', 'Lumen Analytics Inc', 'Lumen Insight BI', 'quarterly', 'buh', 'SMP-BUH-01', month(-4), month(8), month(2)),
    sub('SMP-SUB-007', 'Northwind Cloud Storage', 'Northwind Cloud Services', 'Northwind Cloud Storage', 'yearly', 'department', 'IT Infrastructure', month(-6), month(6), month(6), { costCenterCode: 'SMP-CC-IT' }),
    sub('SMP-SUB-008', 'Brightline Code Studio - QA pilot', 'Brightline Software', 'Brightline Code Studio', 'yearly', 'department', 'Quality Assurance', day(15), month(12), month(12), { costCenterCode: 'SMP-CC-QA', planName: 'Pilot' }),
  ];
  const buy = (key, licenseTypeCode, purchasedQuantity, pricingModel, price, billingCycle, effectiveFrom, renewalDate, extra = {}) => ({
    key, planName: subscriptions.find(s => s.key === key).planName, licenseTypeCode, purchasedQuantity, pricingModel,
    unitPrice: pricingModel === 'per_seat' ? price : null, fixedPrice: pricingModel === 'fixed' ? price : null, billingCycle,
    currency: 'INR', taxPercentage: '18', effectiveFrom, renewalDate, reason: 'Sample opening purchase', verified: 'Yes', ...extra });
  const purchases = [
    buy('SMP-SUB-001', 'NAMED-USER', 40, 'per_seat', '4800.00', 'yearly', month(-8), month(4)),
    buy('SMP-SUB-002', 'NAMED-USER', 15, 'per_seat', '21000.00', 'yearly', month(-5), month(7), { discountAmount: '15000.00' }),
    buy('SMP-SUB-003', 'NAMED-USER', 8, 'per_seat', '95000.00', 'yearly', month(-2), month(10)),
    buy('SMP-SUB-004', 'DEVICE', 60, 'per_seat', '1500.00', 'yearly', day(-345), day(20)),
    buy('SMP-SUB-005', 'NAMED-USER', 20, 'per_seat', '350.00', 'monthly', month(-10), monthStart(1)),
    buy('SMP-SUB-006', 'CONCURRENT', 5, 'fixed', '45000.00', 'quarterly', month(-4), month(2)),
    buy('SMP-SUB-007', 'NAMED-USER', 100, 'fixed', '120000.00', 'yearly', month(-6), month(6)),
  ];
  const invoices = [['SMP-SUB-001', 'NW-INV-1001', month(-8), '226560.00'], ['SMP-SUB-002', 'BL-INV-2001', month(-5), '354000.00'],
    ['SMP-SUB-004', 'KS-INV-4001', day(-345), '106200.00'], ['SMP-SUB-005', 'OC-INV-5010', monthStart(0), '8260.00']]
    .map(([key, invoiceNumber, invoiceDate, amount]) => ({ key, invoiceNumber, invoiceDate, currency: 'INR', amount, paymentMethod: 'Bank transfer' }));
  const allocations = [];
  const assign = (key, picks, effectiveDate) => picks.forEach(index => allocations.push({ key, employeeCode: employees[index].employee_code,
    effectiveDate, reason: 'Sample allocation', notes: null }));
  const range = (from, to, step = 1) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
  assign('SMP-SUB-001', range(0, 29), month(-8));
  assign('SMP-SUB-002', range(0, 35, 7).concat(range(1, 29, 7)), month(-5));          // Product Engineering + QA staff
  assign('SMP-SUB-003', [0, 7, 14, 21, 28], month(-2));
  assign('SMP-SUB-004', range(4, 28), day(-340));
  assign('SMP-SUB-005', range(2, 35, 7).concat(range(3, 27, 7)), month(-10));         // Support + Field Services staff
  assign('SMP-SUB-006', [0, 1, 7, 8], month(-4));
  assign('SMP-SUB-007', range(6, 34, 2), month(-6));
  const ruleStart = key => purchases.find(p => p.key === key).effectiveFrom.slice(0, 7) + '-01';
  const costRules = [
    { key: 'SMP-SUB-001', method: 'seat_based', effectiveFrom: ruleStart('SMP-SUB-001') },
    { key: 'SMP-SUB-002', method: 'dedicated', effectiveFrom: ruleStart('SMP-SUB-002') },
    { key: 'SMP-SUB-003', method: 'seat_based', effectiveFrom: ruleStart('SMP-SUB-003') },
    { key: 'SMP-SUB-004', method: 'seat_based', effectiveFrom: ruleStart('SMP-SUB-004') },
    { key: 'SMP-SUB-005', method: 'dedicated', effectiveFrom: ruleStart('SMP-SUB-005') },
    { key: 'SMP-SUB-006', method: 'percentage', effectiveFrom: ruleStart('SMP-SUB-006'), departmentName: 'Product Engineering', percentage: '60' },
    { key: 'SMP-SUB-006', method: 'percentage', effectiveFrom: ruleStart('SMP-SUB-006'), departmentName: 'Finance and Accounts', percentage: '40' },
    { key: 'SMP-SUB-007', method: 'equal', effectiveFrom: ruleStart('SMP-SUB-007'), departmentName: 'IT Infrastructure' },
    { key: 'SMP-SUB-007', method: 'equal', effectiveFrom: ruleStart('SMP-SUB-007'), departmentName: 'Finance and Accounts' },
    { key: 'SMP-SUB-007', method: 'equal', effectiveFrom: ruleStart('SMP-SUB-007'), departmentName: 'People and Culture' },
  ];
  return { vendors, categories, licenseTypes, products, costCenters, subscriptions, purchases, invoices, allocations, costRules };
}

// ---------------------------------------------------------------- setup steps
// The migrations only run against it_asset_management by design, so (like the dashboard
// fixture) the empty schema, triggers, migration state and role/permission configuration are
// copied from the main database with a read-only mysqldump. No business or personal rows are copied.
const mysqlBin = 'C:/Program Files/MySQL/MySQL Server 8.0/bin';
const configTables = ['knex_migrations', 'knex_migrations_lock', 'roles', 'permissions', 'role_permissions'];

function mysqlTool(binary, args, base, input) {
  const result = spawnSync(path.join(mysqlBin, binary + '.exe'), ['--no-defaults', '--protocol=TCP', '--host=' + base.host,
    '--port=' + base.port, '--user=' + base.user, '--default-character-set=utf8mb4', ...args],
  { input, windowsHide: true, env: { ...process.env, MYSQL_PWD: base.password }, maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(binary + ' failed ' + ((result.stderr?.toString().match(/\bERROR\s+\d+|\bGot error:\s*\d+/giu) ?? []).join(', ')));
  }
  return result.stdout;
}

function dumpMain(base, options) {
  const sql = mysqlTool('mysqldump', ['--single-transaction', '--skip-lock-tables', '--no-tablespaces', '--set-gtid-purged=OFF',
    '--column-statistics=0', ...options, MAIN_DB], base);
  assert.ok(!/^\s*(?:CREATE DATABASE|USE\s)/miu.test(sql.toString()), 'The schema export must not select a database.');
  return sql;
}

async function createSchema(environment) {
  const base = { host: environment.DB_HOST, port: Number(environment.DB_PORT ?? 3306), user: environment.DB_USER, password: environment.DB_PASSWORD, timezone: 'Z' };
  const server = knex({ client: 'mysql2', connection: base, pool: { min: 0, max: 1 } });
  try {
    const exists = await server('information_schema.SCHEMATA').where('SCHEMA_NAME', SAMPLE_DB).first('SCHEMA_NAME');
    if (exists) throw new Error(SAMPLE_DB + ' already exists. This script never resets it. Use npm.cmd run start:sample-fixture to view it.');
    const [[source]] = await server.raw('SELECT DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [MAIN_DB]);
    assert.ok(source, MAIN_DB + ' is required as the schema source.');
    const schemaSql = dumpMain(base, ['--no-data', '--skip-triggers', '--skip-add-drop-table']);
    const dataSql = mysqlTool('mysqldump', ['--single-transaction', '--skip-lock-tables', '--no-tablespaces', '--set-gtid-purged=OFF',
      '--column-statistics=0', '--no-create-info', '--skip-triggers', '--skip-add-locks', MAIN_DB, ...configTables], base);
    const triggerSql = dumpMain(base, ['--no-create-info', '--no-data', '--triggers']);
    await server.raw('CREATE DATABASE ?? CHARACTER SET ?? COLLATE ??', [SAMPLE_DB, source.charset, source.collation]);
    for (const sql of [schemaSql, dataSql, triggerSql]) {
      mysqlTool('mysql', ['--database=' + SAMPLE_DB, '--binary-mode', '--local-infile=0'], base, sql);
    }
  } finally {
    await server.destroy();
  }
  return knex({ client: 'mysql2', connection: { ...base, database: SAMPLE_DB, multipleStatements: false }, pool: { min: 0, max: 4 } });
}

async function assertSample(db) {
  const [[{ name }]] = await db.raw('SELECT DATABASE() AS name');
  assert.equal(name, SAMPLE_DB, 'Refusing to write outside ' + SAMPLE_DB + '.');
}

async function insertOrganization(db) {
  await assertSample(db);
  return db.transaction(async trx => {
    const roles = new Map((await trx('roles').select('id', 'code')).map(role => [role.code, role.id]));
    await trx('buh_master').insert(buhs.map(([buh_code, buh_name], i) => ({ id: i + 1, buh_code, buh_name, status: 'Active' })));
    await trx('divisions').insert(divisions.map(([division_name, buh_id], i) => ({ id: i + 1, division_name, buh_id, status: 'active' })));
    await trx('departments').insert(departments.map(([department_name, division_id], i) => ({ id: i + 1, department_name, division_id, status: 'active' })));
    await trx('employees').insert(employees.map((employee, i) => ({ id: i + 1, ...employee })));
    for (const [index] of buhs.entries()) await trx('buh_master').where('id', index + 1).update({ head_employee_id: index + 4 });
    // Same baseline snapshot as migration 20261127020001 (read first: the append trigger reads employees).
    const [snapshots] = await trx.raw(`
      SELECT e.id AS employee_id, d.id AS department_id, v.id AS division_id, b.id AS buh_id, d.department_name, v.division_name,
        COALESCE(b.buh_name, b.buh_code) AS buh_label
      FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN divisions v ON v.id = d.division_id
      LEFT JOIN buh_master b ON b.id = v.buh_id ORDER BY e.id`);
    for (const snapshot of snapshots) {
      await trx('employee_organization_history').insert({ ...snapshot, effective_from: trx.raw('UTC_DATE()'), source: 'baseline' });
    }
    const credentials = [];
    for (const [index, role, label] of accounts) {
      const employee = employees[index];
      const password = randomBytes(18).toString('base64url');
      validatePermanentPassword(password, employee.employee_code);
      const [id] = await trx('users').insert({ employee_id: index + 1, role_id: roles.get(role), password_hash: await hashPassword(password),
        status: 'active', password_change_required: 0, temporary_password_expires_at: null });
      if (role === 'business_user') await trx('user_organization_scopes').insert({ user_id: id, buh_id: 1 });
      credentials.push({ id, role, label, email: employee.work_email, password });
    }
    return credentials;
  });
}

async function waitForApi(child) {
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null) throw new Error('The sample API stopped during startup.');
    const ok = await fetch(API + '/health', { headers: { Origin: ORIGIN } }).then(r => r.ok, () => false);
    if (ok) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('The sample API did not start on port 5017.');
}

async function importPass(db, source, client, label) {
  const result = await db.transaction(async trx => buildPlan(source, await readSnapshot(trx)), { readOnly: true });
  if (!result.ready) {
    for (const issue of result.issues.filter(i => i.level === 'error')) console.error(issue.sheet + ' row ' + issue.row + ' [' + issue.field + ']: ' + issue.message);
    throw new Error('The sample workbook did not validate.');
  }
  const outcome = await applyPlan({ plan: result.plan, client, db });
  console.log(label + ': ' + JSON.stringify(outcome.tally));
  const failed = outcome.results.filter(r => r.outcome === 'failed');
  for (const f of failed) console.error('  ' + f.sheet + ' row ' + f.row + ': ' + f.detail);
  return outcome;
}

async function main() {
  const environment = loadEnvironment();
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(environment.DB_HOST), 'Use the local MySQL server.');
  assert.notEqual(SAMPLE_DB, MAIN_DB);
  const db = await createSchema(environment);
  let child;
  try {
    await assertSample(db);
    const [[inventory]] = await db.raw("SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE') AS tablesCount, (SELECT COUNT(*) FROM knex_migrations) AS migrations, (SELECT COUNT(*) FROM employees) AS employees");
    assert.ok(Number(inventory.tablesCount) === 41 && Number(inventory.employees) === 0, 'The cloned sample schema is incomplete.');
    const credentials = await insertOrganization(db);
    mkdirSync(privateRoot, { recursive: true });
    writeFileSync(credentialFile, ['AssetCentral SAMPLE FIXTURE sign-ins (fictional accounts, database ' + SAMPLE_DB + ', http://localhost:5177/login)', '',
      ...credentials.map(c => c.label + ' | ' + c.email + ' | ' + c.password)].join('\r\n') + '\r\n', { mode: 0o600 });

    const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
    mkdirSync(path.dirname(workbookFile), { recursive: true });
    await buildWorkbook(workbookFile, { rows: sampleRows(today), title: 'AssetCentral SAMPLE workbook - FICTIONAL records for ' + SAMPLE_DB + ' only' });
    const source = await readWorkbook(workbookFile);

    child = spawn(process.execPath, [path.join(__dirname, 'start-license-demo.js')], { cwd: backendRoot, stdio: 'ignore', windowsHide: true });
    await waitForApi(child);
    const [adminA, adminB, manager] = credentials;
    const admin = createApiClient({ api: API, origin: ORIGIN });
    await admin.login(adminA.email, adminA.password);

    // Approval policy: purchases above INR 5,00,000 need an independent IT Admin approval.
    const settings = await admin.get('/approvals/settings');
    await admin.put('/approvals/settings', { mode: 'threshold', thresholdAmount: '500000.00', currency: 'INR',
      approverUserIds: [adminA.id, adminB.id], expectedRevision: settings.policy?.revision ?? null });

    await importPass(db, source, admin, 'Import pass 1');

    // Independent approver decides the pending purchase requests (activation follows approval).
    const approver = createApiClient({ api: API, origin: ORIGIN });
    await approver.login(adminB.email, adminB.password);
    const pending = await approver.get('/approvals?status=pending');
    for (const request of pending.items ?? []) {
      await approver.post('/approvals/' + request.id + '/approve', { remarks: 'Sample approval: within budget.' });
      console.log('Approved request ' + request.id + ' (' + (request.subscriptionName ?? request.requestType) + ')');
    }
    await importPass(db, source, admin, 'Import pass 2 (after approval)');

    // Renewal workflow: the IT Manager reviews the subscription that is due within its notice window and submits it.
    const managerClient = createApiClient({ api: API, origin: ORIGIN });
    await managerClient.login(manager.email, manager.password);
    const due = await db('subscription_terms as t').join('subscriptions as s', 's.id', 't.subscription_id')
      .where('s.subscription_reference_id', 'SMP-SUB-004').where('t.status', 'current').first('t.id');
    const term = await managerClient.get('/renewals/terms/' + due.id);
    const reviewed = await managerClient.post('/renewals/terms/' + due.id + '/review', { revision: (term.item ?? term).revision,
      expectedRenewalCost: '99000.00', renewalCurrency: 'INR', expectedSeats: 60, remarks: 'Sample renewal quote received from the vendor.' });
    await managerClient.post('/renewals/terms/' + due.id + '/submit', { revision: (reviewed.item ?? reviewed).revision });
    console.log('Renewal of SMP-SUB-004 reviewed and submitted for approval.');

    // Exit workflow: one employee leaves; their open seats move to the Exit Queue.
    const leaver = await db('employees').where('employee_code', employees[10].employee_code).first('id');
    await admin.post('/employees/' + leaver.id + '/exit', { exitDate: today, remarks: 'Sample resignation (fictional).' });
    console.log('Exit recorded for ' + employees[10].employee_code + ': seats queued in Exit Queue.');

    await Promise.all([admin.logout(), approver.logout(), managerClient.logout()]);
    const counts = {};
    for (const table of ['vendors', 'product_categories', 'license_types', 'products', 'cost_centers', 'subscriptions', 'subscription_terms',
      'subscription_financial_history', 'subscription_invoices', 'subscription_license_pools', 'license_allocations', 'approval_requests',
      'subscription_renewals', 'subscription_cost_allocation_rules', 'notification_logs', 'audit_logs']) {
      counts[table] = Number((await db(table).count({ n: '*' }))[0].n);
    }
    console.table(counts);
    console.log('Sample fixture ready in ' + SAMPLE_DB + '. Sign-ins (fictional): ' + credentialFile);
    console.log('View: npm.cmd --prefix backend run start:sample-fixture  +  npm.cmd --prefix frontend run dev:demo  ->  http://localhost:5177/login');
  } finally {
    if (child && child.exitCode === null) child.kill();
    await db.destroy();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Sample fixture setup failed: ' + (error.code ? error.code + ' ' : '') + error.message);
    process.exitCode = 1;
  });
}

module.exports = { sampleRows, SAMPLE_DB };
