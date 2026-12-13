'use strict';

const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { ValueType, Workbook } = require('exceljs');
const { AuthError } = require('../auth/auth.service.js');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 500;
const CSV = 'text/csv';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const fields = [
  ['employeeCode', 'Employee ID', ['employee number'], true],
  ['fullName', 'Employee Name', ['full name'], true],
  ['workEmail', 'Official Email', ['work email'], true],
  ['departmentId', 'Department ID', ['department'], true],
  ['designation', 'Designation', []],
  ['reportingManagerCode', 'Reporting Manager ID', ['reporting manager']],
  ['employmentStatus', 'Employment Status', ['status']],
  ['divisionId', 'Division ID', ['division']],
  ['buhId', 'BUH ID', ['buh']],
];
const labelByKey = new Map(fields.map(([key, label]) => [key, label]));
const fieldByHeading = new Map(fields.flatMap(field => [field[1].toLowerCase(), ...field[2]].map(label => [label, field])));

function invalidFile(message) {
  return new AuthError(400, 'INVALID_EMPLOYEE_IMPORT_FILE', message);
}

function importIssue(key, message) {
  return { field: labelByKey.get(key) ?? key, message };
}

function cellText(cell, key) {
  if (cell.type === ValueType.Null) return '';
  if (cell.type === ValueType.String) return cell.value.trim();
  if (cell.type === ValueType.RichText) return cell.value.richText.map(part => part.text).join('').trim();
  if (cell.type === ValueType.Hyperlink && key === 'workEmail' && typeof cell.value.text === 'string') return cell.value.text.trim();
  if (cell.type === ValueType.Number && ['departmentId', 'divisionId', 'buhId', 'employeeCode', 'reportingManagerCode'].includes(key)
      && Number.isSafeInteger(cell.value) && cell.value >= 0) return String(cell.value);
  return null;
}

function readHeadings(sheet) {
  const header = sheet.getRow(1);
  const byColumn = new Map();
  const found = new Set();
  header.eachCell((cell, column) => {
    const heading = cellText(cell);
    if (heading === '') return;
    const field = fieldByHeading.get(heading?.toLowerCase());
    if (!field) throw invalidFile('Unexpected heading in column ' + column + '. Use the employee import template.');
    if (found.has(field[0])) throw invalidFile('The file contains more than one ' + field[1] + ' column.');
    found.add(field[0]);
    byColumn.set(column, field[0]);
  });
  const missing = fields.filter(([key, , , required]) => required && !found.has(key)).map(([, label]) => label);
  if (missing.length) throw invalidFile('Required columns are missing: ' + missing.join(', ') + '.');
  return byColumn;
}

function readRows(sheet) {
  const headings = readHeadings(sheet);
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const values = {};
    const errors = [];
    row.eachCell((cell, column) => {
      const key = headings.get(column);
      const value = cellText(cell, key);
      if (value === '') return;
      if (!key) {
        errors.push(importIssue('Column ' + column, 'This column has a value but no recognized heading.'));
      } else if (value === null || /[\u0000-\u001f\u007f]/u.test(value)) {
        errors.push(importIssue(key, 'Enter a plain value without a formula, line break or control character.'));
      } else if (Array.from(value).length > 254) {
        errors.push(importIssue(key, 'The value exceeds 254 characters.'));
      } else {
        values[key] = value;
      }
    });
    // The template's guidance rows are never imported, even when left in the file.
    if (isExampleCode(values.employeeCode)) return;
    if (Object.keys(values).length || errors.length) rows.push({ rowNumber, ...values, errors });
    if (rows.length > MAX_ROWS) throw invalidFile('Import up to ' + MAX_ROWS + ' employees per file.');
  });
  if (!rows.length) {
    throw invalidFile('The file does not contain any employee rows. Add your employees below the EXAMPLE rows, which are never imported.');
  }
  return rows;
}

async function readSheet(bytes, contentType) {
  const workbook = new Workbook();
  if (contentType === CSV) {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const sheet = await workbook.csv.read(Readable.from([decoded]), {
      map: value => value,
      parserOptions: { maxRows: MAX_ROWS + 2 },
    });
    if (sheet.rowCount > MAX_ROWS + 1) throw invalidFile('Import up to ' + MAX_ROWS + ' employees per file.');
    return sheet;
  }
  await workbook.xlsx.load(bytes);
  const namedSheet = workbook.worksheets.find(sheet => sheet.name.toLowerCase() === 'employees');
  if (!namedSheet && workbook.worksheets.length !== 1) {
    throw invalidFile('Use one worksheet or name the employee worksheet Employees.');
  }
  return namedSheet ?? workbook.worksheets[0];
}

async function readEmployeeImport(bytes, contentType) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw invalidFile('Choose a CSV or XLSX file.');
  if (bytes.length > MAX_BYTES) throw new AuthError(413, 'REQUEST_TOO_LARGE', 'The import file exceeds 2 MiB.');
  if (contentType !== CSV && contentType !== XLSX) {
    throw new AuthError(415, 'UNSUPPORTED_EMPLOYEE_IMPORT_FILE', 'Choose a CSV or XLSX file.');
  }
  let sheet;
  try {
    sheet = await readSheet(bytes, contentType);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw invalidFile('The file could not be read. Use a UTF-8 CSV or a valid XLSX workbook.');
  }
  return { sha256: createHash('sha256').update(bytes).digest('hex'), rows: readRows(sheet) };
}

