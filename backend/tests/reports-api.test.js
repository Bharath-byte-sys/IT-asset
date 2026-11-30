'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Writable } = require('node:stream');
const test = require('node:test');
const express = require('express');
const { Workbook } = require('exceljs');
const PDFDocument = require('pdfkit');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createReportsRoutes } = require('../src/modules/reports/reports.routes.js');
const { createReportsService } = require('../src/modules/reports/reports.service.js');
const { exportReport, writeReport } = require('../src/modules/reports/reports.export.js');

test('reports and both exports use the same authorized filters and rows', async t => {
  const origin = 'http://localhost:5173';
  const accounts = [
    ['admin', ['dashboard.admin.view', 'licenses.view']],
    ['it_manager', ['reports.view', 'licenses.view', 'subscriptions.view']],
    ['it_manager', ['reports.view', 'licenses.view']],
    ['it_manager', ['licenses.view', 'subscriptions.view']],
    ['business_user', ['reports.view', 'subscriptions.view', 'licenses.view']],
    ['admin', ['dashboard.admin.view', 'licenses.view'], true],
  ].map(([role, grants, developmentEmployeeCodeLogin], index) => ({
    token: newAuthToken(), user: { role, id: String(index + 1) }, grants, developmentEmployeeCodeLogin,
  }));
  const calls = [];
  const definitionRows = [
    { departmentName: 'Delta Engineering', currency: 'INR', amount: '120.25' },
    { departmentName: 'Outside Research', currency: 'INR', amount: '990.00' },
    { departmentName: 'Delta Security', currency: 'INR', amount: '9.00' },
    { departmentName: 'Delta Projects', currency: 'INR', amount: '64.00' },
  ];
  const database = () => ({
    async transaction(work, options) {
      assert.deepEqual(options, { readOnly: true });
      return work({});
    },
  });
  const service = createReportsService({
    database,
    catalogReader: async () => ({ filters: {}, asOf: '2026-11-27' }),
    async licenseReader(_db, type, filters) {
      calls.push({ type, filters });
      if (type === 'unused-licenses') return { rows: [], asOf: '2026-11-27' };
      return { rows: [{
        subscriptionName: 'Fixture subscription', purchasedSeats: 10, assignedSeats: 4, pendingSeats: 1,
        occupiedSeats: 5, unusedSeats: 5, utilizationPercentage: 50,
      }], asOf: '2026-11-27' };
    },
    async subscriptionReader(_db, type, filters) {
      calls.push({ type, filters });
      return { rows: type === 'subscription-master'
        ? [{ subscriptionName: 'Fixture subscription', purchasedSeats: 10, allocatedSeats: 4, availableSeats: 5 }]
        : [{ subscriptionName: 'Fixture subscription', previousPrice: '22.00', revisedPrice: '1700.00',
          previousCurrency: 'USD', currency: 'INR', effectiveFrom: '2026-11-12' }], asOf: '2026-11-27' };
    },
    async renewalReader(_db, filters) {
      calls.push({ type: 'renewal-report', filters });
      return { rows: [{ subscriptionName: 'Fixture subscription', renewalDate: '2026-12-01',
        previousCost: '200.00', currency: 'USD', expectedRenewalCost: '16000.00',
        renewalCurrency: 'INR', renewalStatus: 'review_required' }], asOf: '2026-11-27' };
    },
    async financialReader(_db, type, filters) {
      calls.push({ type, filters });
      const rows = definitionRows.filter(row => !filters.q || row.departmentName.includes(filters.q));
      return { rows, asOf: '2026-11-27', summary: { status: rows.length ? 'ready' : 'empty' } };
    },
  });

  const app = express();
  const auth = { enabled: true, origin,
    service: { async getSession(token) { return accounts.find(account => account.token === token); } } };
  app.use('/api/v1/reports', createReportsRoutes(auth, async (id, _role, requested) =>
    requested.filter(code => accounts[Number(id) - 1].grants.includes(code)), service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  function request(path, index) {
    const headers = { Origin: origin };
    if (accounts[index]) headers.Cookie = 'iam_session=' + accounts[index].token;
    return fetch('http://127.0.0.1:' + server.address().port + '/api/v1/reports/' + path, { headers });
  }

  const finance = 'department-expenditure';
  assert.equal((await request('catalog')).status, 401);
  for (const index of [3, 4, 5]) {
    assert.equal((await request('catalog', index)).status, 403);
    assert.equal((await request(finance + '/export?format=xlsx', index)).status, 403);
  }
  assert.equal((await request(finance + '/export?format=pdf', 2)).status, 403);
  const catalog = await request('catalog', 2);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await catalog.json()).reports.map(report => report.type),
    ['license-utilization', 'unused-licenses', 'employee-allocations', 'license-movements']);
  const adminCatalog = (await (await request('catalog', 0)).json()).reports;
  assert.equal(adminCatalog.length, 13);
  for (const added of ['subscription-master', 'subscription-change-history', 'renewal-report', 'category-expenditure']) {
    assert.ok(adminCatalog.some(report => report.type === added));
  }
  assert.deepEqual(calls, []);

  for (const path of [
    finance + '?month=11', finance + '?from=2026-02-31', finance + '?from=2026-12-01&to=2026-01-01',
    finance + '?financialYear=2026', finance + '?financialYear=2026&financialYearStartMonth=4&from=2026-04-01',
    finance + '?buhId=0', finance + '?sort=inside_sql', finance + '?direction=up', finance + '?renewalStatus=expired',
    finance + '?vendorId=1&vendorId=2', finance + '?pageSize=101', finance + '/export?format=csv',
    // Capacity snapshots accept one "as of" date (`to`), never a range or financial year.
    'license-utilization?from=2026-12-01', 'license-utilization?from=2026-12-01&to=2026-12-05',
    'unused-licenses?financialYear=2026', 'license-utilization?to=2026-02-31',
  ]) assert.equal((await request(path, 1)).status, 400, path);
  assert.equal((await request('unknown', 1)).status, 404);
  assert.deepEqual(calls, []);

  const licenses = await (await request('license-utilization', 1)).json();
  assert.equal(licenses.rows[0].occupiedSeats, 5);
  assert.equal(licenses.rows[0].assignedSeats, 4);
  const query = 'q=Delta&financialYear=2026&financialYearStartMonth=4&buhId=3&divisionId=2&departmentId=9'
    + '&vendorId=5&productId=8&status=active&sort=amount&direction=asc&page=2&pageSize=1';
  const page = await (await request(finance + '?' + query, 1)).json();
  assert.equal(page.rows[0].departmentName, 'Delta Projects');
  assert.deepEqual(page.pagination, { page: 2, pageSize: 1, total: 3, totalPages: 3 });

  const xlsx = await request(finance + '/export?' + query + '&format=xlsx', 1);
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.headers.get('content-length'), null);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/u);
  assert.match(xlsx.headers.get('content-disposition'), /department-expenditure\.xlsx/u);
  const workbook = new Workbook();
  await workbook.xlsx.load(Buffer.from(await xlsx.arrayBuffer()));
  const sheet = workbook.getWorksheet('Report');
  assert.deepEqual(sheet.getRow(1).values.slice(1), [
    'BUH', 'Division', 'Department', 'Month', 'Subscription count', 'Currency', 'Monthly expenditure', 'Annualized expenditure',
  ]);
  assert.deepEqual([2, 3, 4].map(row => [sheet.getRow(row).getCell(3).value, sheet.getRow(row).getCell(7).value]), [
    ['Delta Security', 'INR 9.00'], ['Delta Projects', 'INR 64.00'], ['Delta Engineering', 'INR 120.25'],
  ]);

  const pdf = await request(finance + '/export?' + query + '&format=pdf', 1);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-length'), null);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /department-expenditure\.pdf/u);
  assert.match(Buffer.from(await pdf.arrayBuffer()).toString('latin1'), /^%PDF-[0-9.]+/u);
  assert.deepEqual(calls.slice(-3), Array.from({ length: 3 }, () => ({
    type: finance,
    filters: { from: '2026-04-01', to: '2027-03-31', buhId: 3, divisionId: 2, departmentId: 9,
      vendorId: 5, productId: 8, status: 'active', q: 'Delta' },
  })));

  const empty = await (await request(finance + '?q=Missing', 0)).json();
  assert.deepEqual(empty.rows, []);
  assert.match(empty.emptyMessage, /No approved expenditure has been posted/u);
  assert.equal((await request('renewal-report', 2)).status, 403);
  const master = await (await request('subscription-master?from=2026-10-01&status=active', 1)).json();
  assert.equal(master.rows[0].purchasedSeats, 10);
  const renewal = await (await request('renewal-report?renewalStatus=review_required&status=active&to=2026-12-31', 1)).json();
  assert.equal(renewal.rows[0].expectedRenewalCost, '16000.00');
  assert.deepEqual(calls.at(-1).filters, { from: undefined, to: '2026-12-31', status: 'active', renewalStatus: 'review_required' });
  for (const [type, priorKey, revisedKey, previous, revised] of [
    ['subscription-change-history', 'Previous price', 'Revised price', 'USD 22.00', 'INR 1700.00'],
    ['renewal-report', 'Previous recorded cost', 'Expected renewal cost', 'USD 200.00', 'INR 16000.00'],
  ]) {
    const download = await request(type + '/export?format=xlsx', 0);
    assert.equal(download.status, 200);
    const sheetFile = new Workbook();
    await sheetFile.xlsx.load(Buffer.from(await download.arrayBuffer()));
    const sheet = sheetFile.getWorksheet('Report');
    const headings = sheet.getRow(1).values;
    assert.equal(sheet.getRow(2).getCell(headings.indexOf(priorKey)).value, previous);
    assert.equal(sheet.getRow(2).getCell(headings.indexOf(revisedKey)).value, revised);
  }

  for (const definition of adminCatalog) {
    const list = await request(definition.type, 0);
    assert.equal(list.status, 200, definition.type);
    const payload = await list.json();
    const book = await request(definition.type + '/export?format=xlsx', 0);
    assert.equal(book.status, 200, definition.type);
    const file = new Workbook();
    await file.xlsx.load(Buffer.from(await book.arrayBuffer()));
    assert.deepEqual(file.getWorksheet('Report').getRow(1).values.slice(1), definition.columns.map(column => column.label));
    assert.equal(file.getWorksheet('Report').actualRowCount, payload.pagination.total + 1, definition.type);
    const pdf = await request(definition.type + '/export?format=pdf', 0);
    assert.equal(pdf.status, 200, definition.type);
    assert.match(Buffer.from(await pdf.arrayBuffer()).toString('latin1'), /^%PDF-[\s\S]+%%EOF\s*$/u, definition.type);
  }
});

