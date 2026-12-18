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
const { createLicenseSetupService } = require('../src/modules/licenses/license-setup.service.js');
const { createCatalogService } = require('../src/modules/vendors/catalog.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createCostAllocationRepository } = require('../src/modules/cost-allocation/cost-allocation.repository.js');
const { createOrganizationRepository } = require('../src/modules/organization/organization.repository.js');
const { createOrganizationService } = require('../src/modules/organization/organization.service.js');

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

async function verifyOrganizationAudit(db, auditService, userId, employeeId) {
  const service = createOrganizationService(createOrganizationRepository(() => db));
  const options = { hideEmployeeBuhCodes: true, hideEmployeeCode: true };
  const audit = { ipAddress: '127.0.0.1' };
  const buhData = { buhCode: 'AUDIT-ADMIN', headEmployeeId: null, status: 'Active' };
  const buh = await service.createBuh(buhData, options, userId, audit);
  const withHead = { ...buhData, headEmployeeId: employeeId };
  await service.updateBuh(buh.id, withHead, options, userId, audit);
  const deactivated = { ...withHead, buhCode: 'AUDIT-RENAMED', status: 'Inactive' };
  await service.updateBuh(buh.id, deactivated, options, userId, audit);
  await service.updateBuh(buh.id, deactivated, options, userId, audit);
  await service.updateBuh(buh.id, { ...deactivated, status: 'Active' }, options, userId, audit);

  const divisionName = 'Power Engineering (S)';
  const division = await service.createDivision({ divisionName, buhId: buh.id }, options, userId, audit);
  const legacyName = 'Legacy Division';
  const [legacyDivisionId] = await db('divisions').insert({ division_name: legacyName, buh_id: null });
  const impact = { departmentCount: 0, employeeCount: 0 };
  await service.updateDivision(legacyDivisionId, buh.id, impact, options, userId, audit);
  await service.updateDivision(legacyDivisionId, buh.id, impact, options, userId, audit);
  await assert.rejects(service.updateDivision(legacyDivisionId, null, undefined, options, userId, audit),
    { code: 'DIVISION_OWNERSHIP_REQUIRES_REVIEW' });

  const departmentData = { divisionId: division.id, departmentName: 'Operations' };
  const department = await service.createDepartment(departmentData, options, userId, audit);
  assert.equal(department.departmentName, 'Operations (S)');
  const modified = { ...departmentData, departmentName: 'Field Operations' };
  await service.updateDepartment(department.id, modified, options, userId, audit);
  await service.updateDepartment(department.id, modified, options, userId, audit);
  const [legacyDepartmentId] = await db('departments').insert({ department_name: 'Legacy Department', division_id: null });
  await service.updateDepartment(legacyDepartmentId, { divisionId: legacyDivisionId, departmentName: 'Legacy Department' },
    options, userId, audit);
  await assert.rejects(service.updateDepartment(department.id, { ...modified, departmentName: 'Must roll back' },
    options, userId + 1000, audit), { code: 'ORGANIZATION_REFERENCE_CONFLICT' });
  assert.equal((await service.getDepartment(department.id, options)).departmentName, 'Field Operations (S)');

  const { items, filterOptions, pagination } = await auditService.list({
    module: 'organization', userId: String(userId), sort: 'id', direction: 'asc',
  });
  assert.equal(pagination.total, 9);
  assert.ok(filterOptions.modules.includes('organization'));
  // The BUH code stays redacted; the public BUH Name is recorded (none was set in this flow).
  const buhValues = (headEmployeeId, status) => ({ buhCode: '[REDACTED]', buhName: null, headEmployeeId, status });
  const departmentValues = (departmentName, divisionId) => ({ departmentName, divisionId, status: 'active' });
  assert.deepEqual(items.map(({ action, recordId, previousValues, newValues }) => [action, recordId, previousValues, newValues]), [
    ['buh_created', String(buh.id), null, buhValues(null, 'Active')],
    ['buh_modified', String(buh.id), buhValues(null, 'Active'), buhValues(employeeId, 'Active')],
    ['buh_deactivated', String(buh.id), buhValues(employeeId, 'Active'), buhValues(employeeId, 'Inactive')],
    ['buh_activated', String(buh.id), buhValues(employeeId, 'Inactive'), buhValues(employeeId, 'Active')],
    ['division_created', String(division.id), null, { divisionName, buhId: buh.id }],
    ['division_buh_assigned', String(legacyDivisionId), { divisionName: legacyName, buhId: null }, { divisionName: legacyName, buhId: buh.id }],
    ['department_created', String(department.id), null, departmentValues('Operations (S)', division.id)],
    ['department_modified', String(department.id), departmentValues('Operations (S)', division.id),
      departmentValues('Field Operations (S)', division.id)],
    ['department_modified', String(legacyDepartmentId), departmentValues('Legacy Department', null),
      departmentValues('Legacy Department', legacyDivisionId)],
  ]);
  assert.ok(items.every(item => item.userId === String(userId) && item.userName === 'Audit Admin'
    && item.ipAddress === audit.ipAddress && Number.isFinite(Date.parse(item.occurredAt))));
  // Stored times are UTC even when the MySQL session uses a local time zone.
  assert.ok(items.every(item => Math.abs(Date.now() - Date.parse(item.occurredAt)) < 5 * 60 * 1000));
  assert.equal(items[2].remarks, 'BUH code changed.');
  assert.equal(items[5].remarks, 'Initial BUH assignment.');
  assert.equal(items[8].remarks, 'Initial division assignment.');
}

async function verifyLicenseSetupAudit(db, auditService, draft, userId) {
  const setup = createLicenseSetupService(() => db);
  const audit = { ipAddress: '127.0.0.1' };
  const typeFields = {
    code: 'AUDIT-STANDALONE', name: 'Audited standalone seat', description: 'Standalone seat type', isExclusive: true,
  };
  const type = await setup.createType(typeFields, userId, audit);
  await assert.rejects(setup.createType(typeFields, userId, audit), { code: 'LICENSE_SETUP_DUPLICATE' });
  const rejectedType = { ...typeFields, code: 'AUDIT-ROLLED-BACK', name: 'Rolled back seat type' };
  const missingUserId = userId + 1000;
  await assert.rejects(setup.createType(rejectedType, missingUserId, audit), { code: 'ER_NO_REFERENCED_ROW_2' });
  assert.equal(await db('license_types').where({ code: rejectedType.code }).first('id'), undefined);

  const poolFields = {
    subscriptionId: draft.id, subscriptionRevision: draft.revision, licenseTypeId: type.id,
    purchasedQuantity: 3, verified: true, contractBoundaryVerified: true,
  };
  const pool = await setup.createPool(poolFields, userId, audit);
  await assert.rejects(setup.createPool(poolFields, userId, audit), { code: 'LICENSE_SETUP_DUPLICATE' });
  const [otherTypeId] = await db('license_types').insert({
    code: 'AUDIT-OTHER', name: 'Alternate seat type', is_exclusive: false,
  });
  await assert.rejects(setup.createPool({ ...poolFields, licenseTypeId: otherTypeId }, missingUserId, audit),
    { code: 'ER_NO_REFERENCED_ROW_2' });
  assert.deepEqual(await db('subscription_license_pools').where({ subscription_id: draft.id }).pluck('id'), [pool.id]);

  const { items, filterOptions, pagination } = await auditService.list({
    module: 'licenses', userId: String(userId), sort: 'id', direction: 'asc',
  });
  assert.equal(pagination.total, 2);
  assert.deepEqual(filterOptions.actions.filter(action => /^license_(?:pool|type)_created$/u.test(action)),
    ['license_pool_created', 'license_type_created']);
  assert.deepEqual(items.map(({ action, recordId, previousValues, newValues }) => [action, recordId, previousValues, newValues]), [
    ['license_type_created', String(type.id), null, { ...typeFields, status: 'active' }],
    ['license_pool_created', String(pool.id), null, {
      subscriptionId: draft.id, licensePoolId: pool.id, licenseTypeId: type.id, licenseTypeName: type.name,
      purchasedQuantity: 3, status: 'active',
    }],
  ]);
  assert.ok(items.every(item => item.userId === String(userId) && item.userName === 'Audit Admin'
    && item.ipAddress === audit.ipAddress && Number.isFinite(Date.parse(item.occurredAt))));
  await verifyLicenseTypeMaintenance(db, auditService, type, otherTypeId, userId, audit);
}

async function verifyLicenseTypeMaintenance(db, auditService, usedType, unusedTypeId, userId, audit) {
  const setup = createLicenseSetupService(() => db);
  const canEdit = (await setup.list({ canCreate: true })).types;
  const existing = canEdit.find(row => row.id === usedType.id);
  const available = canEdit.find(row => row.id === unusedTypeId);
  assert.deepEqual([existing.editable, existing.canRename, existing.canDeactivate], [true, false, false]);
  assert.deepEqual([available.editable, available.canRename, available.canDeactivate], [true, true, true]);
  const viewer = await setup.list({ canCreate: false });
  assert.equal(viewer.actions.editType, false);
  assert.equal(viewer.types.some(row => Object.hasOwn(row, 'editable')), false);

  await assert.rejects(setup.updateType(usedType.id, { name: 'Changed historical label' }, userId, audit),
    { code: 'LICENSE_TYPE_NAME_IN_USE' });
  await assert.rejects(setup.updateType(usedType.id, { status: 'inactive' }, userId, audit),
    { code: 'LICENSE_TYPE_ACTIVE_POOLS' });
  assert.throws(() => setup.updateType(usedType.id, { code: 'CHANGE', isExclusive: false }, userId, audit),
    { code: 'INVALID_LICENSE_SETUP' });
  assert.throws(() => setup.updateType(usedType.id, { status: 'deleted' }, userId, audit),
    { code: 'INVALID_LICENSE_SETUP' });

  const [demoType] = await db('license_types').insert({
    code: 'DEMO-AUDIT', name: 'Reserved fixture type', is_exclusive: false,
  });
  await assert.rejects(setup.updateType(demoType, { status: 'inactive' }, userId, audit), { code: 'LICENSE_TYPE_PROTECTED' });
  await assert.rejects(setup.updateType(unusedTypeId, { name: usedType.name }, userId, audit), { code: 'LICENSE_SETUP_DUPLICATE' });
  await assert.rejects(setup.updateType(unusedTypeId, { status: 'inactive' }, userId + 1000, audit),
    { code: 'ER_NO_REFERENCED_ROW_2' });
  assert.equal((await db('license_types').where({ id: unusedTypeId }).first('status')).status, 'active');

  const updated = await setup.updateType(usedType.id, { description: 'Updated operational instructions' }, userId, audit);
  assert.equal(updated.name, usedType.name);
  assert.equal(updated.isExclusive, usedType.isExclusive);
  assert.equal(updated.description, 'Updated operational instructions');

  const patch = { name: 'Unused revised type', status: 'inactive' };
  const inactive = await setup.updateType(unusedTypeId, patch, userId, audit);
  await setup.updateType(unusedTypeId, patch, userId, audit);
  const reactivated = await setup.updateType(unusedTypeId, { status: 'active' }, userId, audit);
  assert.deepEqual([inactive.status, reactivated.status], ['inactive', 'active']);

  const { items } = await auditService.list({
    module: 'licenses', action: 'license_type_modified', userId: String(userId), sort: 'id', direction: 'asc',
  });
  assert.deepEqual(items.map(row => [row.recordId, row.previousValues, row.newValues]), [
    [String(usedType.id), { description: usedType.description }, { description: updated.description }],
    [String(unusedTypeId), { name: available.name, status: 'active' }, patch],
    [String(unusedTypeId), { status: 'inactive' }, { status: 'active' }],
  ]);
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
    await verifyOrganizationAudit(db, service, userId, employeeId);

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
    await verifyLicenseSetupAudit(db, service, draft, userId);
    const unchanged = await subscriptions.updateDraft(draft.id, { ...fields, revision: draft.revision },
      { nonDomainOnly: true, userId, ipAddress: '127.0.0.1' });
    await subscriptions.updateDraft(draft.id, { ...fields, subscriptionName: 'Audited draft renamed', revision: unchanged.revision },
      { nonDomainOnly: true, userId, ipAddress: '127.0.0.1' });
    // A draft's currency and monthly amount are saved as unverified source cost, never as a financial period.
    const costOptions = { nonDomainOnly: true, userId, ipAddress: '127.0.0.1' };
    const costed = await subscriptions.createDraft({ ...fields, subscriptionName: 'Source cost draft',
      sourceCost: { currency: 'USD', monthlyAmount: '12.00' } }, costOptions);
    const sourceCost = { currency: 'INR', monthlyAmount: '849.50', equivalentCurrency: 'USD', equivalentAmount: '10.50' };
    await subscriptions.updateDraft(costed.id, { ...fields, subscriptionName: 'Source cost draft', sourceCost,
      revision: costed.revision }, costOptions);
    assert.deepEqual((await subscriptions.get(costed.id, { nonDomainOnly: true })).sourceCost, sourceCost);
    const storedNotes = (await db('subscriptions').where({ id: costed.id }).first('internal_notes')).internal_notes;
    assert.match(storedNotes, /"currency":"INR".*"monthlyAmount":"849.50"/su);
    assert.equal(Number((await db('subscription_financial_history as f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
      .where('t.subscription_id', costed.id).count({ n: '*' }))[0].n), 0);
    await catalog.updateProduct(product.id, { defaultLicenseTypeId: null, defaultBillingType: 'annual' }, actor);
    assert.equal((await catalog.getProduct(product.id)).defaultLicenseTypeId, null);
    assert.equal((await subscriptions.get(draft.id, { nonDomainOnly: true })).billingCycle, 'monthly');
    const existingDomainCategory = await db('product_categories').where({ category_name: 'Domain Registration' }).first('id');
    const [domainCategoryId] = existingDomainCategory ? [existingDomainCategory.id]
      : await db('product_categories').insert({ category_name: 'Domain Registration', status: 'active' });
    const [domainProductId] = await db('products').insert({
      product_name: 'Fixture Domain', vendor_id: vendor.id, category_id: domainCategoryId, status: 'active',
    });
    const protectedTables = ['products', 'subscriptions', 'subscription_terms', 'subscription_invoices',
      'subscription_renewals', 'subscription_financial_history'];
    const snapshot = () => Promise.all(protectedTables.map(table => db(table).select('*').orderBy('id')));
    const linkedRows = await snapshot();

    const catalogChoices = domainOnly => subscriptions.catalogChoices({ kind: 'vendors', q: 'Audit Vendor' },
      { domainOnly, nonDomainOnly: !domainOnly });
    assert.ok((await catalogChoices(false)).items.some(item => item.id === vendor.id));
    assert.ok((await catalogChoices(true)).items.some(item => item.id === vendor.id));
    assert.equal((await catalog.updateVendorStatus(vendor.id, { status: 'inactive', reason: ' Agreement ended. ' }, actor)).status, 'inactive');
    assert.equal((await catalog.listVendors({})).find(item => item.id === vendor.id).status, 'inactive');
    for (const domainOnly of [false, true]) {
      assert.ok(!(await catalogChoices(domainOnly)).items.some(item => item.id === vendor.id));
      await assert.rejects(subscriptions.createDraft({
        ...fields, subscriptionName: 'Blocked new vendor draft', productId: domainOnly ? domainProductId : product.id,
      }, { userId, domainOnly, nonDomainOnly: !domainOnly }), { code: 'INVALID_SUBSCRIPTION_VENDOR' });
    }
    await assert.rejects(() => catalog.createProduct({ productName: 'Inactive fixture vendor', vendorId: vendor.id,
      categoryId }, actor), { code: 'INACTIVE_PRODUCT_VENDOR' });
    await assert.rejects(() => catalog.updateVendorStatus(vendor.id, { status: 'active', reason: '   ' }, actor),
      { code: 'INVALID_VENDOR' });
    assert.equal((await catalog.getVendor(vendor.id)).status, 'inactive');
    assert.deepEqual(await snapshot(), linkedRows);
    assert.equal((await catalog.updateVendorStatus(vendor.id, { status: 'active', reason: 'Agreement renewed.' }, actor)).status, 'active');
    assert.equal((await catalog.listVendors({})).find(item => item.id === vendor.id).status, 'active');
    assert.ok((await catalogChoices(false)).items.some(item => item.id === vendor.id));
    assert.ok((await catalogChoices(true)).items.some(item => item.id === vendor.id));
    assert.deepEqual(await snapshot(), linkedRows);
    const allocations = createCostAllocationRepository(() => db);
    await allocations.addRule(draft.id, { method: 'dedicated', effectiveFrom: '2026-11-01', effectiveTo: null,
      targets: [], supersedeCurrent: false }, userId);

    const mutationAudits = await db('audit_logs').whereIn('module', ['vendors', 'products', 'cost_allocation'])
      .orWhere(group => group.where({ module: 'subscriptions' }).whereIn('action', ['draft_created', 'draft_updated']))
      .orderBy('id');
    assert.deepEqual(mutationAudits.map(row => row.action), [
      'vendor_created', 'vendor_updated', 'product_created', 'product_updated',
      'draft_created', 'draft_updated', 'draft_created', 'draft_updated', 'product_updated', 'vendor_status_changed',
      'vendor_status_changed', 'rule_created',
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
    const transitions = mutationAudits.filter(row => row.action === 'vendor_status_changed');
    assert.deepEqual(transitions.map(row => [
      String(row.record_id), Number(row.actor_user_id), catalogValues(row, 'previous_values'),
      catalogValues(row, 'new_values'), row.remarks,
    ]), [
      [String(vendor.id), userId, { status: 'active' }, { status: 'inactive' }, 'Agreement ended.'],
      [String(vendor.id), userId, { status: 'inactive' }, { status: 'active' }, 'Agreement renewed.'],
    ]);
    assert.ok(transitions.every(row => Number.isFinite(Date.parse(row.occurred_at))));
    const draftUpdate = mutationAudits.find(row => row.action === 'draft_updated');
    const draftBefore = typeof draftUpdate.previous_values === 'string'
      ? JSON.parse(draftUpdate.previous_values) : draftUpdate.previous_values;
    const draftAfter = typeof draftUpdate.new_values === 'string'
      ? JSON.parse(draftUpdate.new_values) : draftUpdate.new_values;
    assert.deepEqual(draftBefore, { subscriptionName: 'Audited draft' });
    assert.deepEqual(draftAfter, { subscriptionName: 'Audited draft renamed' });
    await assert.rejects(db('audit_logs').where({ id: userEvent }).update({ remarks: 'tamper' }), /immutable/i);
    await assert.rejects(db('audit_logs').where({ id: systemEvent }).del(), /immutable/i);

    assert.equal((await catalog.getVendor(vendor.id)).billingDetails, null);
    const direct = await catalog.createVendor({ vendorName: 'Vendor with direct billing',
      billingDetails: { billingCycle: 'monthly', currency: 'INR', amount: '101.01' } }, actor);
    assert.deepEqual(direct.billingDetails, { billingCycle: 'monthly', currency: 'INR', amount: '101.01',
      monthlyEquivalentCost: '101.01', annualizedRecurringCost: '1212.12' });
    assert.deepEqual((await catalog.listVendors({})).find(item => item.id === direct.id).directMonthlyCost,
      { currency: 'INR', amount: '101.01' });
    for (const [billingCycle, currency, monthlyEquivalentCost, annualizedRecurringCost] of [
      ['every_two_months', 'USD', '50.51', '606.12'], ['quarterly', 'GBP', '33.67', '404.04'],
      ['half_yearly', 'EUR', '16.84', '202.08'], ['yearly', 'JPY', '8.42', '101.04'],
    ]) {
      const billingDetails = { billingCycle, currency, amount: '101.01' };
      const updated = await catalog.updateVendor(direct.id, { billingDetails }, actor);
      assert.deepEqual(updated.billingDetails, { ...billingDetails, monthlyEquivalentCost, annualizedRecurringCost });
      await catalog.updateVendor(direct.id, { billingDetails }, actor);
    }
    await catalog.updateVendor(direct.id, { billingDetails: null }, actor);
    assert.equal((await catalog.getVendor(direct.id)).billingDetails, null);
    const periods = await db('vendor_billing_periods').where('vendor_id', direct.id).orderBy('effective_from')
      .select('id', 'currency', 'amount', 'changed_by', db.raw("DATE_FORMAT(effective_from, '%Y-%m-%d %H:%i:%s.%f') AS starts"),
        db.raw("DATE_FORMAT(effective_to, '%Y-%m-%d %H:%i:%s.%f') AS ends"));
    assert.deepEqual(periods.map(row => row.currency), ['INR', 'USD', 'GBP', 'EUR', 'JPY']);
    assert.ok(periods.every((row, index) => row.amount === '101.01' && Number(row.changed_by) === Number(userId)
      && row.starts < row.ends && (index === 0 || row.starts === periods[index - 1].ends)));
    await assert.rejects(db('vendor_billing_periods').where('id', periods[0].id).update({ amount: '1.00' }), /immutable/i);
    await assert.rejects(db('vendor_billing_periods').where('id', periods[0].id).del(), /cannot be deleted/i);
    const billingAudits = await db('audit_logs').where({ module: 'vendors', record_id: direct.id }).orderBy('id');
    assert.deepEqual(billingAudits.map(row => catalogValues(row, 'new_values').billingDetails?.currency ?? null),
      ['INR', 'USD', 'GBP', 'EUR', 'JPY', null]);
    assert.deepEqual(await snapshot(), linkedRows);
  } finally {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