const EXAMPLE_PREFIX = 'EXAMPLE-';
const isExampleCode = code => typeof code === 'string' && code.toUpperCase().startsWith(EXAMPLE_PREFIX);

const guidance = {
  employeeCode: ['Required', 'Unique company Employee ID. Must not already exist.'],
  fullName: ['Required', 'Full name of the employee.'],
  workEmail: ['Required', 'Unique official email address. Must not already exist.'],
  departmentId: ['Required', 'Department ID from the Departments sheet (Excel) or the Organization page.'],
  designation: ['Optional', 'Job title, for example Senior Engineer.'],
  reportingManagerCode: ['Optional', 'Employee ID of an existing employee who is the reporting manager.'],
  employmentStatus: ['Optional', 'Active (default) or Inactive. Record exits using Mark Exited.'],
  divisionId: ['Optional', 'If entered, must be the division of the chosen department.'],
  buhId: ['Optional', 'If entered, must be the BUH of the chosen department.'],
};

// Two filled rows that show the expected format, using real eligible departments. They are skipped on import.
function exampleRows(departments) {
  const names = [['Example Employee One', 'Senior Engineer'], ['Example Employee Two', 'Analyst']];
  return names.map(([name, designation], index) => {
    const department = departments[index] ?? departments[0];
    return {
      employeeCode: EXAMPLE_PREFIX + String(index + 1).padStart(3, '0'), fullName: name,
      workEmail: 'example.employee' + (index + 1) + '@example.com', departmentId: department?.departmentId ?? '',
      designation, reportingManagerCode: '', employmentStatus: 'Active',
      divisionId: department?.divisionId ?? '', buhId: department?.buhId ?? '',
    };
  });
}

const csvCell = value => {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/u.test(text) ? '"' + text.replace(/"/gu, '""') + '"' : text;
};

async function employeeImportTemplate(format, departments) {
  const headings = fields.map(([, label]) => label);
  const examples = exampleRows(departments).map(row => fields.map(([key]) => row[key]));
  if (format === 'csv') {
    return Buffer.from('\ufeff' + [headings, ...examples].map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n');
  }
  const workbook = new Workbook();
  // Plain cells only: no cell notes (legacy drawings that some Excel views and web previews fail to render, leaving
  // the sheet blank), fully defined fonts set per cell, and the standard Excel row metrics.
  const sheetOptions = { properties: { defaultRowHeight: 15, dyDescent: 0.25 } };
  const headerFont = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
  const exampleFont = { name: 'Calibri', size: 11, italic: true, color: { argb: 'FF595959' } };
  const styleRow = (row, font) => row.eachCell({ includeEmpty: true }, cell => { cell.font = font; });
  const employees = workbook.addWorksheet('Employees', { ...sheetOptions, views: [{ state: 'frozen', ySplit: 1 }] });
  employees.columns = headings.map((header, index) => ({
    header,
    width: [16, 28, 32, 17, 24, 23, 21, 16, 16][index],
    ...([0, 5].includes(index) && { style: { numFmt: '@' } }),
  }));
  styleRow(employees.getRow(1), headerFont);
  for (const row of examples) styleRow(employees.addRow(row), exampleFont);
  const instructions = workbook.addWorksheet('Instructions', sheetOptions);
  instructions.columns = [
    { header: 'Column', width: 24 }, { header: 'Required?', width: 12 }, { header: 'What to enter', width: 80 },
  ];
  styleRow(instructions.getRow(1), headerFont);
  instructions.addRows(fields.map(([key, label]) => [label, ...guidance[key]]));
  instructions.addRow([]);
  instructions.addRows([
    ['How to use', '', '1. Fill one employee per row on the Employees sheet, below the grey EXAMPLE rows.'],
    ['', '', '2. EXAMPLE- rows are skipped automatically; you may delete them.'],
    ['', '', '3. Up to ' + MAX_ROWS + ' employees per file. Preview shows any row errors before you confirm.'],
  ]);
  const lookup = workbook.addWorksheet('Departments', { ...sheetOptions, views: [{ state: 'frozen', ySplit: 1 }] });
  lookup.columns = [
    ['Department ID', 'departmentId', 17], ['Department', 'departmentName', 31],
    ['Division ID', 'divisionId', 15], ['Division', 'divisionName', 30],
    ['BUH ID', 'buhId', 14], ['BUH', 'buhName', 29],
  ].map(([header, key, width]) => ({ header, key, width }));
  styleRow(lookup.getRow(1), headerFont);
  lookup.addRows(departments);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

module.exports = { CSV, XLSX, MAX_BYTES, MAX_ROWS, readEmployeeImport, employeeImportTemplate, importIssue };
