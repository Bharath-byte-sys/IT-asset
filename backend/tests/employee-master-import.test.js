'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { Workbook } = require('exceljs');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createOrganizationService } = require('../src/modules/organization/organization.service.js');
const { createOrganizationRepository } = require('../src/modules/organization/organization.repository.js');
const { createEmployeeImportService } = require('../src/modules/organization/employee-import.service.js');
const { createEmployeeImportRoutes } = require('../src/modules/organization/employee-import.routes.js');
const { CSV, XLSX, readEmployeeImport, employeeImportTemplate } = require('../src/modules/organization/employee-import.file.js');

const heading = 'Employee ID,Employee Name,Official Email,Department ID,Designation,Reporting Manager ID,Employment Status,Division ID,BUH ID';

function csv(...rows) {
  return Buffer.from([heading, ...rows].join('\r\n') + '\r\n');
}

test('employee file parser preserves quoted CSV text and validates the file and headings before database access', async () => {
  const { rows, sha256 } = await readEmployeeImport(csv('0007,"Employee, New",example@domain.test,1'), CSV);
  assert.match(sha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(rows, [{ rowNumber: 2, employeeCode: '0007', fullName: 'Employee, New',
    workEmail: 'example@domain.test', departmentId: '1', errors: [] }]);
  await assert.rejects(readEmployeeImport(Buffer.from('Employee ID,Employee Name\r\n0007,User'), CSV),
    { code: 'INVALID_EMPLOYEE_IMPORT_FILE', message: /Official Email, Department ID/u });
  await assert.rejects(readEmployeeImport(Buffer.from(heading + ',Employee Number\r\n0007'), CSV),
    { code: 'INVALID_EMPLOYEE_IMPORT_FILE', message: /more than one Employee ID/u });
  await assert.rejects(readEmployeeImport(csv('0007,"Missing end quote'), CSV), { code: 'INVALID_EMPLOYEE_IMPORT_FILE' });
  await assert.rejects(readEmployeeImport(Buffer.from([0xff, 0xfe, 0xa0]), CSV), { code: 'INVALID_EMPLOYEE_IMPORT_FILE' });
  await assert.rejects(readEmployeeImport(Buffer.alloc(2 * 1024 * 1024 + 1), CSV), { status: 413 });
  await assert.rejects(readEmployeeImport(csv('A,B,C,1'), 'application/octet-stream'), { status: 415 });
});

test('Excel template supports a reference tab and XLSX validation never reads a formula result as employee data', async () => {
  const workbook = new Workbook();
  await workbook.xlsx.load(await employeeImportTemplate('xlsx', [{ departmentId: 7, departmentName: 'Design' }]));
  assert.equal(workbook.getWorksheet('Departments').getCell('A2').value, 7);
  const employees = workbook.getWorksheet('Employees');
  employees.addRow(['0012', 'Valid example', 'valid@domain.test', 7]);
  employees.addRow([{ formula: '12', result: 12 }, 'Formula example', 'other@domain.test', 7]);
  const { rows } = await readEmployeeImport(Buffer.from(await workbook.xlsx.writeBuffer()), XLSX);
  assert.equal(rows[0].employeeCode, '0012');
  assert.equal(rows[0].departmentId, '7');
  assert.deepEqual(rows[1].errors.map(({ field }) => field), ['Employee ID']);
  assert.equal(rows[1].employeeCode, undefined);
});

async function importServer(t, service, actor) {
  const origin = 'http://127.0.0.1:5173';
  const sessions = new Map();
  function allow(role, canManage = true, options = {}) {
    const token = newAuthToken();
    const id = sessions.size === 0 ? actor : actor + sessions.size;
    sessions.set(token, { user: { id, role }, canManage, passwordChangeRequired: false, ...options });
    return token;
  }
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return sessions.get(token) ?? null; } },
  };
  const loadPermissions = async id => {
    const canManage = [...sessions.values()].find(entry => entry.user.id === id)?.canManage;
    return typeof canManage === 'string' ? [canManage] : canManage ? ['users.manage'] : [];
  };
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use('/api/v1/employees/import', createEmployeeImportRoutes(auth, loadPermissions, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/employees/import';
  function request(suffix, { token, body, type = CSV, csrf = true } = {}) {
    const csrfToken = newAuthToken();
    const cookies = ['iam_csrf=' + csrfToken];
    if (token) cookies.push('iam_session=' + token);
    const headers = { Origin: origin, Cookie: cookies.join('; ') };
    if (csrf) headers['X-CSRF-Token'] = csrfToken;
    if (body) headers['Content-Type'] = type;
    return fetch(base + suffix, { method: body ? 'POST' : 'GET', headers, body });
  }
  return { allow, request };
}

test('employee import endpoints enforce role, management grant, CSRF, upload type and confirmation fingerprint', async t => {
  const service = {
    async preview() { assert.fail('Preview must not run'); },
    async confirm() { assert.fail('Confirm must not run'); },
  };
  const { request, allow } = await importServer(t, service, 9);
  const admin = allow('admin');
  const manager = allow('it_manager');
  const delegated = allow('it_manager', 'org.manage');
  const buh = allow('business_user', 'org.manage');
  const reader = allow('admin', false);
  const previewUser = allow('admin', true, { developmentEmployeeCodeLogin: true });
  const body = csv('EXAMPLE,Example,fixture@domain.test,7');
  for (const [token, status, code] of [[null, 401, 'UNAUTHENTICATED'], [manager, 403, 'FORBIDDEN'], [buh, 403, 'FORBIDDEN'],
    [reader, 403, 'FORBIDDEN'], [previewUser, 403, 'DEVELOPMENT_PREVIEW_READ_ONLY']]) {
    const res = await request('/preview', { token, body });
    assert.equal(res.status, status);
    assert.equal((await res.json()).error.code, code);
  }
  const crossRequest = await request('/preview', { token: admin, body, csrf: false });
  assert.equal(crossRequest.status, 403);
  assert.equal((await crossRequest.json()).error.code, 'CSRF_REJECTED');
  assert.equal((await request('/preview', { token: admin, body, type: 'text/plain' })).status, 415);
  const delegatedUpload = await request('/preview', { token: delegated, body, type: 'text/plain' });
  assert.equal(delegatedUpload.status, 415, 'Delegated Manager reaches file validation.');
  const delegatedWithoutCsrf = await request('/preview', { token: delegated, body, csrf: false });
  assert.equal(delegatedWithoutCsrf.status, 403);
  assert.equal((await delegatedWithoutCsrf.json()).error.code, 'CSRF_REJECTED');
  const noPreview = await request('/confirm', { token: admin, body });
  assert.equal(noPreview.status, 400);
  assert.equal((await noPreview.json()).error.code, 'EMPLOYEE_IMPORT_PREVIEW_REQUIRED');
});

async function migrateFixture(database) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await database.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

test('isolated MySQL Employee Master import previews CSV and XLSX, saves valid rows with history, and skips duplicates on retry', {
  skip: process.env.EMPLOYEE_IMPORT_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'employee_import_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(selected, schema);
    await migrateFixture(db);
    const [knownEmployee] = await db('employees').insert({ employee_code: 'MGR-001', full_name: 'Manager',
      work_email: 'manager@domain.test' });
    const [role] = await db('roles').insert({ code: 'employee_import_fixture', name: 'Employee Import Fixture' });
    const [actor] = await db('users').insert({ employee_id: knownEmployee, role_id: role, password_hash: 'fixture-disabled' });
    const [buh] = await db('buh_master').insert({ buh_code: 'IMPORT-UNIT' });
    const [division] = await db('divisions').insert({ division_name: 'Import Division', buh_id: buh });
    const [department] = await db('departments').insert({ department_name: 'Import Department', division_id: division });
    const [inactive] = await db('departments').insert({ department_name: 'Inactive Department', division_id: division, status: 'inactive' });
    const service = createEmployeeImportService(() => db);
    const { request, allow } = await importServer(t, service, actor);
    const token = allow('admin');
    async function dataFor(suffix, options = {}) {
      const response = await request(suffix, { token, ...options });
      const json = await response.json();
      assert.equal(response.status, 200, JSON.stringify(json));
      return json;
    }
    const employeeCount = async () => Number((await db('employees').count('* as count').first()).count);
    const historyCount = async () => Number((await db('employee_organization_history').count('* as count').first()).count);
    const before = [await employeeCount(), await historyCount()];
    const source = csv(
      'CSV-0001,"Sample, Engineer",csv@domain.test,' + department + ',Engineer,mgr-001,Active,' + division + ',' + buh,
      'CSV-RACE,Race Winner,race@domain.test,' + department,
      'CSV-0002,Invalid email,not-an-email,' + department,
      'CSV-0003,Unknown Department,unknown@domain.test,4294967295',
      'CSV-0004,Inactive Department,inactive@domain.test,' + inactive,
      'mgr-001,Duplicate ID,unused@domain.test,' + department,
      'CSV-0005,Duplicate Email,MANAGER@DOMAIN.TEST,' + department,
      'CSV-DUP,Repeated First,repeat@domain.test,' + department,
      'csv-dup,Repeated Second,REPEAT@domain.test,' + department,
      'CSV-0006,Invalid Hierarchy,hierarchy@domain.test,' + department + ',,,,4294967295',
      'CSV-0007,Missing Manager,nomanager@domain.test,' + department + ',,missing',
      'CSV-0008,Self Reports,self@domain.test,' + department + ',,csv-0008',
    );
    const preview = await dataFor('/preview', { body: source });
    assert.equal(preview.totalRows, 12);
    assert.equal(preview.validCount, 2);
    assert.equal(preview.invalidCount, 10);
    assert.equal(preview.rows[0].organization.departmentName, 'Import Department');
    for (const [index, name] of [[2, 'Official Email'], [3, 'Department ID'], [4, 'Department ID'], [5, 'Employee ID'],
      [6, 'Official Email'], [7, 'Employee ID'], [7, 'Official Email'], [8, 'Employee ID'], [9, 'Department ID'],
      [10, 'Reporting Manager ID'], [11, 'Reporting Manager ID']]) {
      assert.ok(preview.rows[index].errors.some(issue => issue.field === name), JSON.stringify(preview.rows[index]));
    }
    assert.deepEqual([await employeeCount(), await historyCount()], before);

    const changed = await request('/confirm?rows=2,3&sha256=' + preview.sha256, {
      token, body: csv('CHANGED,Another Employee,changed@domain.test,' + department),
    });
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).error.code, 'EMPLOYEE_IMPORT_FILE_CHANGED');

    await createOrganizationService(createOrganizationRepository(() => db)).createEmployee({
      employeeCode: 'CSV-RACE', fullName: 'Saved After Preview', workEmail: 'race@domain.test',
      departmentId: department, designation: null, reportingManagerId: null, employmentStatus: 'active',
    }, actor);
    await db('departments').where('id', inactive).update({ status: 'active' });
    const confirmed = await dataFor('/confirm?rows=2,3&sha256=' + preview.sha256, { body: source });
    assert.ok(confirmed.rows[4].errors.some(issue => issue.field === 'Selection'));
    await db('departments').where('id', inactive).update({ status: 'inactive' });
    assert.equal(confirmed.importedCount, 1);
    assert.equal(confirmed.skippedCount, 11);
    assert.equal(confirmed.rows[0].imported, true);
    assert.equal(confirmed.rows[1].imported, false);
    const saved = await db('employees').where('employee_code', 'CSV-0001').first();
    assert.equal(saved.reporting_manager_employee_id, knownEmployee);
    assert.equal(saved.designation, 'Engineer');
    const history = await db('employee_organization_history').where('employee_id', saved.id).first(
      'actor_user_id', 'department_id', 'division_id', 'buh_id', 'source', db.raw('effective_from = UTC_DATE() AS currentDate'));
    assert.deepEqual({ ...history, currentDate: Number(history.currentDate) }, { actor_user_id: actor, department_id: department, division_id: division,
      buh_id: buh, source: 'import', currentDate: 1 });
    const repeated = await dataFor('/confirm?rows=2,3&sha256=' + preview.sha256, { body: source });
    assert.equal(repeated.importedCount, 0);
    assert.equal(repeated.skippedCount, 12);

    const csvTemplate = await request('/template?format=csv', { token });
    assert.equal(csvTemplate.status, 200);
    assert.match(csvTemplate.headers.get('Content-Type'), /^text\/csv/u);
    assert.equal((await csvTemplate.text()).trim(), heading);
    const template = await request('/template?format=xlsx', { token });
    assert.equal(template.status, 200);
    const book = new Workbook();
    await book.xlsx.load(Buffer.from(await template.arrayBuffer()));
    assert.equal(book.getWorksheet('Departments').rowCount, 2, 'Exclude the inactive department from the template.');
    book.getWorksheet('Employees').addRow(['0009', 'Spreadsheet Employee', 'xlsx@domain.test', department, null, null, 'Inactive']);
    const file = Buffer.from(await book.xlsx.writeBuffer());
    const excelPreview = await dataFor('/preview', { body: file, type: XLSX });
    assert.equal(excelPreview.validCount, 1);
    assert.equal(excelPreview.rows[0].employeeCode, '0009');
    assert.deepEqual([await employeeCount(), await historyCount()], [before[0] + 2, before[1] + 2]);
    const excelResult = await dataFor('/confirm?rows=2&sha256=' + excelPreview.sha256, { body: file, type: XLSX });
    assert.equal(excelResult.importedCount, 1);
    assert.equal(excelResult.skippedCount, 0);
    const spreadsheet = await db('employees').where('employee_code', '0009').first();
    assert.equal(Number(spreadsheet.is_active), 0);
    assert.deepEqual([await employeeCount(), await historyCount()], [before[0] + 3, before[1] + 3]);
    assert.equal((await db('employee_organization_history').where('employee_id', spreadsheet.id).first()).source, 'import');
    const audit = await db('employee_master_audit_events').where('event_type', 'imported').orderBy('id')
      .select('employee_id', 'actor_user_id');
    assert.deepEqual(audit, [{ employee_id: saved.id, actor_user_id: actor },
      { employee_id: spreadsheet.id, actor_user_id: actor }]);

    const mixedSource = csv(
      'A10-001,First Valid Employee,first-a10@domain.test,' + department,
      'A10-002,Invalid Email,bad-email,' + department,
      'A10-003,Unknown Department,unknown-a10@domain.test,4294967295',
      'A10-004,Second Valid Employee,second-a10@domain.test,' + department,
      'A10-005,Unknown Manager,manager-a10@domain.test,' + department + ',,unknown-manager',
    );
    const beforeMixed = [await employeeCount(), await historyCount()];
    const mixedPreview = await dataFor('/preview', { body: mixedSource });
    assert.equal(mixedPreview.totalRows, 5);
    assert.equal(mixedPreview.validCount, 2);
    assert.equal(mixedPreview.invalidCount, 3);
    const rowErrors = mixedPreview.rows.filter(row => !row.valid)
      .map(row => [row.rowNumber, ...row.errors.map(issue => issue.field)]);
    assert.deepEqual(rowErrors, [[3, 'Official Email'], [4, 'Department ID'], [6, 'Reporting Manager ID']]);
    assert.deepEqual([await employeeCount(), await historyCount()], beforeMixed);

    const selectedRows = mixedPreview.rows.filter(row => row.valid).map(row => row.rowNumber);
    assert.deepEqual(selectedRows, [2, 5]);
    const mixedConfirmation = await dataFor('/confirm?rows=' + selectedRows.join(',') + '&sha256=' + mixedPreview.sha256,
      { body: mixedSource });
    assert.equal(mixedConfirmation.importedCount, 2);
    assert.equal(mixedConfirmation.skippedCount, 3);
    assert.deepEqual(mixedConfirmation.rows.filter(row => row.imported).map(row => row.rowNumber), selectedRows);
    const persistedCodes = await db('employees').whereIn('employee_code', mixedPreview.rows.map(row => row.employeeCode))
      .orderBy('employee_code').pluck('employee_code');
    assert.deepEqual(persistedCodes, ['A10-001', 'A10-004']);
    assert.deepEqual([await employeeCount(), await historyCount()], [beforeMixed[0] + 2, beforeMixed[1] + 2]);
  } finally {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
