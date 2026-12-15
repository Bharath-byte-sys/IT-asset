'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
const { createAuditService } = require('../src/modules/audit/audit.service.js');
const { createAuthRepository } = require('../src/modules/auth/auth.repository.js');
const { createAuthService, hashPassword } = require('../src/modules/auth/auth.service.js');
const { createCostAllocationService } = require('../src/modules/cost-allocation/cost-allocation.service.js');
const { createBusinessDashboardService } = require('../src/modules/dashboard/business-dashboard.service.js');
const { createItDashboardService } = require('../src/modules/dashboard/it-dashboard.service.js');
const { createLicenseAllocationRepository } = require('../src/modules/licenses/license-allocation.repository.js');
const { createLicenseAllocationRoutes } = require('../src/modules/licenses/license-allocation.routes.js');
const { createLicenseAllocationService } = require('../src/modules/licenses/license-allocation.service.js');
const { createLicenseExitService } = require('../src/modules/licenses/license-exit.service.js');
const { createLicenseSetupService } = require('../src/modules/licenses/license-setup.service.js');
const { jobKeys, runNotificationJobs } = require('../src/modules/notifications/notification-jobs.js');
const { createOrganizationAccessPolicy } = require('../src/modules/organization-access/organization-access.policy.js');
const { createOrganizationAccessRepository } = require('../src/modules/organization-access/organization-access.repository.js');
const { createOrganizationRepository } = require('../src/modules/organization/organization.repository.js');
const { createOrganizationService } = require('../src/modules/organization/organization.service.js');
const { createRenewalService } = require('../src/modules/renewals/renewal.service.js');
const { getReportDefinition, reports: reportDefinitions } = require('../src/modules/reports/reports.definition.js');
const { exportReport } = require('../src/modules/reports/reports.export.js');
const { readLicenseReport } = require('../src/modules/reports/license-reports.repository.js');
const { sortReportRows } = require('../src/modules/reports/report-sort.js');
const { createReportsService } = require('../src/modules/reports/reports.service.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { createCatalogService } = require('../src/modules/vendors/catalog.service.js');

const fixturePassword = 'Phase one fixture use only!';
const origin = 'http://localhost:5173';
const roles = {
  admin: ['settings.manage', 'requests.monitor', 'dashboard.admin.view', 'licenses.view', 'licenses.allocate', 'licenses.revoke'],
  it_manager: ['requests.submit', 'subscriptions.view', 'subscriptions.update', 'licenses.view',
    'dashboard.it_manager.view', 'reports.view'],
  business_user: ['organization.finance.view'],
};

async function migrateFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({ migrationSource: {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    // Staging retirement is expressly restricted to the configured main schema.
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  } });
}

async function seedIdentities(db) {
  const units = {};
  for (const name of ['North', 'South']) {
    const [buhId] = await db('buh_master').insert({ buh_code: 'PHASE1-' + name });
    const [divisionId] = await db('divisions').insert({ division_name: name + ' Division', buh_id: buhId });
    const [departmentId] = await db('departments').insert({ department_name: name + ' Department', division_id: divisionId });
    units[name] = { buhId, divisionId, departmentId };
  }
  const employees = await db('employees').insert({ employee_code: 'PHASE1-ADMIN', full_name: 'Fixture Admin',
    work_email: 'phase1-admin@example.invalid' });
  const principal = {};
  const permissions = new Map();
  const passwordHash = await hashPassword(fixturePassword);
  for (const [code, grants] of Object.entries(roles)) {
    const [roleId] = await db('roles').insert({ code, name: code });
    for (const grant of grants) {
      if (!permissions.has(grant)) {
        const [permissionId] = await db('permissions').insert({ code: grant });
        permissions.set(grant, permissionId);
      }
      await db('role_permissions').insert({ role_id: roleId, permission_id: permissions.get(grant) });
    }
    const [employeeId] = code === 'admin' ? employees : await db('employees').insert({
      employee_code: 'PHASE1-' + code, full_name: 'Fixture ' + code, work_email: 'phase1-' + code + '@example.invalid',
    });
    const [id] = await db('users').insert({ employee_id: employeeId, role_id: roleId, password_hash: passwordHash,
      status: 'active', password_change_required: false });
    principal[code] = { id, employeeId, role: code };
  }
  const buh = principal.business_user;
  await db('user_organization_scopes').insert({ user_id: buh.id, buh_id: units.North.buhId });
  const [departmentEmployee] = await db('employees').insert({ employee_code: 'PHASE1-DEPT-HEAD',
    full_name: 'Fixture Department Head', work_email: 'phase1-dept-head@example.invalid' });
  const [departmentHeadId] = await db('users').insert({ employee_id: departmentEmployee,
    role_id: db('roles').where('code', 'business_user').select('id').limit(1), password_hash: passwordHash,
    status: 'active', password_change_required: false });
  await db('user_organization_scopes').insert({ user_id: departmentHeadId, department_id: units.North.departmentId });
  return { admin: principal.admin, manager: principal.it_manager, buh,
    departmentHead: { id: departmentHeadId, role: 'business_user' }, ...units };
}

async function newEmployees(db, names, departmentId) {
  const ids = {};
  for (const name of names) {
    [ids[name]] = await db('employees').insert({ employee_code: 'PHASE1-' + name, full_name: 'Fixture ' + name,
      work_email: 'phase1-' + name.toLowerCase() + '@example.invalid', department_id: departmentId });
  }
  return ids;
}

async function setClock(db, date) {
  await db.raw('SET timestamp = ?', [Date.parse(date + 'T13:00:00Z') / 1000]);
  const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
  assert.equal(today, date);
}

async function verifyOptionalProductCategory(db, admin) {
  const catalog = createCatalogService(createCatalogRepository(() => db));
  const audit = { actorUserId: admin.id };
  const vendorName = 'Fixture Optional Category Vendor';
  const categories = await catalog.listProductCategories({});
  const vendor = await catalog.createVendor({ vendorName }, audit);
  assert.deepEqual(vendor.products, []);
  assert.deepEqual(await catalog.listProducts(vendor.id), []);
  assert.deepEqual(await catalog.listProductCategories({}), categories);
  assert.deepEqual((await catalog.vendorChoices({ choices: 'active', q: vendorName })).items, [{ id: vendor.id, vendorName }]);

  const product = await catalog.createProduct({ productName: 'Fixture Optional Category Product', vendorId: vendor.id }, audit);
  assert.equal(product.categoryId, null);
  assert.equal(product.categoryName, null);
  assert.equal((await catalog.getProduct(product.id)).id, product.id);
  assert.deepEqual((await catalog.listProducts(vendor.id)).map(item => item.id), [product.id]);

  const renamed = await catalog.updateVendor(vendor.id, { vendorName: vendorName + ' Renamed' }, audit);
  assert.deepEqual(renamed.products.map(item => item.id), [product.id]);
  const category = await catalog.createProductCategory({ categoryName: 'Fixture Assigned Later' }, audit);
  assert.equal((await catalog.updateProduct(product.id, { categoryId: category.id }, audit)).categoryId, category.id);
  assert.equal((await catalog.updateProduct(product.id, { productName: 'Fixture Product Renamed' }, audit)).categoryId, category.id);
  assert.equal((await catalog.getProductCategory(category.id)).productCount, 1);
  assert.equal((await catalog.updateProduct(product.id, { categoryId: null }, audit)).categoryId, null);
  assert.equal((await catalog.getProductCategory(category.id)).productCount, 0);
  await assert.rejects(db('products').where({ id: product.id }).update({ category_id: category.id + 1000 }),
    { code: 'ER_NO_REFERENCED_ROW_2' });
}

