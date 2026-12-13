'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Workbook } = require('exceljs');
const { CSV, XLSX, employeeImportTemplate, readEmployeeImport } = require('../src/modules/organization/employee-import.file.js');

const departments = [
  { departmentId: 21, departmentName: 'Fixture Dept', divisionId: 2, divisionName: 'Fixture Division', buhId: 3, buhName: 'Fixture BUH' },
];

test('CSV template carries filled example rows that the importer never imports', async () => {
  const csv = await employeeImportTemplate('csv', departments);
  const lines = csv.toString('utf8').replace(/^\ufeff/u, '').trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^EXAMPLE-001,Example Employee One,.+,21,.+,Active,2,3$/u);
  await assert.rejects(readEmployeeImport(csv, CSV), /EXAMPLE rows/u);
  const withEmployee = Buffer.concat([csv, Buffer.from('E1,Real Person,real@example.test,21,,,Active,,\r\n')]);
  assert.deepEqual((await readEmployeeImport(withEmployee, CSV)).rows.map(row => row.employeeCode), ['E1']);
});

test('Excel template has example rows, an Instructions sheet and the Departments lookup', async () => {
  const bytes = await employeeImportTemplate('xlsx', departments);
  const workbook = new Workbook();
  await workbook.xlsx.load(bytes);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['Employees', 'Instructions', 'Departments']);
  assert.equal(workbook.getWorksheet('Employees').getCell('A2').value, 'EXAMPLE-001');
  assert.equal(workbook.getWorksheet('Instructions').getCell('B2').value, 'Required');
  assert.equal(workbook.getWorksheet('Departments').getCell('A2').value, 21);
  await assert.rejects(readEmployeeImport(bytes, XLSX), /EXAMPLE rows/u);
});
