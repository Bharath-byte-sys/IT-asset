'use strict';

const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { ValueType, Workbook } = require('exceljs');
const { lists, sheets } = require('./spec.js');

const LIST_SHEET = 'Lists';
const DATA_ROWS = 1000;

function columnLetter(index) {
  let n = index; let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/**
 * Builds the import workbook. `reference` (optional) lists organization units and
 * accounts so the person filling it can copy exact names. `rows` (optional) pre-fills
 * data rows keyed by sheet key (used by the fictional sample fixture).
 */
async function buildWorkbook(file, { reference = null, rows = {}, title = 'AssetCentral business data import' } = {}) {
  const wb = new Workbook();
  wb.creator = 'AssetCentral';
  wb.created = new Date();

  const intro = wb.addWorksheet('Instructions');
  intro.columns = [{ width: 26 }, { width: 110 }];
  const lines = [
    [title],
    [],
    ['How to use', 'Fill the numbered sheets in order. Row 1 holds the column names: do not rename, move or delete columns.'],
    ['', 'Columns marked * are required. Use the dropdowns where offered. Dates: YYYY-MM-DD or real Excel dates.'],
    ['', 'Names must match exactly between sheets (Vendor Name, Category Name, Product Name, Subscription Key).'],
    ['', 'Use only verified source records (contracts, invoices, purchase orders). Do not enter estimates or placeholders.'],
    ['', 'Leave a sheet empty if you have no data for it. Records that already exist in AssetCentral are skipped, not duplicated.'],
    [],
    ['Check first (no changes)', 'npm.cmd --prefix backend run import:business-data -- --dry-run --source "<this file>"'],
    ['Then import', 'npm.cmd --prefix backend run import:business-data -- --apply --source "<this file>" --email <IT Admin email>'],
    ['', 'The import signs in through the running AssetCentral API (password typed hidden) and uses the same workflows as the UI.'],
    [],
    ['Workflow order', 'Sheet'],
    ...sheets.map(sheet => [sheet.step, sheet.name + ': ' + sheet.purpose]),
    ['Approval requests', 'Created automatically when a purchase exceeds the approval policy. An authorized IT Admin approves them in Approval Requests; run the import again afterwards to continue allocations.'],
    ['Renewals', 'Listed automatically when a subscription renewal date enters its notice window. Review and submit them in Renewals.'],
    ['Exit queue', 'Filled automatically when an employee exit is recorded in Employees. Seats are then revoked from Exit Queue.'],
    ['Dashboards and reports', 'Calculated from these records. Nothing is entered for them.'],
  ];
  for (const line of lines) intro.addRow(line);
  intro.getRow(1).font = { bold: true, size: 14 };
  intro.getColumn(1).font = { bold: true };
  intro.getColumn(2).alignment = { wrapText: true, vertical: 'top' };

  const listSheet = wb.addWorksheet(LIST_SHEET);
  const listRange = {};
  Object.entries(lists).forEach(([name, values], index) => {
    const col = columnLetter(index + 1);
    listSheet.getCell(col + '1').value = name;
    values.forEach((value, row) => { listSheet.getCell(col + (row + 2)).value = value; });
    listRange[name] = LIST_SHEET + '!$' + col + '$2:$' + col + '$' + (values.length + 1);
  });
  listSheet.state = 'hidden';

  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = sheet.columns.map(([header, , rule]) => ({
      header: header + (rule.req ? ' *' : ''), width: Math.min(Math.max(header.length + 6, 16), 40),
    }));
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    sheet.columns.forEach(([, , rule], index) => {
      const col = columnLetter(index + 1);
      const note = [rule.req ? 'Required.' : 'Optional.', rule.help, rule.max && rule.type !== 'list' ? 'Max ' + rule.max + ' characters.' : '']
        .filter(Boolean).join(' ');
      ws.getCell(col + '1').note = note;
      const range = col + '2:' + col + (DATA_ROWS + 1);
      if (rule.type === 'list') {
        ws.dataValidations.add(range, { type: 'list', allowBlank: !rule.req, formulae: [listRange[rule.list]],
          showErrorMessage: true, errorTitle: 'Choose from the list', error: 'Use one of the listed values.' });
      } else if (rule.type === 'date') {
        ws.getColumn(index + 1).numFmt = 'yyyy-mm-dd';
      } else if (['money', 'percent', 'rate', 'int'].includes(rule.type)) {
        ws.getColumn(index + 1).numFmt = rule.type === 'int' ? '0' : '@';
      } else {
        ws.getColumn(index + 1).numFmt = '@';
      }
    });
    for (const values of rows[sheet.key] ?? []) {
      ws.addRow(sheet.columns.map(([, key]) => values[key] ?? null));
    }
  }

  if (reference) {
    const ref = wb.addWorksheet('Reference');
    ref.columns = [{ header: 'BUH Code', width: 14 }, { header: 'Division Name', width: 34 }, { header: 'Department Name', width: 38 },
      { header: 'Existing Cost Center', width: 22 }];
    ref.getRow(1).font = { bold: true };
    for (const row of reference.organization) ref.addRow([row.buhCode, row.divisionName, row.departmentName, row.costCenterCode]);
    ref.addRow([]);
    ref.addRow(['IT Manager accounts (Responsible IT Manager Email)']).font = { bold: true };
    for (const email of reference.itManagers) ref.addRow([email]);
    ref.addRow([]);
    ref.addRow(['Employee codes are checked against the Employees list during the dry run.']);
  }

  await wb.xlsx.writeFile(file);
}