async function verifyCategoryAudit(db, admin) {
  const database = () => db;
  const catalog = createCatalogService(createCatalogRepository(database));
  const auditLog = createAuditService({ database });
  const audit = { actorUserId: admin.id, ipAddress: '127.0.0.1' };

  const category = await catalog.createProductCategory({
    categoryName: '  Fixture   Audit Category  ', description: '  Initial notes  ',
  }, audit);
  const edited = await catalog.updateProductCategory(category.id, {
    categoryName: '  Edited   Audit Category  ', description: ' ',
  }, audit);
  assert.equal(category.categoryName, 'Fixture Audit Category');
  assert.equal(edited.categoryName, 'Edited Audit Category');
  assert.equal(edited.description, null);
  assert.deepEqual(await catalog.updateProductCategory(category.id, { categoryName: ' Edited   Audit Category ' }, audit), edited);

  const [inactive, replay] = await Promise.all([
    catalog.updateProductCategoryStatus(category.id, { status: 'inactive' }, audit),
    catalog.updateProductCategoryStatus(category.id, { status: 'inactive' }, audit),
  ]);
  assert.deepEqual(inactive, { ...edited, status: 'inactive' });
  assert.deepEqual(replay, inactive);
  assert.deepEqual(await catalog.updateProductCategoryStatus(category.id, { status: 'active' }, audit), edited);

  const [domainId] = await db('product_categories').insert({ category_name: 'Domain Registration' });
  const domain = await catalog.getProductCategory(domainId);
  assert.ok(domain.isProtected);
  await assert.rejects(catalog.updateProductCategory(domainId, { categoryName: 'Fixture domain rename' }, audit),
    { code: 'DOMAIN_CATEGORY_PROTECTED' });
  await assert.rejects(catalog.updateProductCategoryStatus(domainId, { status: 'inactive' }, audit),
    { code: 'DOMAIN_CATEGORY_PROTECTED' });
  assert.deepEqual(await catalog.getProductCategory(domainId), domain);

  const invalidAudit = { ...audit, actorUserId: admin.id + 1000 };
  const rollback = { code: 'ER_NO_REFERENCED_ROW_2' };
  await assert.rejects(catalog.createProductCategory({ categoryName: 'Fixture rolled-back category' }, invalidAudit), rollback);
  await assert.rejects(catalog.updateProductCategory(category.id, { description: 'Should roll back' }, invalidAudit), rollback);
  await assert.rejects(catalog.updateProductCategoryStatus(category.id, { status: 'inactive' }, invalidAudit), rollback);
  assert.equal(await db('product_categories').where('category_name', 'Fixture rolled-back category').first('id'), undefined);
  assert.deepEqual(await catalog.getProductCategory(category.id), { ...edited, products: [] });

  const module = 'product_categories';
  const log = await auditLog.list({ module, sort: 'id', direction: 'asc' });
  assert.equal(log.pagination.total, 4);
  assert.ok(log.filterOptions.modules.includes(module));
  for (const item of log.items) {
    assert.equal(item.userId, String(admin.id));
    assert.equal(item.userName, 'Fixture Admin');
    assert.equal(item.module, module);
    assert.equal(item.recordId, String(category.id));
    assert.equal(item.ipAddress, audit.ipAddress);
    assert.ok(Number.isFinite(Date.parse(item.occurredAt)));
  }
  assert.deepEqual(log.items.map(({ action, previousValues, newValues, remarks }) =>
    ({ action, previousValues, newValues, remarks })), [
    { action: 'product_category_created', previousValues: null, remarks: 'Product category created.',
      newValues: { categoryName: 'Fixture Audit Category', description: 'Initial notes', status: 'active' } },
    { action: 'product_category_updated', previousValues: { categoryName: 'Fixture Audit Category', description: 'Initial notes' },
      newValues: { categoryName: 'Edited Audit Category', description: null }, remarks: 'Product category updated.' },
    { action: 'product_category_deactivated', previousValues: { status: 'active' }, newValues: { status: 'inactive' },
      remarks: 'Product category deactivated.' },
    { action: 'product_category_activated', previousValues: { status: 'inactive' }, newValues: { status: 'active' },
      remarks: 'Product category activated.' },
  ]);
}

const officialExpenditureReports = [
  ['monthly', 'monthly-cost-trends', 'month'],
  ['buhs', 'buh-expenditure', 'buhId'],
  ['divisions', 'division-expenditure', 'divisionId'],
  ['departments', 'department-expenditure', 'departmentId'],
  ['vendors', 'vendor-expenditure', 'vendorId'],
  ['categories', 'category-expenditure', 'categoryId'],
];

function fixtureDashboardReader(db, admin, manager) {
  const loadPermissions = (id, role, codes) => db('users as u').join('roles as r', 'r.id', 'u.role_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id').join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'u.id': id, 'u.status': 'active', 'r.code': role }).whereIn('p.code', codes).pluck('p.code');
  const service = createItDashboardService({ database: () => db, loadPermissions });
  return async query => ({
    admin: await service.getOverview({ user: admin }, 'admin', query),
    manager: await service.getOverview({ user: manager }, 'it_manager', query),
  });
}

function expenditureValues(rows, group) {
  return rows.map(row => [row[group], row.currency, row.amount]).sort();
}

async function verifyOfficialReportExport(reports, definition, filters, rows) {
  const amountColumn = definition.columns.findIndex(column => column.key === 'amount') + 1;
  const expectedAmounts = rows.map(row => row.currency + ' ' + row.amount);
  const excel = await reports.exportData(definition, { ...filters, format: 'xlsx' });
  assert.deepEqual(excel.rows, rows);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await exportReport(excel)).buffer);
  const sheet = workbook.getWorksheet('Report');
  assert.equal(sheet.actualRowCount, rows.length + 1);
  assert.deepEqual(expectedAmounts, expectedAmounts.map((_amount, index) => sheet.getRow(index + 2).getCell(amountColumn).value));
  const pdf = await reports.exportData(definition, { ...filters, format: 'pdf' });
  assert.deepEqual(pdf.rows, rows);
  const drawText = test.mock.method(PDFDocument.prototype, 'text');
  try {
    const { buffer } = await exportReport(pdf);
    assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
    const tableCells = drawText.mock.calls.filter(call => call.arguments[3]?.paragraphGap === 0)
      .map(call => call.arguments[0]).slice(definition.columns.length);
    assert.deepEqual(expectedAmounts, expectedAmounts.map((_amount, index) =>
      tableCells[index * definition.columns.length + amountColumn - 1]));
  } finally {
    drawText.mock.restore();
  }
}

async function verifyOfficialDashboard({ readDashboards, reports, query, reportFilters, northDepartmentId, empty, unpriced }) {
  const filteredQuery = { ...query, departmentId: String(northDepartmentId) };
  const populated = await readDashboards(query);
  const filtered = await readDashboards(filteredQuery);
  assert.deepEqual(populated.admin.charts.expenditure, populated.manager.charts.expenditure);
  assert.deepEqual(filtered.admin.charts.expenditure, filtered.manager.charts.expenditure);
  for (const role of ['admin', 'manager']) {
    assert.equal(empty[role].charts.expenditure.emptyReason, 'no_approved_postings');
    assert.equal(unpriced[role].charts.expenditure.emptyReason, 'no_financial_history');
    assert.equal(populated[role].charts.expenditure.status, 'ready');
    assert.equal(populated[role].charts.expenditure.emptyReason, undefined);
  }

  const selectedReports = {};
  const scopedReports = {};
  const breakdown = populated.admin.charts.expenditure;
  const scopedBreakdown = filtered.admin.charts.expenditure;
  for (const [chart, type, group] of officialExpenditureReports) {
    const definition = getReportDefinition(type);
    const response = await reports.report(definition, reportFilters);
    const scoped = await reports.report(definition, { ...reportFilters, departmentId: filteredQuery.departmentId });
    assert.deepEqual(expenditureValues(response.rows, group), expenditureValues(breakdown[chart], chart === 'monthly' ? 'month' : 'id'), type);
    assert.deepEqual(expenditureValues(scoped.rows, group),
      expenditureValues(scopedBreakdown[chart], chart === 'monthly' ? 'month' : 'id'), type + ' scoped');
    await verifyOfficialReportExport(reports, definition, reportFilters, response.rows);
    selectedReports[type] = response;
    scopedReports[type] = scoped;
  }
  assert.deepEqual(selectedReports['monthly-cost-trends'].summary.byCurrency, [
    { currency: 'INR', amount: '10.00', allocatedAmount: '10.00', pendingAmount: '0.00', unusedAmount: '0.00', unattributedAmount: '0.00' },
    { currency: 'USD', amount: '10000.00', allocatedAmount: '1000.00', pendingAmount: '0.00', unusedAmount: '9000.00', unattributedAmount: '0.00' },
  ]);
  assert.deepEqual(scopedBreakdown.monthly, [{ month: '2026-12', currency: 'USD', amount: '500.00' }]);

  if (process.env.PHASE1_WORKFLOW_CAPTURE_DASHBOARD === '1') {
    const directory = path.resolve(__dirname, '../../artifacts.local');
    await mkdir(directory, { recursive: true });
    const catalog = await reports.catalog(officialExpenditureReports.map(([, type]) => getReportDefinition(type)));
    const snapshot = { query, filteredQuery, unpricedQuery: { ...query, month: '11' },
      reportCatalog: catalog, reports: selectedReports, filteredReports: scopedReports };
    for (const role of ['admin', 'manager']) {
      snapshot[role] = { populated: populated[role], empty: empty[role], filtered: filtered[role], unpriced: unpriced[role] };
    }
    await writeFile(path.join(directory, 'expenditure-workflow-dashboard.json'), JSON.stringify(snapshot, null, 2) + '\n');
  }
}