test('PDF pagination supports many rows and wraps long report values', async () => {
  const report = {
    label: 'License Movement History Report', type: 'license-movements', format: 'pdf',
    columns: [{ key: 'departmentName', label: 'Department', format: 'text' },
      { key: 'subscriptionName', label: 'Subscription', format: 'text' }],
    rows: Array.from({ length: 150 }, (_, index) => ({ departmentName: 'R&D Office',
      subscriptionName: ('Engineering tools and workflow suite ' + index + ' ').repeat(5) })),
    filters: {}, asOf: '2026-11-27',
  };
  const pdf = (await exportReport(report)).buffer.toString('latin1');
  assert.match(pdf, /^%PDF-/u);
  const pageCount = (pdf.match(/\/Type \/Page\b/gu) ?? []).length;
  assert.ok(pageCount > 1);
  assert.match(pdf, new RegExp('/Count ' + pageCount + '\\b', 'u'));
  assert.match(pdf, /%%EOF/u);
});

test('streamed PDFs repeat headings and preserve the full organization distribution across pages', async t => {
  const lines = Array.from({ length: 180 }, (_, index) =>
    'Department ' + (index + 1) + ' · Technical Support and Asset Operations · Assigned 2 / Pending 0');
  const drawText = t.mock.method(PDFDocument.prototype, 'text');
  const report = {
    label: 'License Utilization Report', type: 'license-utilization', format: 'pdf',
    columns: [
      { key: 'subscriptionName', label: 'Subscription', format: 'text' },
      { key: 'purchasedSeats', label: 'Purchased seats', format: 'integer' },
      { key: 'organization', label: 'Organization distribution', format: 'multiline' },
    ],
    filters: {}, asOf: '2026-11-27', totalRows: 1,
    rows: (async function* () {
      yield { subscriptionName: 'Fixture shared pool', purchasedSeats: 360, organization: lines.join('\n') };
    })(),
  };
  const pdf = (await exportReport(report)).buffer.toString('latin1');
  const pages = (pdf.match(/\/Type \/Page\b/gu) ?? []).length;
  assert.ok(pages > 1);
  const calls = drawText.mock.calls.map(call => call.arguments[0]);
  assert.deepEqual(calls.filter(line => /^Page \d+$/u.test(line)),
    Array.from({ length: pages }, (_, index) => 'Page ' + (index + 1)));
  assert.equal(calls.filter(line => line === 'Organization distribution').length, pages);
  assert.equal(calls.filter(line => line === '360').length, 1);
  assert.deepEqual(calls.filter(line => line.startsWith('Department ')).flatMap(part => part.split('\n')), lines);
  assert.match(pdf, /%%EOF/u);
});