function cellText(cell) {
  const { value } = cell;
  switch (cell.type) {
    case ValueType.Null: case ValueType.Merge: return null;
    case ValueType.Date: return value.toISOString().slice(0, 10);
    case ValueType.Number: return String(value);
    case ValueType.Boolean: return value ? 'Yes' : 'No';
    case ValueType.RichText: return value.richText.map(part => part.text).join('');
    case ValueType.Hyperlink: return typeof value.text === 'string' ? value.text : value.hyperlink;
    case ValueType.Formula: case ValueType.SharedString: {
      const result = value?.result ?? null;
      if (result instanceof Date) return result.toISOString().slice(0, 10);
      return result == null ? null : String(result);
    }
    default: return typeof value === 'string' ? value : value == null ? null : String(value);
  }
}

/** Reads a filled workbook. Returns rows per sheet key and structural issues. */
async function readWorkbook(file) {
  let bytes;
  try {
    bytes = await readFile(file);
  } catch (error) {
    throw new Error(error.code === 'ENOENT' ? 'The import workbook was not found.' : 'The import workbook could not be read.');
  }
  const wb = new Workbook();
  try {
    await wb.xlsx.load(bytes);
  } catch {
    throw new Error('The import workbook is not a valid .xlsx file.');
  }
  const issues = [];
  const data = {};
  for (const sheet of sheets) {
    data[sheet.key] = [];
    const ws = wb.getWorksheet(sheet.name);
    if (!ws) { issues.push({ sheet: sheet.name, row: 0, field: '-', message: 'Sheet is missing (keep all template sheets, even empty ones).' }); continue; }
    sheet.columns.forEach(([header, , rule], index) => {
      const found = (cellText(ws.getRow(1).getCell(index + 1)) ?? '').replace(/\s*\*$/u, '').trim();
      if (found !== header) issues.push({ sheet: sheet.name, row: 1, field: header, message: 'Expected column "' + header + (rule.req ? ' *' : '') + '" in column ' + columnLetter(index + 1) + '.' });
    });
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;
      const record = { rowNumber };
      let filled = false;
      sheet.columns.forEach(([, key], index) => {
        const text = cellText(row.getCell(index + 1));
        const trimmed = text == null ? null : text.trim() || null;
        record[key] = trimmed;
        if (trimmed !== null) filled = true;
      });
      if (filled) data[sheet.key].push(record);
    });
  }
  return { sha256: createHash('sha256').update(bytes).digest('hex'), data, issues };
}

module.exports = { buildWorkbook, readWorkbook };