async function verifyWorkflow(db, fixture) {
  const { admin, manager, buh, departmentHead, North, South } = fixture;
  const database = () => db;
  const catalog = createCatalogService(createCatalogRepository(database));
  const subscriptions = createSubscriptionService(createSubscriptionRepository(database));
  const approvals = createApprovalsService({ database });
  const setup = createLicenseSetupService(database);
  const allocations = createLicenseAllocationService(createLicenseAllocationRepository(database));
  const organization = createOrganizationService(createOrganizationRepository(database));
  const reports = createReportsService({ database });
  const report = (name, filters) => reports.report(getReportDefinition(name), filters);
  const unapprovedCosts = createCostAllocationService({ database });
  const business = createBusinessDashboardService(createOrganizationAccessPolicy(createOrganizationAccessRepository(database)));
  const start = '2026-12-01';
  const revisionDay = '2027-01-05';
  const renewalDay = '2027-01-27';
  const december = { month: '2026-12' };
  const audit = { actorUserId: admin.id };

  await setClock(db, start);
  const workers = await newEmployees(db, ['Source', 'Replacement'], null);
  for (const employeeId of [workers.Source, workers.Replacement]) {
    await organization.updateEmployee(employeeId, North.departmentId, {}, admin.id);
  }
  const vendor = await catalog.createVendor({ vendorName: 'Fixture Supplier', vendorCode: 'PHASE1-SUP' }, audit);
  assert.ok(await db('audit_logs').where({ action: 'vendor_created', record_id: vendor.id }).first('id'));
  const category = await catalog.createProductCategory({ categoryName: 'Fixture Software' });
  const product = await catalog.createProduct({ productName: 'Fixture Software A', vendorId: vendor.id, categoryId: category.id }, audit);
  const otherProduct = await catalog.createProduct({ productName: 'Fixture Software B', vendorId: vendor.id, categoryId: category.id }, audit);
  assert.notEqual(product.id, otherProduct.id);
  assert.deepEqual(await db('products').where('vendor_id', vendor.id).orderBy('id').pluck('id'), [product.id, otherProduct.id]);
  await assert.rejects(db('products').insert({ vendor_id: vendor.id + 1000, category_id: category.id,
    product_name: 'Fixture missing vendor' }), { code: 'ER_NO_REFERENCED_ROW_2' });
  const secondVendor = await catalog.createVendor({ vendorName: 'Fixture Second Supplier' }, audit);
  await assert.rejects(db('subscriptions').insert({ vendor_id: secondVendor.id, product_id: product.id,
    subscription_name: 'Fixture mismatched product' }), { code: 'ER_NO_REFERENCED_ROW_2' });
  const type = await setup.createType({ code: 'PHASE1-SEAT', name: 'Fixture Named Seat', isExclusive: false });
  const extraType = await setup.createType({ code: 'PHASE1-EXTRA', name: 'Fixture Additional Seat', isExclusive: false });
  await approvals.saveSettings(admin, { mode: 'always_required', approverUserIds: [admin.id], expectedRevision: null });

  async function approvePurchase(name, purchasedQuantity, unitPrice, departmentId = null, currency = 'USD', ownerId = manager.employeeId) {
    const options = { userId: manager.id, nonDomainOnly: true };
    const draft = await subscriptions.createDraft({ subscriptionName: name, vendorId: vendor.id, productId: product.id,
      billingCycle: 'monthly', scopeType: departmentId ? 'department' : 'organization', scopeId: departmentId,
      ownerEmployeeId: ownerId, responsibleManagerUserId: manager.id, startDate: start, billingStartDate: start }, options);
    const saved = await subscriptions.get(draft.id, options);
    const planName = `${name} plan`;
    const pending = await approvals.submitSubscription(manager, draft.id, { revision: saved.revision, planName,
      licenseTypeId: type.id, purchasedQuantity, currency, billingCycle: 'monthly', effectiveFrom: start,
      renewalDate: renewalDay, unitPrice, verified: true, reason: 'Fixture only' });
    assert.equal(pending.subscriptionStatus, 'pending_approval');
    assert.equal(await db('subscription_license_pools').where('subscription_id', draft.id).first('id'), undefined);
    assert.throws(() => approvals.decide(manager, pending.item.id, 'approve', { remarks: null }), { status: 403 });
    const result = await approvals.decide(admin, pending.item.id, 'approve', { remarks: null });
    assert.equal(result.item.status, 'approved');
    const subscription = await subscriptions.get(draft.id, options);
    assert.equal(subscription.status, 'active');
    const term = await db('subscription_terms').where('subscription_id', draft.id).first('id', 'plan_name');
    assert.equal(term.plan_name, planName);
    const pool = await db('subscription_license_pools').where('subscription_id', draft.id).first('id', 'purchased_quantity');
    const period = await db('subscription_financial_history').where('subscription_term_id', term.id).first('id', 'total_amount');
    assert.equal(pool.purchased_quantity, purchasedQuantity);
    assert.equal(await db('notification_logs').where({ source_module: 'approvals', source_record_id: pending.item.id,
      notification_type: 'approved', recipient_user_id: manager.id }).first('recipient_user_id').then(row => row.recipient_user_id), manager.id);
    return { subscription, term, pool, period };
  }

  const main = await approvePurchase('Fixture shared purchase', 20, '500');
  assert.equal(main.period.total_amount, '10000.00');
  assert.equal((await catalog.updateProduct(product.id, { categoryId: null }, audit)).categoryId, null);
  const retained = await subscriptions.get(main.subscription.id, { userId: manager.id, nonDomainOnly: true });
  assert.equal(retained.status, 'active');
  assert.equal(retained.productId, product.id);
  // A department-scoped purchase needs an owner from that department.
  const { SouthOwner } = await newEmployees(db, ['SouthOwner'], South.departmentId);
  const secondary = await approvePurchase('Fixture secondary purchase', 1, '10', South.departmentId, 'INR', SouthOwner);
  assert.equal(secondary.period.total_amount, '10.00');
  assert.deepEqual(await db('subscriptions').where('product_id', product.id).orderBy('id').pluck('id'),
    [main.subscription.id, secondary.subscription.id]);
  await assert.rejects(db('vendors').where('id', vendor.id).delete(), { code: 'ER_ROW_IS_REFERENCED_2' });
  const additionalPool = await setup.createPool({ subscriptionId: secondary.subscription.id, subscriptionRevision: secondary.subscription.revision,
    purchasedQuantity: 2, licenseTypeId: extraType.id, verified: true, contractBoundaryVerified: true });
  assert.equal((await db('subscription_license_pools').where('subscription_id', secondary.subscription.id)).length, 2);

  const assigned = await allocations.allocate({ poolId: main.pool.id, employeeId: workers.Source,
    effectiveDate: start, reason: 'Fixture original allocation' }, manager.id);
  const replacement = await allocations.reassign(String(assigned.id), { employeeId: workers.Replacement,
    effectiveDate: start, reason: 'Fixture reassignment' }, manager.id);
  assert.equal((await allocations.get(String(assigned.id))).status, 'revoked');
  const beforeTransfer = await report('employee-allocations', { vendorId: String(vendor.id) });
  assert.ok(beforeTransfer.rows.some(row => row.employeeId === workers.Replacement && row.departmentName === 'North Department'));
  const [southEmployee] = Object.values(await newEmployees(db, ['South-Worker'], null));
  await organization.updateEmployee(southEmployee, South.departmentId, {}, admin.id);
  await allocations.allocate({ poolId: main.pool.id, employeeId: southEmployee, effectiveDate: start,
    reason: 'Fixture South allocation' }, manager.id);

  await unapprovedCosts.addRule(main.subscription.id, { method: 'seat_based', effectiveFrom: start, targets: [] }, admin.id);
  await setClock(db, revisionDay);
  const preview = await unapprovedCosts.preview(main.subscription.id, { ...december, recognitionMethod: 'calendar_days' });
  assert.deepEqual(preview.issues, []);
  assert.deepEqual(preview.totals, [{ currency: 'USD', recognizedAmount: '10000.00', allocatedAmount: '1000.00',
    unusedAmount: '9000.00', pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true }]);
  assert.ok(preview.lines.some(line => line.departmentId === North.departmentId && Number(line.amount) > 0),
    JSON.stringify(preview.lines));
  assert.ok(preview.lines.some(line => line.departmentId === South.departmentId && Number(line.amount) > 0));
  assert.ok(preview.lines.some(line => line.departmentId === null && Number(line.amount) > 0));
  const reportFilters = { from: start, to: '2026-12-31', vendorId: String(vendor.id) };
  assert.equal((await report('department-expenditure', reportFilters)).pagination.total, 0);
  await assert.rejects(unapprovedCosts.post(main.subscription.id, december, admin.id), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
  const readDashboards = fixtureDashboardReader(db, admin, manager);
  const dashboardQuery = { calendarYear: '2026', month: '12', vendorId: String(vendor.id) };
  const emptyDashboards = await readDashboards(dashboardQuery);
  const unpricedDashboards = await readDashboards({ ...dashboardQuery, month: '11' });
  const approvedFixtureCosts = createCostAllocationService({ database,
    approvedPolicy: async () => ({ ...preview.assumptions, closingMethod: 'completed_month', approvalReference: 'Isolated fixture' }),
  });
  assert.equal((await approvedFixtureCosts.post(main.subscription.id, december, admin.id)).status, 'posted');
  assert.equal((await approvedFixtureCosts.close(main.subscription.id, december, admin.id)).status, 'closed');
  const [departmentRows, divisionRows, buhRows] = await Promise.all(['department', 'division', 'buh']
    .map(level => report(level + '-expenditure', reportFilters).then(result => result.rows)));
  const sum = rows => rows.reduce((total, row) => total + Math.round(Number(row.amount) * 100), 0);
  assert.deepEqual(departmentRows.map(row => [row.departmentName, row.amount]).sort(),
    [['North Department', '500.00'], ['South Department', '500.00']]);
  assert.equal(sum(departmentRows), sum(divisionRows));
  assert.equal(sum(divisionRows), sum(buhRows));
  const session = user => ({ user, passwordChangeRequired: false });
  for (const principal of [buh, departmentHead]) {
    const dashboard = await business.getReport(session(principal), { month: december.month, departmentId: String(North.departmentId) });
    assert.ok(dashboard.expenditure.currentMonth.some(row => Number(row.amount) > 0));
    await assert.rejects(business.getReport(session(principal), { month: december.month,
      departmentId: String(South.departmentId) }), { status: 403 });
  }

  const pool = (await setup.list({ canCreate: false, canRevise: true })).pools.find(row => row.id === main.pool.id);
  assert.equal(pool.canRevise, true, pool.revisionUnavailableReason);
  await setup.reviseCapacity(main.pool.id, { revision: pool.revision, purchasedQuantity: 25, effectiveFrom: revisionDay,
    unitPrice: '550', reason: 'Fixture capacity and price revision' }, manager.id);
  assert.deepEqual((await report('department-expenditure', reportFilters)).rows, departmentRows);

  await organization.transferEmployee(workers.Replacement, { expectedDepartmentId: North.departmentId,
    departmentId: South.departmentId, divisionId: South.divisionId, buhId: South.buhId, effectiveDate: revisionDay,
    reason: 'Fixture employee changed departments' }, admin.id, {});
  assert.deepEqual((await report('department-expenditure', reportFilters)).rows, departmentRows);
  const histories = await report('license-movements', { vendorId: String(vendor.id) });
  assert.ok(histories.rows.some(row => row.eventType === 'reassigned' && row.relatedAllocationId != null));
  assert.ok(histories.rows.some(row => row.employeeName === 'Fixture Replacement' && row.departmentName === 'North Department'));

  const exportFilters = { ...reportFilters, departmentId: String(North.departmentId) };
  const definition = getReportDefinition('department-expenditure');
  const source = (await reports.report(definition, exportFilters)).rows;
  assert.equal(source.length, 1);
  const [row] = source;
  const expectedCells = [row.buhName, row.divisionName, row.departmentName, row.month, row.subscriptionCount,
    row.currency, row.currency + ' ' + row.amount, row.currency + ' ' + row.annualizedAmount];
  const workbook = new ExcelJS.Workbook();
  const excelData = await reports.exportData(definition, { ...exportFilters, format: 'xlsx' });
  assert.deepEqual(excelData.rows, source);
  await workbook.xlsx.load((await exportReport(excelData)).buffer);
  const sheet = workbook.getWorksheet('Report');
  assert.equal(sheet.actualRowCount, 2);
  assert.deepEqual(sheet.getRow(2).values.slice(1), expectedCells);

  const pdfData = await reports.exportData(definition, { ...exportFilters, format: 'pdf' });
  assert.deepEqual(pdfData.rows, source);
  // Observe the text drawn by the real PDFKit renderer while it writes the file.
  const drawText = test.mock.method(PDFDocument.prototype, 'text');
  try {
    const { buffer } = await exportReport(pdfData);
    assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
    const tableCells = drawText.mock.calls.filter(call => call.arguments[3]?.paragraphGap === 0)
      .map(call => call.arguments[0]);
    assert.deepEqual(tableCells, [...definition.columns.map(column => column.label), ...expectedCells.map(String)]);
  } finally {
    drawText.mock.restore();
  }

  await unapprovedCosts.addRule(secondary.subscription.id, { method: 'dedicated', effectiveFrom: start, targets: [] }, admin.id);
  const secondPreview = await unapprovedCosts.preview(secondary.subscription.id, { ...december, recognitionMethod: 'calendar_days' });
  assert.deepEqual(secondPreview.issues, []);
  assert.deepEqual(secondPreview.totals, [{ currency: 'INR', recognizedAmount: '10.00', allocatedAmount: '10.00',
    unusedAmount: '0.00', pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true }]);
  assert.equal((await approvedFixtureCosts.post(secondary.subscription.id, december, admin.id)).status, 'posted');
  await verifyOfficialDashboard({ readDashboards, reports, query: dashboardQuery, reportFilters,
    northDepartmentId: North.departmentId, empty: emptyDashboards, unpriced: unpricedDashboards });
  const postedDepartmentRows = (await report('department-expenditure', reportFilters)).rows;

  await runNotificationJobs(db, { asOf: '2027-01-12', jobs: [jobKeys.renewal], force: true });
  assert.ok(await db('notification_logs').where({ notification_type: 'renewal_due', source_record_id: main.term.id }).first('id'));
  await setClock(db, renewalDay);
  const renewals = createRenewalService({ database });
  const original = await renewals.detail(main.term.id);
  const reviewed = await renewals.review(main.term.id, { revision: original.revision, expectedRenewalCost: '18000.00',
    renewalCurrency: 'USD', expectedSeats: 30, remarks: 'Fixture renewal quote' }, manager.id);
  const queued = await renewals.submit(main.term.id, { revision: reviewed.revision }, manager.id);
  await approvals.decide(admin, queued.approvalRequestId, 'approve', { remarks: null });
  const approved = await renewals.detail(main.term.id);
  const renewed = await renewals.complete(main.term.id, { revision: approved.revision, verified: true,
    planName: 'Fixture renewed agreement', billingCycle: 'monthly', effectiveFrom: renewalDay, endDate: '2028-01-27',
    renewalDate: '2027-02-27', currency: 'USD', pricingModel: 'per_seat', purchasedQuantity: 30, unitPrice: '600',
    reason: 'Fixture verified renewal', autoRenewal: false }, admin.id);
  assert.notEqual(renewed.successorTermId, main.term.id);
  const periods = await db('subscription_financial_history').whereIn('subscription_term_id', [main.term.id, renewed.successorTermId])
    .select('quantity', 'total_amount', db.raw("DATE_FORMAT(effective_to, '%Y-%m-%d') AS lastDay")).orderBy('effective_from');
  assert.deepEqual(periods, [
    { quantity: 20, total_amount: '10000.00', lastDay: '2027-01-04' },
    { quantity: 25, total_amount: '13750.00', lastDay: '2027-01-26' },
    { quantity: 30, total_amount: '18000.00', lastDay: null },
  ]);
  assert.deepEqual((await report('department-expenditure', reportFilters)).rows, postedDepartmentRows);

  // PRD §5.12: past-date utilization and unused-license snapshots keep the capacity, seats and price of that day,
  // even after the later capacity revision and renewal.
  const mainPoolOn = async (type, to) => {
    const result = await report(type, { to, pageSize: '100' });
    return { row: result.rows.find(row => row.poolId === main.pool.id), summary: result.summary };
  };
  const seats = row => row && [row.purchasedSeats, row.assignedSeats, row.unusedSeats];
  const beforePurchase = await mainPoolOn('license-utilization', '2026-11-30');
  assert.equal(beforePurchase.row, undefined);
  assert.equal(beforePurchase.summary.poolsWithoutCapacityEvidence, 0);
  const december31 = await mainPoolOn('license-utilization', '2026-12-31');
  assert.deepEqual(seats(december31.row), [20, 2, 18]);
  assert.equal(december31.summary.snapshotBasis, 'end of day UTC');
  assert.deepEqual(seats((await mainPoolOn('license-utilization', '2027-01-10')).row), [25, 2, 23]);
  assert.deepEqual(seats((await mainPoolOn('license-utilization', renewalDay)).row), [30, 2, 28]);
  const unusedDecember = (await mainPoolOn('unused-licenses', '2026-12-31')).row;
  assert.deepEqual([unusedDecember.currency, unusedDecember.monthlyUnusedCost], ['USD', '9000.00']);
  const unusedAfterRevision = (await mainPoolOn('unused-licenses', '2027-01-10')).row;
  assert.deepEqual([unusedAfterRevision.currency, unusedAfterRevision.monthlyUnusedCost], ['USD', '12650.00']);
  assert.deepEqual(await db('license_pool_capacity_history').where('license_pool_id', main.pool.id)
    .orderBy('id').select('purchased_quantity', 'source'),
  [{ purchased_quantity: 20, source: 'created' }, { purchased_quantity: 25, source: 'changed' },
    { purchased_quantity: 30, source: 'changed' }]);
  await assert.rejects(db('license_pool_capacity_history').where('license_pool_id', main.pool.id).delete(),
    { code: 'ER_SIGNAL_EXCEPTION' });

  const secondAssignment = await allocations.allocate({ poolId: secondary.pool.id, employeeId: workers.Replacement,
    effectiveDate: renewalDay, reason: 'Fixture second assignment before exit' }, manager.id);
  const thirdAssignment = await allocations.allocate({ poolId: additionalPool.id, employeeId: workers.Replacement,
    effectiveDate: renewalDay, reason: 'Fixture third assignment before exit' }, manager.id);
  const exitAllocationIds = [replacement.id, secondAssignment.id, thirdAssignment.id];
  const exitRows = () => db('license_allocations').where('employee_id', workers.Replacement).whereIn('id', exitAllocationIds)
    .select('status', 'pending_deallocation').orderBy('id');
  const availability = async () => new Map((await report('license-utilization', { vendorId: String(vendor.id) }))
    .rows.map(row => [row.poolId, row.unusedSeats]));
  const poolIds = [main.pool.id, secondary.pool.id, additionalPool.id];
  const beforeExit = await availability();
  assert.deepEqual(poolIds.map(id => beforeExit.get(id)), [28, 0, 1]);
  assert.deepEqual((await exitRows()).map(row => row.status), ['allocated', 'allocated', 'allocated']);
  const exits = createLicenseExitService(database);
  const queueSummary = (assignedLicenses, pendingReservations = 0) => ({
    employeesAwaitingDeallocation: Number(assignedLicenses + pendingReservations > 0),
    outstandingLicenses: assignedLicenses + pendingReservations, assignedLicenses, pendingReservations,
  });
  assert.deepEqual((await exits.list({})).summary, queueSummary(0));
  const employee = () => organization.getEmployee(workers.Replacement, { includeAllocations: true });
  const { organizationHistory } = await employee();
  assert.equal((await exits.markExited(workers.Replacement, { exitDate: renewalDay,
    remarks: 'Fixture exit' }, admin.id)).flaggedAllocations, 3);
  const exitedEmployee = await employee();
  assert.equal(exitedEmployee.exitDate, renewalDay);
  assert.equal(exitedEmployee.exitRemarks, 'Fixture exit');
  assert.deepEqual(await availability(), beforeExit);
  const queueWithThree = await exits.list({ q: 'PHASE1-Replacement', status: 'allocated' });
  assert.deepEqual(queueWithThree.summary, queueSummary(3));
  assert.equal(queueWithThree.total, 1);
  const [queueEntry] = queueWithThree.items;
  assert.equal(queueEntry.employeeId, workers.Replacement);
  assert.equal(queueEntry.outstandingCount, 3);
  assert.equal(queueEntry.totalOutstandingCount, 3);
  assert.deepEqual(queueEntry.allocations.map(item => item.id).sort((left, right) => left - right), exitAllocationIds);
  assert.deepEqual((await exitRows()).map(row => [row.status, Boolean(row.pending_deallocation)]),
    [['allocated', true], ['allocated', true], ['allocated', true]]);
  await assert.rejects(allocations.allocate({ poolId: additionalPool.id, employeeId: workers.Replacement,
    effectiveDate: renewalDay, reason: 'Fixture allocation to exited employee' }, manager.id),
  { code: 'LICENSE_ALLOCATION_INELIGIBLE' });
  const notices = await db('notification_logs').where({ notification_type: 'employee_exit_licenses',
    source_module: 'employees', source_record_id: workers.Replacement }).select('recipient_user_id',
    db.raw("JSON_UNQUOTE(JSON_EXTRACT(payload, '$.outstandingCount')) AS outstandingCount")).orderBy('recipient_user_id');
  assert.deepEqual(notices.map(row => [row.recipient_user_id, Number(row.outstandingCount)]), [[admin.id, 3], [manager.id, 3]]);

  const revoke = { revocationDate: renewalDay, reason: 'Fixture reclaim after exit' };
  assert.equal((await allocations.revoke(String(replacement.id), revoke, manager.id)).status, 'revoked');
  const afterSingle = await availability();
  assert.deepEqual(poolIds.map(id => afterSingle.get(id)), [29, 0, 1]);
  const remaining = await exits.list({});
  assert.deepEqual(remaining.summary, queueSummary(2));
  assert.equal(remaining.items[0].outstandingCount, 2);
  await assert.rejects(allocations.revoke(String(replacement.id), revoke, manager.id), { code: 'LICENSE_ALLOCATION_CLOSED' });
  assert.deepEqual(await availability(), afterSingle);

  assert.deepEqual(await exits.revokeAll(workers.Replacement, revoke, admin.id), { reclaimedCount: 2 });
  assert.deepEqual(await exits.revokeAll(workers.Replacement, revoke, admin.id), { reclaimedCount: 0 });
  assert.deepEqual((await exitRows()).map(row => row.status), ['revoked', 'revoked', 'revoked']);
  const afterExit = await availability();
  assert.deepEqual(poolIds.map(id => afterExit.get(id)), [29, 1, 2]);
  const emptyQueue = await exits.list({});
  assert.deepEqual(emptyQueue.items, []);
  assert.deepEqual(emptyQueue.summary, queueSummary(0));
  const exited = await employee();
  assert.deepEqual(exited.organizationHistory, organizationHistory);
  assert.deepEqual(exited.allocations.active, []);
  for (const allocationId of exitAllocationIds) {
    assert.ok(exited.allocations.history.some(row => row.id === allocationId && row.status === 'revoked'));
    const history = (await allocations.get(String(allocationId))).history;
    const revocations = history.filter(event => event.eventType === 'revoked');
    const actor = allocationId === replacement.id ? manager : admin;
    assert.equal(revocations.length, 1);
    assert.equal(revocations[0].actorUserId, actor.id);
    assert.equal(revocations[0].remarks, revoke.reason);
  }
  for (const [action, record_id, actor_user_id] of [
    ['employee_exited', workers.Replacement, admin.id],
    ['license_revoked', replacement.id, manager.id],
    ['employee_exit_licenses_revoked', workers.Replacement, admin.id],
  ]) {
    assert.equal((await db('audit_logs').where({ action, record_id, actor_user_id }).select('id')).length, 1);
  }
  const revocationRecipients = id => db('notification_logs').where({
    notification_type: 'license_revoked', source_module: 'license_allocations', source_record_id: id,
  }).orderBy('recipient_user_id').pluck('recipient_user_id');
  assert.deepEqual(await revocationRecipients(replacement.id), [manager.id]);
  assert.deepEqual(await revocationRecipients(secondAssignment.id), [admin.id, manager.id]);

  const pending = await allocations.allocate({ poolId: additionalPool.id, employeeId: workers.Source,
    effectiveDate: '2027-01-28', reason: 'Fixture future reservation before exit' }, manager.id);
  assert.equal((await exits.markExited(workers.Source, { exitDate: renewalDay,
    remarks: 'Fixture exit with pending license' }, admin.id)).flaggedAllocations, 1);
  const pendingQueue = await exits.list({ status: 'pending' });
  assert.deepEqual(pendingQueue.summary, queueSummary(0, 1));
  assert.equal(pendingQueue.items[0].allocations[0].id, pending.id);
  const assignedQueue = await exits.list({ status: 'allocated' });
  assert.deepEqual(assignedQueue.items, []);
  assert.deepEqual(assignedQueue.summary, queueSummary(0, 1));
  assert.deepEqual(await exits.revokeAll(workers.Source, revoke, admin.id), { reclaimedCount: 1 });
  assert.deepEqual(await availability(), afterExit);
  assert.ok(await db('audit_logs').where({ action: 'subscription_renewed', record_id: renewed.item.renewalId }).first('id'));
  const eligibilityCheck = { poolId: secondary.pool.id, employeeId: southEmployee, effectiveDate: renewalDay,
    reason: 'Fixture subscription eligibility check' };
  for (const status of ['suspended', 'expired', 'cancelled']) {
    const restoreActive = new Error('Restore the active fixture subscription');
    await assert.rejects(db.transaction(async branch => {
      const updated = await branch('subscriptions').where({ id: secondary.subscription.id, status: 'active' }).update({ status });
      assert.equal(updated, 1);
      const service = createLicenseAllocationService(createLicenseAllocationRepository(() => branch));
      await assert.rejects(service.allocate(eligibilityCheck, manager.id), { code: 'LICENSE_ALLOCATION_INELIGIBLE', status: 409 });
      assert.equal(await branch('license_allocations').where({ license_pool_id: secondary.pool.id,
        employee_id: southEmployee }).first('id'), undefined);
      throw restoreActive;
    }), error => error === restoreActive);
  }
  assert.equal((await allocations.allocate(eligibilityCheck, manager.id)).status, 'allocated');
}

async function verifyLastSeat(db, { admin, North }) {
  const [vendorId] = await db('vendors').insert({ vendor_name: 'Fixture Last Seat Vendor' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Fixture Last Seat Category' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Fixture Last Seat Product' });
  const [subscriptionId] = await db('subscriptions').insert({ vendor_id: vendorId, product_id: productId,
    subscription_name: 'Fixture Last Seat Purchase', status: 'active' });
  const [typeId] = await db('license_types').insert({ code: 'PHASE1-LAST-SEAT', name: 'Fixture Last Seat Type', is_exclusive: false });
  const [poolId] = await db('subscription_license_pools').insert({ subscription_id: subscriptionId,
    license_type_id: typeId, purchased_quantity: 2 });
  const workers = await newEmployees(db, Array.from({ length: 21 }, (_, index) => 'Contender-' + index), North.departmentId);
  const [existing, ...contenders] = Object.values(workers);
  const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
  const allocations = createLicenseAllocationService(createLicenseAllocationRepository(() => db));
  await allocations.allocate({ poolId, employeeId: existing, effectiveDate: today, reason: 'Fixture opening assignment' }, admin.id);
  const auth = createAuthService(createAuthRepository(() => db), {});
  const signedIn = await auth.login('phase1-admin@example.invalid', fixturePassword);
  const loadPermissions = (id, role, requested) => db('users as u').join('roles as r', 'r.id', 'u.role_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id').join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'u.id': id, 'u.status': 'active', 'r.code': role }).whereIn('p.code', requested).pluck('p.code');
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createLicenseAllocationRoutes({ enabled: true, origin, secureCookies: false, service: auth }, loadPermissions, allocations));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const csrf = randomBytes(32).toString('base64url');
    const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/licenses/allocations';
    const outcomes = await Promise.all(contenders.map(async employeeId => {
      const response = await fetch(url, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
        Cookie: 'iam_session=' + signedIn.token + '; iam_csrf=' + csrf, 'X-CSRF-Token': csrf },
      body: JSON.stringify({ poolId, employeeId, effectiveDate: today, reason: 'Fixture last-seat request' }) });
      return { status: response.status, body: await response.json() };
    }));
    assert.equal(outcomes.filter(item => item.status === 201).length, 1, JSON.stringify(outcomes));
    assert.equal(outcomes.filter(item => item.status === 409 && item.body.error?.code === 'LICENSE_POOL_FULL').length, 19,
      JSON.stringify(outcomes));
    const occupied = await db('license_allocations').where({ license_pool_id: poolId, status: 'allocated' })
      .orderBy('seat_number').select('seat_number', 'employee_id');
    assert.deepEqual(occupied.map(row => row.seat_number), [1, 2]);
    assert.ok(contenders.includes(occupied[1].employee_id));
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
}

