'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createAuditService, writeAuditEvent } = require('../src/modules/audit/audit.service.js');
const { createCatalogService } = require('../src/modules/vendors/catalog.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createCostAllocationRepository } = require('../src/modules/cost-allocation/cost-allocation.repository.js');

async function migrateFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

test('isolated MySQL central audit writes are redacted, filterable and append-only', {
  skip: process.env.AUDIT_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for audit fixtures.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'audit_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    await migrateFixture(db);
    const [roleId] = await db('roles').insert({ code: 'admin', name: 'Admin' });
    const [employeeId] = await db('employees').insert({ employee_code: 'AUDIT-ADMIN', full_name: 'Audit Admin',
      work_email: 'audit-admin@example.invalid' });
    const [userId] = await db('users').insert({ employee_id: employeeId, role_id: roleId,
      password_hash: 'fixture-disabled', status: 'active' });

    const userEvent = await writeAuditEvent(db, { actorUserId: userId, module: 'subscriptions', action: 'updated',
      recordId: 9, previousValues: { status: 'draft', passwordHash: 'must-not-persist' },
      newValues: { status: 'active', nested: { sessionToken: 'must-not-persist' } }, remarks: 'Reviewed change.',
      ipAddress: '127.0.0.1' });
    const systemEvent = await writeAuditEvent(db, { actorUserId: null, module: 'subscriptions', action: 'expired',
      recordId: 10, previousValues: { status: 'active' }, newValues: { status: 'expired' },
      remarks: 'Scheduled expiry check.' });

    const stored = await db('audit_logs').where({ id: userEvent }).first();
    const previous = typeof stored.previous_values === 'string' ? JSON.parse(stored.previous_values) : stored.previous_values;
    const next = typeof stored.new_values === 'string' ? JSON.parse(stored.new_values) : stored.new_values;
    assert.equal(previous.passwordHash, '[REDACTED]');
    assert.equal(next.nested.sessionToken, '[REDACTED]');
    assert.equal((await db('audit_logs').where({ id: systemEvent }).first()).actor_user_id, null);

    const service = createAuditService({ database: () => db });
    const result = await service.list({ module: 'subscriptions', action: 'updated', q: 'Audit Admin', pageSize: '10' });
    assert.equal(result.pagination.total, 1);
    assert.equal(result.items[0].userName, 'Audit Admin');
    assert.deepEqual(result.items[0].newValues, { status: 'active', nested: { sessionToken: '[REDACTED]' } });
    assert.deepEqual(result.filterOptions.users, [{ id: String(userId), name: 'Audit Admin' }]);

    const catalog = createCatalogService(createCatalogRepository(() => db));
    const actor = { actorUserId: userId, ipAddress: '127.0.0.1' };
    const vendor = await catalog.createVendor({ vendorName: 'Audit Vendor', vendorCode: 'AUDIT',
      address: 'Original address', gstNumber: '27aapfu0939f1zv',
      contact: { contactName: 'Fixture contact', contactEmail: 'audit-vendor@example.invalid' } }, actor);
    assert.equal(vendor.gstNumber, '27AAPFU0939F1ZV');
    const vendorChoices = await catalog.vendorChoices({ choices: 'active', q: 'AUDIT' });
    assert.deepEqual(vendorChoices.items, [{ id: vendor.id, vendorName: 'Audit Vendor' }]);
    assert.deepEqual(vendorChoices.pagination, { page: 1, hasNext: false });
    assert.throws(() => catalog.vendorChoices({ choices: 'active', page: '10001' }), { code: 'INVALID_VENDOR' });
    await catalog.updateVendor(vendor.id, { status: 'active' }, actor);
    await assert.rejects(() => catalog.updateVendor(vendor.id, { vendorCode: 'DIFFERENT' }, actor),
      { code: 'VENDOR_CODE_IMMUTABLE' });
    await assert.rejects(() => catalog.updateVendor(vendor.id, { status: 'inactive' }, actor),
      { code: 'INVALID_VENDOR' });
    await catalog.updateVendor(vendor.id, { vendorCategory: 'Software', address: 'Updated address', gstNumber: null,
      contact: { id: vendor.contacts[0].id, contactName: 'Fixture contact', contactEmail: 'audit-vendor@example.invalid',
        contactPhone: '+91 555 0101' } }, actor);
    const savedVendor = await catalog.getVendor(vendor.id);
    assert.equal(savedVendor.address, 'Updated address');
    assert.equal(savedVendor.gstNumber, null);
    assert.equal(savedVendor.vendorCode, 'AUDIT');
    assert.equal(savedVendor.contacts.length, 1);
    assert.equal(savedVendor.contacts[0].id, vendor.contacts[0].id);
    assert.equal(savedVendor.contacts[0].contactPhone, '+91 555 0101');
    const [categoryId] = await db('product_categories').insert({ category_name: 'Audit Software', status: 'active' });
    const [typeId] = await db('license_types').insert({ code: 'AUDIT-SEAT', name: 'Audited Seat', is_exclusive: true });
    const product = await catalog.createProduct({ productName: 'Audit Product', vendorId: vendor.id,
      categoryId, defaultLicenseTypeId: typeId, defaultBillingType: 'monthly' }, actor);
    assert.equal(product.defaultLicenseTypeName, 'Audited Seat');
    assert.ok((await catalog.listProductLicenseTypes()).some(type => type.id === typeId));
    await catalog.updateProduct(product.id, { description: product.description }, actor);
    await catalog.updateProduct(product.id, { description: 'Audited description' }, actor);
    await db('license_types').where({ id: typeId }).update({ status: 'inactive' });
    await assert.rejects(() => catalog.createProduct({ productName: 'Inactive fixture default',
      vendorId: vendor.id, categoryId, defaultLicenseTypeId: typeId }, actor), { code: 'INACTIVE_PRODUCT_LICENSE_TYPE' });
    assert.ok(!(await catalog.listProductLicenseTypes()).some(type => type.id === typeId));
    assert.equal((await catalog.getProduct(product.id)).defaultLicenseTypeId, typeId);

    const subscriptions = createSubscriptionService(createSubscriptionRepository(() => db));
    const fields = { subscriptionName: 'Audited draft', vendorId: vendor.id, productId: product.id,
      billingCycle: 'monthly', scopeType: 'unassigned', scopeId: null, sourceCost: null };
    const draft = await subscriptions.createDraft(fields, { nonDomainOnly: true, userId, ipAddress: '127.0.0.1' });
    const unchanged = await subscriptions.updateDraft(draft.id, { ...fields, revision: draft.revision },
      { nonDomainOnly: true, userId, ipAddress: '127.0.0.1' });
    await subscriptions.updateDraft(draft.id, { ...fields, subscriptionName: 'Audited draft renamed', revision: unchanged.revision },
      { nonDomainOnly: true, userId, ipAddress: '127.0.0.1' });
    await catalog.updateProduct(product.id, { defaultLicenseTypeId: null, defaultBillingType: 'annual' }, actor);
    assert.equal((await catalog.getProduct(product.id)).defaultLicenseTypeId, null);
    assert.equal((await subscriptions.get(draft.id, { nonDomainOnly: true })).billingCycle, 'monthly');
    await catalog.updateVendorStatus(vendor.id, { status: 'inactive', reason: 'Agreement ended.' }, actor);
    await assert.rejects(() => catalog.createProduct({ productName: 'Inactive fixture vendor', vendorId: vendor.id,
      categoryId }, actor), { code: 'INACTIVE_PRODUCT_VENDOR' });
    const allocations = createCostAllocationRepository(() => db);
    await allocations.addRule(draft.id, { method: 'dedicated', effectiveFrom: '2026-11-01', effectiveTo: null,
      targets: [], supersedeCurrent: false }, userId);

    const mutationAudits = await db('audit_logs').whereIn('module', ['vendors', 'products', 'cost_allocation'])
      .orWhere(group => group.where({ module: 'subscriptions' }).whereIn('action', ['draft_created', 'draft_updated']))
      .orderBy('id');
    assert.deepEqual(mutationAudits.map(row => row.action), [
      'vendor_created', 'vendor_updated', 'product_created', 'product_updated',
      'draft_created', 'draft_updated', 'product_updated', 'vendor_status_changed', 'rule_created',
    ]);
    const catalogValues = (row, key) => typeof row[key] === 'string' ? JSON.parse(row[key]) : row[key];
    const vendorUpdate = mutationAudits.find(row => row.action === 'vendor_updated');
    assert.equal(catalogValues(vendorUpdate, 'previous_values').address, 'Original address');
    assert.equal(catalogValues(vendorUpdate, 'previous_values').gstNumber, '27AAPFU0939F1ZV');
    assert.equal(catalogValues(vendorUpdate, 'new_values').address, 'Updated address');
    assert.equal(catalogValues(vendorUpdate, 'new_values').gstNumber, null);
    const productUpdate = mutationAudits.filter(row => row.action === 'product_updated').at(-1);
    assert.equal(catalogValues(productUpdate, 'previous_values').defaultLicenseTypeId, typeId);
    assert.equal(catalogValues(productUpdate, 'new_values').defaultLicenseTypeId, null);
    assert.equal(mutationAudits.find(row => row.action === 'vendor_status_changed').remarks, 'Agreement ended.');
    const draftUpdate = mutationAudits.find(row => row.action === 'draft_updated');
    const draftBefore = typeof draftUpdate.previous_values === 'string'
      ? JSON.parse(draftUpdate.previous_values) : draftUpdate.previous_values;
    const draftAfter = typeof draftUpdate.new_values === 'string'
      ? JSON.parse(draftUpdate.new_values) : draftUpdate.new_values;
    assert.deepEqual(draftBefore, { subscriptionName: 'Audited draft' });
    assert.deepEqual(draftAfter, { subscriptionName: 'Audited draft renamed' });
    await assert.rejects(db('audit_logs').where({ id: userEvent }).update({ remarks: 'tamper' }), /immutable/i);
    await assert.rejects(db('audit_logs').where({ id: systemEvent }).del(), /immutable/i);
  } finally {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
