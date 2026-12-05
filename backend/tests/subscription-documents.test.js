'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const { mkdtemp, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { crc32, deflateSync } = require('node:zlib');
const express = require('express');
const knex = require('knex');
const PDFDocument = require('pdfkit');
const { Workbook } = require('exceljs');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { readOriginalFilename, validateDocument } = require('../src/modules/subscription-documents/document-content.js');
const { createSubscriptionDocumentService, readDocumentSettings } = require('../src/modules/subscription-documents/subscription-document.service.js');
const { createSubscriptionDocumentRoutes } = require('../src/modules/subscription-documents/subscription-document.routes.js');

async function pdf(text = 'Isolated test document') {
  const doc = new PDFDocument();
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  doc.text(text);
  const end = once(doc, 'end');
  doc.end();
  await end;
  return Buffer.concat(chunks);
}

function png() {
  function chunk(type, data) {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4, 'ascii');
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const imageHeader = Buffer.alloc(13);
  imageHeader.writeUInt32BE(1, 0);
  imageHeader.writeUInt32BE(1, 4);
  imageHeader[8] = 8;
  imageHeader[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', imageHeader),
    chunk('IDAT', deflateSync(Buffer.from([0, 1, 2, 3]))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const onePixelJpeg = Buffer.from([
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT',
  '/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB',
  '/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAk',
  'M2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2',
  't7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQD',
  'BAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm',
  'Z2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6',
  '/9oADAMBAAIRAxEAPwAooooA/9k=',
].join(''), 'base64');

test('document validation accepts supported structures and rejects invalid names, sizes and misleading MIME declarations', async () => {
  const workbook = new Workbook();
  workbook.addWorksheet('Fixture').addRow(['Invoice', 'Value']);
  const bytes = await pdf();
  const image = png();
  const fixtures = [
    [bytes, 'application/pdf', 'Agreement.pdf'],
    [image, 'image/png', 'Invoice.png'],
    [onePixelJpeg, 'image/jpeg', 'Renewal.jpeg'],
    [Buffer.from(await workbook.xlsx.writeBuffer()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Adjustment.xlsx'],
    [Buffer.from('Item,Amount\r\n"Fixture, item",12.00\r\n'), 'text/csv', 'Records.csv'],
    [Buffer.from('Item\r\n"Fixture, item"\r\n'), 'text/csv', 'Items.csv'],
  ];
  for (const [content, mime, name] of fixtures) assert.match(validateDocument(content, mime, name, 5_000_000), /^[a-f0-9]{64}$/u);
  assert.equal(readOriginalFilename(encodeURIComponent('Facturé 1.pdf')), 'Facturé 1.pdf');
  for (const name of ['', 'folder/Invoice.pdf', 'folder\\Invoice.pdf', '.Invoice.pdf', 'con.pdf', 'No\u0000Name.pdf']) {
    assert.throws(() => readOriginalFilename(encodeURIComponent(name)), { code: 'INVALID_DOCUMENT_FILENAME' });
  }
  assert.throws(() => validateDocument(bytes, 'application/pdf', 'Agreement.pdf', 12), { status: 413 });
  assert.throws(() => validateDocument(bytes, 'application/pdf', 'Agreement.jpg', 5_000_000), { status: 415 });
  // An inert binary signature sample exercises format rejection without an executable file.
  const unsupportedBytes = Buffer.from([0x4d, 0x5a, 0, 1, 2, 3]);
  for (const [mime, name] of [['application/pdf', 'Attachment.pdf'], ['image/png', 'Attachment.png'], ['image/jpeg', 'Attachment.jpeg']]) {
    assert.throws(() => validateDocument(unsupportedBytes, mime, name, 5_000_000), { status: 415 });
  }
  for (const [content, mime, name] of [[bytes.subarray(0, -20), 'application/pdf', 'Broken.pdf'],
    [Buffer.concat([image, Buffer.from('extra')]), 'image/png', 'Broken.png'],
    [Buffer.from('Header,Value\r\n"Unclosed'), 'text/csv', 'Broken.csv']]) {
    assert.throws(() => validateDocument(content, mime, name, 5_000_000), { status: 415 });
  }
  assert.throws(() => readDocumentSettings({ SUBSCRIPTION_DOCUMENT_STORAGE: 'relative' }), /absolute private directory/u);
  assert.throws(() => readDocumentSettings({ SUBSCRIPTION_DOCUMENT_STORAGE: path.resolve(__dirname, '../../frontend/public') }),
    /outside the application folder/u);
  assert.throws(() => readDocumentSettings({ SUBSCRIPTION_DOCUMENT_MAX_BYTES: 26214401 }), /between 1 and 26214400/u);
});

async function startDocumentFixture(t, service) {
  const origin = 'http://127.0.0.1:5173';
  const sessions = new Map();
  const grants = new Map();
  function allow(id, role, permissions, options = {}) {
    const token = newAuthToken();
    sessions.set(token, { user: { id, role }, passwordChangeRequired: false, ...options });
    grants.set(id, permissions);
    return token;
  }
  const auth = { enabled: true, origin, secureCookies: false, service: { async getSession(token) { return sessions.get(token); } } };
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use('/api/v1', createSubscriptionDocumentRoutes(auth, async id => grants.get(id) ?? [], service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  async function request(suffix, { method = 'GET', token, body, mimeType = 'application/pdf', filename = 'Fixture.pdf', csrf = true } = {}) {
    const csrfToken = newAuthToken();
    const cookies = ['iam_csrf=' + csrfToken];
    if (token) cookies.push('iam_session=' + token);
    const headers = { Origin: origin, Cookie: cookies.join('; ') };
    if (csrf) headers['X-CSRF-Token'] = csrfToken;
    if (body) {
      headers['Content-Type'] = mimeType;
      headers['X-Document-Filename'] = encodeURIComponent(filename);
    }
    return await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + suffix,
      { method, headers, ...(body && { body }) });
  }
  return { allow, request };
}

test('document routes require staff view and write permissions and enforce CSRF before file content', async t => {
  const unused = () => assert.fail('Untrusted request must not reach the service');
  const service = { maxBytes: 32, list: unused, read: unused, download: unused, upload: unused };
  const { allow, request } = await startDocumentFixture(t, service);
  const admin = allow(1, 'admin', ['dashboard.admin.view', 'settings.manage']);
  const managerRead = allow(2, 'it_manager', ['subscriptions.view']);
  const buh = allow(3, 'business_user', ['subscriptions.view', 'subscriptions.update']);
  const preview = allow(4, 'admin', ['dashboard.admin.view', 'settings.manage'], { developmentEmployeeCodeLogin: true });
  const base = '/subscriptions/1/documents';
  assert.equal((await request(base + '/1/download')).status, 401);
  assert.equal((await request(base + '/1', { token: buh })).status, 403);
  assert.equal((await request(base, { token: preview })).status, 403);
  const upload = { method: 'POST', body: Buffer.from('Fixture') };
  assert.equal((await request(base, { ...upload, token: admin, csrf: false })).status, 403);
  assert.equal((await request(base, { ...upload, token: managerRead })).status, 403);
  assert.equal((await request(base, { ...upload, token: admin, mimeType: 'text/plain' })).status, 415);
  assert.equal((await request(base, { ...upload, token: admin, body: Buffer.alloc(33) })).status, 413);
  const preflight = await request(base, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /X-Document-Filename/u);
});

async function migrate(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory)
        .filter(file => file.endsWith('.cjs') && file <= '20261127140001_create_subscription_documents.cjs').sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

test('isolated MySQL persists, scope-checks and protects document metadata and private file bytes', {
  skip: process.env.SUBSCRIPTION_DOCUMENTS_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local MySQL fixture.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'subscription_document_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  const storageDirectory = await mkdtemp(path.join(tmpdir(), 'assetcentral-documents-fixture-'));
  t.after(async () => {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
    await rm(storageDirectory, { recursive: true, force: true });
  });
  await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
  created = true;
  const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
  assert.equal(selected, schema);
  await migrate(db);

  const [roleId] = await db('roles').insert({ code: 'document_fixture', name: 'Document Fixture' });
  const [adminEmployee] = await db('employees').insert({ employee_code: 'DOC-001', full_name: 'Fixture IT Admin', work_email: 'admin@document.test' });
  const [managerEmployee] = await db('employees').insert({ employee_code: 'DOC-002', full_name: 'Fixture IT Manager', work_email: 'manager@document.test' });
  const [adminId] = await db('users').insert({ employee_id: adminEmployee, role_id: roleId, password_hash: 'fixture-hash', status: 'active' });
  const [managerId] = await db('users').insert({ employee_id: managerEmployee, role_id: roleId, password_hash: 'fixture-hash', status: 'active' });
  const [vendorId] = await db('vendors').insert({ vendor_name: 'Fixture Document Vendor' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Fixture Documents', status: 'active' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Fixture Document Product' });
  async function newSubscription(label) {
    const [id] = await db('subscriptions').insert({ vendor_id: vendorId, product_id: productId, subscription_name: label });
    const [termId] = await db('subscription_terms').insert({ subscription_id: id, billing_cycle: 'monthly', status: 'current' });
    const [historyId] = await db('subscription_financial_history').insert({
      subscription_term_id: termId, currency: 'USD', effective_from: '2027-01-01', total_amount: '10.00', changed_by: adminId,
    });
    const [invoiceId] = await db('subscription_invoices').insert({
      subscription_id: id, invoice_number: 'Invoice ' + id, currency: 'USD', invoice_amount: '10.00',
    });
    const [renewalId] = await db('subscription_renewals').insert({ subscription_term_id: termId, renewal_status: 'pending' });
    return { id, termId, historyId, invoiceId, renewalId };
  }
  const first = await newSubscription('Fixture subscription 1');
  const second = await newSubscription('Fixture subscription 2');
  const maxBytes = 32 * 1024;
  const service = createSubscriptionDocumentService({ database: () => db, settings: { storageDirectory, maxBytes } });
  const { request, allow } = await startDocumentFixture(t, service);
  const adminToken = allow(adminId, 'admin', ['dashboard.admin.view', 'settings.manage']);
  const managerToken = allow(managerId, 'it_manager', ['subscriptions.view', 'subscriptions.update']);
  const fixturePdf = await pdf();
  const base = '/subscriptions/' + first.id + '/documents';
  const other = '/subscriptions/' + second.id + '/documents';
  function upload(documentType, relatedRecordId, token = adminToken, url = base, body = fixturePdf) {
    const query = '?documentType=' + documentType + (relatedRecordId == null ? '' : '&relatedRecordId=' + relatedRecordId);
    return request(url + query, { method: 'POST', token, body, filename: 'Fixture contract.pdf' });
  }
  const types = [
    ['contract', null], ['contract', first.termId], ['invoice', first.invoiceId],
    ['price_revision', first.historyId], ['financial_adjustment', first.historyId], ['renewal', first.renewalId],
  ];
  const items = [];
  for (const [type, target] of types) {
    const firstUpload = upload(type, target);
    const retry = type === 'contract' && target == null ? upload(type, target) : null;
    const [response, repeated] = await Promise.all([firstUpload, retry]);
    assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
    const { item } = await response.json();
    if (repeated) {
      assert.equal(repeated.status, 201);
      assert.deepEqual((await repeated.json()).item, item);
    }
    assert.equal(item.documentType, type);
    assert.equal(item.relatedRecordId, target);
    assert.equal(item.fileSize, fixturePdf.length);
    assert.equal(item.uploadedBy, adminId);
    assert.equal(item.uploadedByName, 'Fixture IT Admin');
    assert.ok(!Object.keys(item).some(key => /storage|path/i.test(key)));
    items.push(item);
  }
  assert.equal((await upload('invoice', second.invoiceId)).status, 404);
  assert.equal((await upload('contract', second.termId)).status, 404);
  assert.equal((await upload('renewal', second.renewalId)).status, 404);
  assert.equal((await upload('price_revision', second.historyId)).status, 404);
  assert.equal((await upload('financial_adjustment', first.historyId, managerToken)).status, 403);
  assert.equal((await upload('contract', null, adminToken, base, Buffer.from([0x4d, 0x5a, 0, 1]))).status, 415);
  const adminList = await (await request(base, { token: adminToken })).json();
  assert.equal(adminList.items.length, 6);
  assert.equal(adminList.options.maxBytes, maxBytes);
  assert.deepEqual(adminList.options.targets.invoice.map(item => item.id), [first.invoiceId]);
  const managerList = await (await request(base + '?documentType=renewal&relatedRecordId=' + first.renewalId, { token: managerToken })).json();
  assert.equal(managerList.items.length, 1);
  assert.equal(managerList.actions.upload, true);
  const scopedEvidence = await request(base + '?documentType=financial_adjustment&relatedRecordId=' + first.historyId, { token: managerToken });
  const managerEvidence = await scopedEvidence.json();
  assert.equal(managerEvidence.items.length, 1);
  assert.equal(managerEvidence.actions.upload, false);
  assert.match(managerEvidence.uploadBlocker, /authorized administrator/u);
  assert.ok(!managerList.options.allowedDocumentTypes.includes('financial_adjustment'));

  const contract = items[0];
  const detail = await request(base + '/' + contract.id, { token: managerToken });
  assert.deepEqual((await detail.json()).item, contract);
  assert.equal((await request(other + '/' + contract.id, { token: managerToken })).status, 404);
  assert.equal((await request(other + '/' + contract.id + '/download', { token: adminToken })).status, 404);
  const download = await request(base + '/' + contract.id + '/download', { token: managerToken });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('Content-Disposition'), /^attachment;/u);
  assert.equal(download.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(download.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), fixturePdf);
  const records = await db('subscription_documents').where('subscription_id', first.id).orderBy('id');
  assert.equal(new Set(records.map(row => row.storage_key)).size, 6);
  const badInvoice = { ...records.find(row => row.document_type === 'invoice'), id: undefined,
    subscription_id: second.id, storage_key: randomUUID() };
  await assert.rejects(db('subscription_documents').insert(badInvoice), { code: 'ER_NO_REFERENCED_ROW_2' });
  await assert.rejects(db('subscription_documents').where('id', contract.id).update({ original_filename: 'Changed.pdf' }), { code: 'ER_SIGNAL_EXCEPTION' });
  await assert.rejects(db('subscription_documents').where('id', contract.id).del(), { code: 'ER_SIGNAL_EXCEPTION' });
  assert.equal((await db('audit_logs').where({ action: 'document_uploaded', actor_user_id: adminId }).select('id')).length, 6);
  await assert.rejects(service.upload(String(first.id), { documentType: 'contract' },
    { bytes: await pdf('Isolated failed upload fixture'), mimeType: 'application/pdf', encodedFilename: 'Fixture.pdf' },
    { canUpload: true, canUploadAdjustment: true, actorUserId: adminId + managerId + 1000 }), { code: 'ER_NO_REFERENCED_ROW_2' });
  assert.equal((await readdir(storageDirectory)).length, 6);
  assert.equal((await db('subscription_documents').select('id')).length, 6);
  await db('subscriptions').where('id', first.id).update({ status: 'cancelled' });
  await db('subscriptions').where('id', first.id).update({ status: 'archived' });
  assert.equal((await upload('contract', null)).status, 409);
  const archivedDocuments = await (await request(base, { token: adminToken })).json();
  assert.equal(archivedDocuments.actions.upload, false);
  assert.match(archivedDocuments.uploadBlocker, /Archived subscriptions/u);
  assert.equal((await request(base + '/' + contract.id + '/download', { token: managerToken })).status, 200);
});