async function verifyBulkAllocation(db, { admin, manager, North }) {
  const [vendorId] = await db('vendors').insert({ vendor_name: 'Fixture Bulk Vendor' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Fixture Bulk Category' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Fixture Bulk Product' });
  const [typeId] = await db('license_types').insert({ code: 'PHASE1-BULK', name: 'Fixture Bulk Named Seat', is_exclusive: true });
  const names = ['Bulk-Alpha', 'Bulk-Beta', 'Bulk-Duplicate', 'Bulk-Inactive', 'Bulk-Assigned', 'Bulk-Last-A', 'Bulk-Last-B', 'Bulk-Account'];
  const workers = await newEmployees(db, names, North.departmentId);
  await db('employees').where('id', workers['Bulk-Inactive']).update({ is_active: false });
  const email = name => 'phase1-' + name.toLowerCase() + '@example.invalid';
  const rows = [
    { 'Domain ID': ' ' + email('Bulk-Alpha').toUpperCase() + ' ' },
    { 'Employee ID': 'PHASE1-Bulk-Beta' },
    { 'Domain ID': email('Bulk-Duplicate') },
    { 'Domain ID': email('Bulk-Duplicate') },
    { 'Domain ID': email('Bulk-Inactive') },
    { 'Domain ID': 'external-account@example.invalid', 'Dep-Heads': email('Bulk-Alpha') },
    { 'Domain ID': email('Bulk-Assigned') },
    { 'Domain ID': email('Bulk-Last-A') },
    { 'Domain ID': email('Bulk-Last-B') },
    { 'Domain ID': 'PHASE1-Bulk-Account' },
  ];
  const key = index => 'ROW-' + String(index + 1).padStart(3, '0');
  const internalNotes = packDraftNotes({ scopeType: 'organization' }, null, {
    recordType: 'service_review', sourceKey: 'BULK-TEST-CONTRACT',
    workbookSources: rows.map((values, index) => ({ sourceKey: key(index), rowNumber: index + 1, values })),
  });
  const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
    "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 30 DAY), '%Y-%m-%d') AS renewal");
  const subscriptionFields = { vendor_id: vendorId, product_id: productId, owner_employee_id: manager.employeeId,
    responsible_it_manager_user_id: manager.id, internal_notes: internalNotes };
  const termFields = { billing_cycle: 'monthly', start_date: dates.today, billing_start_date: dates.today, renewal_date: dates.renewal };
  const [id] = await db('subscriptions').insert({ ...subscriptionFields, subscription_name: 'Fixture Bulk Draft', status: 'draft' });
  await db('subscription_terms').insert({ ...termFields, subscription_id: id });
  const [unverifiedId] = await db('subscriptions').insert({ ...subscriptionFields,
    subscription_name: 'Fixture Bulk Without Boundary Approval', status: 'active' });
  const [unverifiedTermId] = await db('subscription_terms').insert({ ...termFields, subscription_id: unverifiedId });
  await db('subscription_financial_history').insert({ subscription_term_id: unverifiedTermId, currency: 'USD',
    unit_price: '25.00', quantity: 4, total_amount: '100.00', monthly_equivalent: '100.00', effective_from: dates.today });
  const [unverifiedPoolId] = await db('subscription_license_pools').insert({ subscription_id: unverifiedId, license_type_id: typeId,
    purchased_quantity: 4 });
  const database = () => db;
  const allocations = createLicenseAllocationService(createLicenseAllocationRepository(database));
  const approvals = createApprovalsService({ database });
  const subscriptions = createSubscriptionService(createSubscriptionRepository(database));
  const auth = createAuthService(createAuthRepository(database), {});
  const adminSession = await auth.login('phase1-admin@example.invalid', fixturePassword);
  const managerSession = await auth.login('phase1-it_manager@example.invalid', fixturePassword);
  const loadPermissions = (userId, role, requested) => db('users as u').join('roles as r', 'r.id', 'u.role_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id').join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'u.id': userId, 'u.status': 'active', 'r.code': role }).whereIn('p.code', requested).pluck('p.code');
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createLicenseAllocationRoutes({ enabled: true, origin, secureCookies: false, service: auth }, loadPermissions, allocations));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const csrf = randomBytes(32).toString('base64url');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/licenses/allocations/bulk';
    async function request(path, body, { session = adminSession, withCsrf = true } = {}) {
      const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Origin: origin,
        'Content-Type': 'application/json', Cookie: 'iam_session=' + session.token + '; iam_csrf=' + csrf,
        ...(withCsrf && { 'X-CSRF-Token': csrf }) }, body: body && JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }
    const draftQuery = '/preview?subscriptionId=' + id;
    const confirm = (preview, poolId, sourceKeys, extra) => request('/confirm', { subscriptionId: id, poolId,
      sourceKeys, revision: preview.revision, reason: 'Verified bulk fixture assignment' }, extra);
    const count = async () => Number((await db('license_allocations').where('subscription_id', id).count('* as count').first()).count);

    const sources = await request('/sources');
    assert.equal(sources.status, 200, JSON.stringify(sources.body));
    assert.ok(sources.body.items.some(row => Number(row.id) === id && row.status === 'draft'));
    assert.equal((await request('/sources', undefined, { session: managerSession })).status, 403);
    const draft = await request(draftQuery);
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    assert.equal(draft.body.rows.length, 10);
    assert.ok(draft.body.blocker);
    assert.ok(draft.body.rows.every(row => !row.selectable));
    assert.equal(await count(), 0);
    const unverified = await request('/preview?subscriptionId=' + unverifiedId + '&poolId=' + unverifiedPoolId);
    assert.equal(unverified.status, 200, JSON.stringify(unverified.body));
    assert.ok(unverified.body.blocker);
    assert.ok(unverified.body.rows.every(row => !row.selectable));

    const saved = await subscriptions.get(id, { nonDomainOnly: true });
    const submitted = await approvals.submitSubscription(manager, id, { revision: saved.revision, planName: 'Verified fixture plan',
      licenseTypeId: typeId, purchasedQuantity: 4, currency: 'USD', billingCycle: 'monthly', effectiveFrom: dates.today,
      renewalDate: dates.renewal, unitPrice: '25.00', verified: true, reason: 'Fixture verified shared contract evidence' });
    await approvals.decide(admin, submitted.item.id, 'approve', { remarks: null });
    const { id: poolId } = await db('subscription_license_pools').where('subscription_id', id).first('id');
    await allocations.allocate({ poolId, employeeId: workers['Bulk-Assigned'], effectiveDate: dates.today,
      reason: 'Existing fixture assignment' }, admin.id);

    const query = draftQuery + '&poolId=' + poolId;
    const preview = await request(query);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.blocker, null);
    const bySource = new Map(preview.body.rows.map(row => [row.sourceKey, row]));
    const expected = ['matched', 'matched', 'duplicate', 'duplicate', 'inactive', 'unmatched',
      'already_allocated', 'matched', 'matched', 'unmatched'];
    assert.deepEqual(expected.map((_, index) => bySource.get(key(index))?.matchStatus), expected);
    assert.equal(bySource.get(key(0)).employeeId, workers['Bulk-Alpha']);
    assert.equal(bySource.get(key(1)).employeeId, workers['Bulk-Beta']);
    assert.equal(bySource.get(key(1)).departmentName, 'North Department');
    assert.equal(bySource.get(key(1)).divisionName, 'North Division');
    assert.equal(bySource.get(key(1)).licenseTypeName, 'Fixture Bulk Named Seat');
    assert.ok(bySource.get(key(1)).buhName);

    assert.equal((await confirm(preview.body, poolId, [key(0)], { withCsrf: false })).status, 403);
    assert.equal((await confirm(preview.body, poolId, [key(0)], { session: managerSession })).status, 403);
    assert.equal((await confirm(preview.body, poolId, [key(0), key(4)])).status, 409);
    assert.equal((await confirm(preview.body, poolId, [key(0), key(1), key(7), key(8)])).status, 409);
    assert.equal(await count(), 1);
    const confirmed = await confirm(preview.body, poolId, [key(0), key(1)]);
    assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
    assert.deepEqual(new Set(confirmed.body.items.map(item => item.employeeId)),
      new Set([workers['Bulk-Alpha'], workers['Bulk-Beta']]));
    for (const item of confirmed.body.items) {
      const row = await db('license_allocations').where('id', item.id).first();
      assert.equal(row.status, 'allocated');
      assert.equal(row.department_id, North.departmentId);
      assert.equal(row.division_id, North.divisionId);
      assert.equal(row.buh_id, North.buhId);
      assert.ok(await db('license_allocation_history').where({ license_allocation_id: item.id,
        event_type: 'allocated', actor_user_id: admin.id }).first('id'));
      const event = await db('audit_logs').where({ record_id: item.id, action: 'license_allocated', actor_user_id: admin.id }).first('new_values');
      const snapshot = typeof event.new_values === 'string' ? JSON.parse(event.new_values) : event.new_values;
      assert.equal(snapshot.workbookSourceKey, item.employeeId === workers['Bulk-Alpha'] ? key(0) : key(1));
    }
    assert.equal((await confirm(preview.body, poolId, [key(0), key(1)])).status, 409);
    assert.equal(await count(), 3);

    const refreshed = await request(query);
    assert.equal(refreshed.status, 200);
    const race = await Promise.all([confirm(refreshed.body, poolId, [key(7)]), confirm(refreshed.body, poolId, [key(8)])]);
    assert.deepEqual(race.map(result => result.status).sort(), [201, 409], JSON.stringify(race));
    assert.equal(await count(), 4);
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
}