test('streamed XLSX rows retain numeric and currency values in sequence', async () => {
  const report = {
    label: 'Recorded expenditure', type: 'department-expenditure', format: 'xlsx',
    columns: [
      { key: 'month', label: 'Month', format: 'text' },
      { key: 'subscriptionCount', label: 'Subscription count', format: 'integer' },
      { key: 'amount', label: 'Expenditure', format: 'money' },
    ],
    filters: { from: '2026-11-01', to: '2026-11-30' }, asOf: '2026-11-27', totalRows: 2,
    rows: (async function* () {
      yield { month: '2026-11', subscriptionCount: 2, currency: 'USD', amount: '1200.25' };
      yield { month: '2026-11', subscriptionCount: 1, currency: 'INR', amount: '9850.05' };
    })(),
  };
  const workbook = new Workbook();
  await workbook.xlsx.load((await exportReport(report)).buffer);
  const reportSheet = workbook.getWorksheet('Report');
  assert.deepEqual(reportSheet.getRow(2).values.slice(1), ['2026-11', 2, 'USD 1200.25']);
  assert.deepEqual(reportSheet.getRow(3).values.slice(1), ['2026-11', 1, 'INR 9850.05']);
  assert.equal(reportSheet.actualRowCount, 3);
  assert.equal(workbook.getWorksheet('Context').getCell('B3').value, 2);
});

test('streamed exports close row iterators on abort and reject incomplete results', async () => {
  const base = {
    label: 'Fixture', type: 'employee-allocations', columns: [{ key: 'name', label: 'Employee', format: 'text' }],
    filters: {}, asOf: '2026-11-27', totalRows: 2,
  };
  const sink = () => new Writable({ write(_chunk, _encoding, done) { done(); } });
  for (const format of ['pdf', 'xlsx']) {
    const controller = new AbortController();
    let closed = false;
    const rows = (async function* () {
      try {
        yield { name: 'First employee' };
        controller.abort(new Error('Fixture cancelled download'));
        yield { name: 'Second employee' };
      } finally {
        closed = true;
      }
    })();
    await assert.rejects(writeReport({ ...base, format, rows }, sink(), { signal: controller.signal }),
      /Fixture cancelled download|aborted/u);
    assert.equal(closed, true);
    await assert.rejects(writeReport({ ...base, format, rows: [{ name: 'First employee' }] }, sink()),
      /Report row count changed/u);
  }
});
