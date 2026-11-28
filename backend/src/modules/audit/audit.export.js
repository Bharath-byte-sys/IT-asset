'use strict';

const { Workbook } = require('exceljs');

function pretty(value) {
  return value == null ? '' : JSON.stringify(value, null, 2);
}

async function exportAuditWorkbook(items) {
  const workbook = new Workbook();
  workbook.creator = 'AssetCentral';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('Audit Log', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Audit ID', key: 'id', width: 16 }, { header: 'User', key: 'userName', width: 28 },
    { header: 'User ID', key: 'userId', width: 14 }, { header: 'Module', key: 'module', width: 22 },
    { header: 'Action', key: 'action', width: 28 }, { header: 'Record ID', key: 'recordId', width: 16 },
    { header: 'Timestamp (UTC)', key: 'occurredAt', width: 28 }, { header: 'Remarks', key: 'remarks', width: 42 },
    { header: 'Previous values', key: 'previousValues', width: 58 }, { header: 'New values', key: 'newValues', width: 58 },
    { header: 'IP address', key: 'ipAddress', width: 20 },
  ];
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF222222' } };
  for (const item of items) sheet.addRow({ ...item, previousValues: pretty(item.previousValues), newValues: pretty(item.newValues) });
  sheet.getColumn('previousValues').alignment = { wrapText: true, vertical: 'top' };
  sheet.getColumn('newValues').alignment = { wrapText: true, vertical: 'top' };
  sheet.getColumn('remarks').alignment = { wrapText: true, vertical: 'top' };
  sheet.autoFilter = { from: 'A1', to: 'K1' };
  const context = workbook.addWorksheet('Context');
  context.addRows([['Export', 'Centralized audit log'], ['Matching rows', items.length],
    ['Generated at (UTC)', new Date().toISOString()], ['Access', 'Read-only IT Admin export']]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

module.exports = { exportAuditWorkbook };