async function verifyReportPaging(db, { admin, North }) {
  const savedLabels = await db('license_allocations').where({ buh_id: North.buhId }).select('id', 'employee_id', 'buh_name');
  const savedLabel = savedLabels.find(row => row.buh_name?.includes('PHASE1-North'));
  assert.ok(savedLabel, 'Fixture needs an unsanitized historical organization label.');
  await db('employees').where({ id: admin.employeeId }).update({ employee_code: 'phase1-north' });
  const employees = [...new Set(savedLabels.map(row => row.employee_id))];
  assert.ok(employees.length >= 3);
  for (const [index, name] of ['\u00c9quipe 2', 'equipe 10', '\u00e9QuiPe 2'].entries()) {
    await db('employees').where({ id: employees[index] }).update({ full_name: name });
  }
  const [legacyEvent] = await db('license_allocation_history').insert({ license_allocation_id: savedLabel.id,
    actor_user_id: admin.id, event_type: 'reassigned', remarks: '[allocation:from:' + savedLabel.id + ']\nPrivate fixture notes' });
  const service = createReportsService({ database: () => db });

  const utilization = await service.report(getReportDefinition('license-utilization'), { pageSize: '100' });
  const northGroups = utilization.rows.flatMap(pool => pool.allocationOrganizations)
    .filter(organization => organization.buhId === North.buhId);
  assert.ok(northGroups.length > 0);
  assert.ok(northGroups.every(organization => organization.buhName === 'BUH ' + North.buhId));
  assert.ok(!JSON.stringify(utilization).toLowerCase().includes('phase1-north'));

  assert.equal(reportDefinitions.length, 13);
  for (const definition of reportDefinitions) {
    const pageOptions = { pageSize: '2', page: '2' };
    const page = await service.report(definition, pageOptions);
    await service.withExportData(definition, { ...pageOptions, format: 'xlsx' }, async result => {
      const rows = [];
      for await (const row of result.rows) rows.push(row);
      assert.equal(result.totalRows, page.pagination.total, definition.type);
      assert.equal(rows.length, result.totalRows, definition.type);
      const start = (page.pagination.page - 1) * 2;
      assert.deepEqual(page.rows, rows.slice(start, start + 2), definition.type);
    });
  }

  for (const type of ['employee-allocations', 'license-movements']) {
    const definition = getReportDefinition(type);
    const filters = { buhId: North.buhId };
    const fixture = await readLicenseReport(db, type, filters);
    assert.ok(fixture.rows.length > 2);
    assert.ok(fixture.rows.every(row => row.buhName === 'BUH ' + North.buhId));
    assert.ok(fixture.rows.every(row => !Object.hasOwn(row, 'remarks')));
    if (type === 'license-movements') {
      const legacy = fixture.rows.find(row => row.eventId === legacyEvent);
      assert.equal(legacy.relatedAllocationId, savedLabel.id);
      assert.equal(legacy.reassignmentDirection, 'from');
    }
    // Compare each SQL sort to the existing comparator, including tie order and null placement.
    for (const column of definition.columns) {
      const direction = column.key === definition.defaultSort ? definition.direction : 'desc';
      const expected = sortReportRows(fixture.rows, column, direction);
      const query = { buhId: String(North.buhId), page: '2', pageSize: '2', sort: column.key, direction };
      const page = await service.report(definition, query);
      assert.deepEqual(page.rows, expected.slice(2, 4), type + ': ' + column.key);
      assert.equal(page.pagination.total, expected.length);
    }
  }
}

async function verifySampleCleanup(db, { admin, North }) {
  const migration = require('../database/migrations/20261208000001_add_financial_sample_data_class.cjs');
  const anchors = migration.SAMPLE_CLEANUP_ANCHORS;
  const officialPosting = await db('subscription_cost_allocation_months').whereNotNull('closed_at')
    .first('subscription_id', 'period_month', 'posted_at', 'closed_at', 'id');
  const subscription = officialPosting.subscription_id;
  const term = await db('subscription_terms').where('subscription_id', subscription).first('id');
  const history = await db('subscription_financial_history').where('subscription_term_id', term.id).first('id');
  const ledger = await db('subscription_cost_allocations').where('posting_id', officialPosting.id).first('id');
  const invoiceValues = { subscription_id: subscription, currency: 'USD', invoice_amount: '10.00' };
  const historyValues = { currency: 'USD', total_amount: '10.00', effective_from: officialPosting.period_month };
  const documentValues = { subscription_id: subscription, document_type: 'financial_adjustment',
    original_filename: 'fixture.pdf', mime_type: 'application/pdf', file_size_bytes: 1,
    sha256: 'a'.repeat(64), uploaded_by: admin.id };
  const adjustmentValues = { subscription_id: subscription, effective_date: officialPosting.period_month,
    reason: 'Fixture adjustment', original_values: '{}', corrected_values: '{}', created_by: admin.id };

  const [officialInvoice] = await db('subscription_invoices').insert(invoiceValues);
  const [officialDocument] = await db('subscription_documents').insert({ ...documentValues,
    subscription_term_id: term.id, financial_history_id: history.id, storage_key: '10000000-0000-0000-0000-000000000001' });
  const [officialAdjustment] = await db('subscription_financial_adjustments').insert({ ...adjustmentValues,
    original_period_id: history.id, document_id: officialDocument, request_fingerprint: 'b'.repeat(64) });
  const official = () => Promise.all(anchors.map(([table]) => db(table).where('data_class', 'official').orderBy('id')));
  const before = await official();
  const immutable = { sqlState: '45000' };
  const originalDelete = async () => {
    await assert.rejects(db('subscription_financial_history').where('id', history.id).delete(), immutable);
    await assert.rejects(db('subscription_documents').where('id', officialDocument).delete(), immutable);
    await assert.rejects(db('subscription_financial_adjustments').where('id', officialAdjustment).delete(), immutable);
    await assert.rejects(db('subscription_cost_allocations').where('id', ledger.id).delete(), immutable);
    await assert.rejects(db('subscription_cost_allocation_months').where('id', officialPosting.id).delete(), immutable);
  };
  await originalDelete();

  const sample = { data_class: 'sample' };
  await assert.rejects(db('subscription_invoices').insert({ ...invoiceValues, ...sample }), { code: 'ER_NO_REFERENCED_ROW_2' });
  await db('app_settings').insert(anchors.map(([table, key]) => ({ setting_key: key,
    setting_value: JSON.stringify({ purpose: 'phase1_sample_financial_cleanup', table }), revision: 1,
    updated_by: admin.id, updated_at: db.fn.now(3) })));
  await assert.rejects(db('subscription_invoices').where('id', officialInvoice)
    .update({ sample_cleanup_setting: new Map(anchors).get('subscription_invoices') }),
  { code: 'ER_NON_DEFAULT_VALUE_FOR_GENERATED_COLUMN' });
  await assert.rejects(db('subscription_financial_history').insert({ ...historyValues, ...sample,
    subscription_term_id: term.id }), immutable);
  const [sampleTerm] = await db('subscription_terms').insert({ subscription_id: subscription,
    billing_cycle: 'monthly', status: 'sample', ...sample });
  const [sampleHistory] = await db('subscription_financial_history').insert({ ...historyValues, ...sample, subscription_term_id: sampleTerm });
  const [sampleInvoice] = await db('subscription_invoices').insert({ ...invoiceValues, ...sample });
  const [sampleDocument] = await db('subscription_documents').insert({ ...documentValues, ...sample,
    subscription_term_id: sampleTerm, financial_history_id: sampleHistory, storage_key: '20000000-0000-0000-0000-000000000002' });
  await db('subscription_financial_adjustments').insert({ ...adjustmentValues, ...sample,
    original_period_id: sampleHistory, document_id: sampleDocument, request_fingerprint: 'c'.repeat(64) });
  const monthValues = { subscription_id: subscription, period_month: officialPosting.period_month,
    posted_by: admin.id, approval_reference: 'SAMPLE fixture' };
  const samplePosting = await db.transaction(async trx => {
    try {
      await setClock(trx, '2027-03-01');
      const [id] = await trx('subscription_cost_allocation_months').insert({ ...monthValues, ...sample });
      await assert.rejects(trx('subscription_cost_allocation_months').insert({ ...monthValues, ...sample }), { code: 'ER_DUP_ENTRY' });
      await trx('subscription_cost_allocations').insert({ subscription_id: subscription, period_month: officialPosting.period_month,
        posting_id: id, financial_period_id: sampleHistory, buh_id: North.buhId, division_id: North.divisionId,
        department_id: North.departmentId, bucket: 'allocated', currency: 'USD', amount: '10.00',
        allocation_basis: 'percentage', finance_classification: 'department', ...sample });
      await trx('subscription_cost_allocation_months').where('id', id).update({ posted_at: officialPosting.posted_at });
      await trx('subscription_cost_allocations').where('posting_id', id).update({ is_locked: true });
      await trx('subscription_cost_allocation_months').where('id', id)
        .update({ closed_at: officialPosting.closed_at, closed_by: admin.id });
      return id;
    } finally {
      await trx.raw('SET timestamp = DEFAULT');
    }
  });
  assert.ok(sampleInvoice && samplePosting);
  await assert.rejects(migration.down(db), /Remove SAMPLE financial records/);
  const keys = new Map(anchors);
  await assert.rejects(db('app_settings').where('setting_key', keys.get('subscription_terms')).delete(),
    { code: 'ER_ROW_IS_REFERENCED_2' });
  await assert.rejects(db('subscription_financial_history').where('id', sampleHistory).delete(), immutable);
  const cleanup = async trx => {
    for (const [, key] of anchors) assert.equal(await trx('app_settings').where('setting_key', key).delete(), 1);
  };
  await assert.rejects(db.transaction(async trx => {
    await cleanup(trx);
    throw new Error('Fixture cleanup rollback');
  }), /Fixture cleanup rollback/);
  for (const [table] of anchors) assert.ok(await db(table).where(sample).first('id'), table);
  await db.transaction(cleanup);
  for (const [table] of anchors) assert.equal(await db(table).where(sample).first('id'), undefined, table);
  assert.deepEqual(await official(), before);
  await originalDelete();
  await migration.down(db);
  assert.equal(await db.schema.hasColumn('subscription_financial_history', 'data_class'), false);
  await originalDelete();
}

test('Phase 1 integration uses a temporary schema for the full workflow and last-seat requests', {
  skip: process.env.PHASE1_WORKFLOW_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'phase1_workflow_fixture_' + randomBytes(6).toString('hex');
  const owner = knex({ ...config, connection });
  let db;
  let created = false;
  try {
    await owner.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(selected, schema);
    await migrateFixture(db);
    const fixture = await seedIdentities(db);
    await t.test('purchase approval to posted reports, revision, renewal, exit, and audit', () => db.transaction(async trx => {
      try {
        await verifyWorkflow(trx, fixture);
      } finally {
        await trx.raw('SET timestamp = DEFAULT');
      }
    }));
    await t.test('20 authenticated requests for one remaining seat preserve purchased capacity', () => verifyLastSeat(db, fixture));
    await t.test('all report exports match their pages and allocation reports preserve historical privacy and ordering',
      () => verifyReportPaging(db, fixture));
    await t.test('Product Category audit records normalized changes, protects Domain Registration, and rolls back failed writes',
      () => verifyCategoryAudit(db, fixture.admin));
    await t.test('vendors and products save without a category, and edited products can link and clear one',
      () => verifyOptionalProductCategory(db, fixture.admin));
    await t.test('bulk workbook allocation verifies boundaries, matches people, posts history, and protects the last seat',
      () => verifyBulkAllocation(db, fixture));
    await t.test('cleanup cascades only SAMPLE data and preserves OFFICIAL triggers on rollback',
      () => verifySampleCleanup(db, fixture));
  } finally {
    if (db) await db.destroy();
    if (created) await owner.raw('DROP DATABASE ??', [schema]);
    await owner.destroy();
  }
});
