'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { hasSampleMarkers, maintenancePathId, maintenanceTransitions, readAsset, readAssignment, readMaintenance, readMaster,
  readProcurement, readReturn, readVerification, readWarranty } = require('../src/modules/physical-assets/physical-asset.validation.js');
const { createPhysicalAssetService, translate } = require('../src/modules/physical-assets/physical-asset.service.js');
const { AssetRuleError, createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');

const asset = { name: ' Laptop ', categoryId: 1, manufacturerId: 2, modelId: 3, serialNumber: ' SN 1 ', locationId: 4 };

test('asset input is trimmed, defaulted and limited to registration statuses', () => {
  const values = readAsset(asset, { creating: true });
  assert.deepEqual([values.asset_name, values.serial_number, values.status, values.asset_condition, values.currency, values.purchase_cost],
    ['Laptop', 'SN 1', 'available', 'good', 'INR', '0.00']);
  assert.throws(() => readAsset({ ...asset, status: 'assigned' }, { creating: true }), /registration status/u);
  assert.throws(() => readAsset({ ...asset, status: 'available' }, { creating: false }), /unsupported fields: status/u);
  assert.throws(() => readAsset({ ...asset, serialNumber: '  ' }, { creating: true }), /serial number/u);
  assert.throws(() => readAsset({ ...asset, purchaseCost: '10', residualValue: '11' }, { creating: true }), /residual value/u);
  assert.throws(() => readAsset({ ...asset, macAddress: 'nope' }, { creating: true }), /MAC address/u);
  assert.throws(() => readAsset({ ...asset, ipAddress: '999.1.1.1' }, { creating: true }), /IP/u);
  assert.throws(() => readAsset({ ...asset, costCenterId: 5 }, { creating: true }), /department before/u);
  assert.throws(() => readAsset({ ...asset, purchaseDate: '2999-01-01' }, { creating: true }), /future/u);
  assert.equal(readAsset({ ...asset, macAddress: '00:1a:2b:3c:4d:5e' }, { creating: true }).mac_address, '00:1A:2B:3C:4D:5E');
});

test('registration keeps Custodian separate from employee assignment', async () => {
  const registrations = [];
  const service = createPhysicalAssetService({
    createAsset(values, context) { registrations.push({ values, context }); },
  });
  const context = { actorUserId: 1 };
  const record = { ...asset, custodianEmployeeId: 7 };
  for (const assignedEmployeeId of [3, '', null]) {
    await assert.rejects(service.createAsset({ ...record, assignedEmployeeId }, context), {
      status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT', message: 'Use Assign from Asset Register after saving the asset.',
    });
  }
  assert.equal(registrations.length, 0);
  await service.createAsset(record, context);
  await service.createAsset({ ...record, status: 'in_stock' }, context);
  assert.deepEqual(registrations.map(({ values }) => [values.status, values.custodian_employee_id]), [
    ['available', 7], ['in_stock', 7],
  ]);
});

test('registration requires both database test markers before writing test hardware', async () => {
  const registrations = [];
  const service = createPhysicalAssetService({
    createAsset(values) { registrations.push(values); },
  });
  const context = { actorUserId: 1 };
  for (const details of [
    { name: 'TEST - USB Flash Drive 64GB', serialNumber: 'TEST-USB-SN-002', notes: 'TEST record' },
    { name: 'DEMO: Laptop' },
    { serialNumber: 'DEMO-REG-1' },
    { notes: '[SAMPLE DATA] fixture' },
    { internalTag: 'sample_tag' },
    { purchaseOrderNumber: 'TEST-PO-001' },
  ]) {
    await assert.rejects(service.createAsset({ ...asset, ...details }, context), {
      status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT',
      message: 'Test asset identified. Use a DEMO- serial number and begin Notes with [SAMPLE DATA].',
    });
  }
  await assert.rejects(service.createAsset({ ...asset, dataClass: 'sample_test' }, context), /unsupported fields/u);
  assert.equal(registrations.length, 0);
  await service.createAsset({ ...asset, name: 'TEST - fixture', serialNumber: 'DEMO-REG-1', notes: '[SAMPLE DATA] fixture' }, context);
  await service.createAsset({ ...asset, name: 'Test Fixture', serialNumber: 'TESTER-001' }, context);
  assert.deepEqual(registrations.map(hasSampleMarkers), [true, false]);
});

test('editing an official asset cannot introduce test markers and a test asset cannot lose them', async () => {
  const context = { actorUserId: 1 };
  const official = readAsset(asset, { creating: true });
  for (const scenario of [
    { existing: { ...official, data_class: 'official' }, edit: { ...asset, name: 'TEST - Laptop' }, code: 'ASSET_TEST_MARKERS_IMMUTABLE' },
    { existing: { ...official, data_class: 'sample_test', serial_number: 'DEMO-001', notes: '[SAMPLE DATA]' },
      edit: { ...asset, serialNumber: 'DEMO-001' }, code: 'ASSET_SAMPLE_MARKER_REQUIRED' },
  ]) {
    const trx = table => {
      assert.equal(table, 'physical_assets');
      return { where() { return this; }, forUpdate() { return this; }, first() { return scenario.existing; } };
    };
    trx.raw = async () => {};
    const repository = createPhysicalAssetRepository(() => ({ transaction: work => work(trx) }));
    const service = createPhysicalAssetService(repository);
    await assert.rejects(service.updateAsset('13', scenario.edit, context), { status: 409, code: scenario.code });
  }
});

test('assignment, return and master inputs enforce PRD rules', () => {
  assert.throws(() => readAssignment({ employeeId: 1, assignedDate: '2026-12-02', expectedReturnDate: '2026-12-01' }), /expected return/u);
  assert.throws(() => readAssignment({ employeeId: 1, assignedDate: '2026-12-02', accessoryIds: [1, 1] }), /once/u);
  assert.deepEqual(readAssignment({ employeeId: '7', assignedDate: '2026-12-02' }).employeeId, 7);
  assert.throws(() => readReturn({ returnDate: '2026-12-02', condition: 'damaged', outcome: 'available' }), /damaged asset/u);
  assert.throws(() => readReturn({ returnDate: '2026-12-02', condition: 'good', outcome: 'assigned' }), /return outcome/u);
  assert.throws(() => readMaster('models', { name: 'X' }), /manufacturer/u);
  assert.throws(() => readMaster('manufacturers', { code: 'A', name: 'B', website: 'ftp://x' }), /website/u);
});

test('return input supports partial quantities or legacy IDs and makes the expected assignment optional', () => {
  const base = { returnDate: '2026-12-02', condition: 'good', outcome: 'available' };
  const legacy = readReturn({ ...base, returnedItemIds: ['7'], damageDetails: '  ' });
  assert.deepEqual([legacy.assignmentId, legacy.returnedItemIds, legacy.damageDetails], [null, [7], null]);
  const structured = { ...base, assignmentId: '10',
    returnedItems: [{ assignmentItemId: '7', quantityReturned: 2 }, { assignmentItemId: 8, quantityReturned: '0' }] };
  const parsed = readReturn(structured);
  assert.equal(parsed.assignmentId, 10);
  assert.deepEqual(parsed.returnedItems, [{ assignmentItemId: 7, quantityReturned: 2 }, { assignmentItemId: 8, quantityReturned: 0 }]);
  assert.throws(() => readReturn({ ...structured, returnedItemIds: [] }), /not both/u);
  assert.throws(() => readReturn({ ...base, returnedItems: [{ assignmentItemId: 7, quantityReturned: -1 }] }), /returned quantity/u);
  assert.throws(() => readReturn({ ...base, returnedItems: [{ assignmentItemId: 7 }] }), /returned quantity/u);
  assert.throws(() => readReturn({ ...base, returnedItems: [structured.returnedItems[0], structured.returnedItems[0]] }), /each returned item once/u);
  assert.throws(() => readReturn({ ...base, employeeId: 5, receivedByUserId: 9 }), /unsupported fields/u);
});

test('category input ignores legacy prefixes and preserves financial flags', () => {
  const details = { name: 'Fixture Category', code: 'EQ.-_01/23456789' };
  const fresh = readMaster('categories', details);
  assert.equal(Object.hasOwn(fresh, 'asset_code_prefix'), false);
  assert.deepEqual(readMaster('categories', { ...details, assetCodePrefix: { legacy: true } }), fresh);
  assert.equal(fresh.capitalization_applicable, false);
  assert.equal(fresh.depreciation_applicable, false);
  assert.equal(fresh.asset_tracking_required, true);
  assert.equal(fresh.parent_category_id, null);

  const update = readMaster('categories', { ...details, assetCodePrefix: '  ' }, { creating: false });
  assert.deepEqual(update, { category_code: details.code, category_name: details.name });
  assert.deepEqual(readMaster('categories', {
    ...details, assetCodePrefix: 'bx5', parentId: null, description: null,
    capitalizationApplicable: true, depreciationApplicable: false, defaultUsefulLifeMonths: null, trackingRequired: false,
  }, { creating: false }), {
    ...update, parent_category_id: null, description: null, capitalization_applicable: true,
    depreciation_applicable: false, default_useful_life_months: null, asset_tracking_required: false,
  });
});

test('model specifications accept typed values and reject repeated or incomplete entries', () => {
  const details = { name: 'Fixture Model', manufacturerId: 1, categoryId: 1 };
  assert.equal(readMaster('models', details).specifications, undefined);
  assert.deepEqual(readMaster('models', { ...details, specifications: [
    { attributeId: '1', value: false }, { attributeId: 2, value: null }, { attributeId: 3, value: ' -1.25 ' },
  ] }).specifications, [
    { attributeId: 1, value: 'false' }, { attributeId: 2, value: null }, { attributeId: 3, value: '-1.25' },
  ]);
  assert.throws(() => readMaster('models', { ...details, specifications: [{ attributeId: 1 }] }), /value/u);
  assert.throws(() => readMaster('models', { ...details, specifications: [
    { attributeId: 1, value: 'a' }, { attributeId: '1', value: 'b' },
  ] }), /once/u);
});

test('procurement drafts allow blank details and retain exact prices and edit line IDs', () => {
  const draft = { vendorId: 4, purchaseOrderNumber: ' ', purchaseDate: ' ', currency: 'usd',
    lines: [{ modelId: 7, quantity: 1, unitCost: '9999999999999999.99' }] };
  const create = readProcurement(draft);
  assert.deepEqual([create.procurement.purchase_order_number, create.procurement.purchase_date,
    create.procurement.currency, create.procurement.total_amount], [null, null, 'USD', '9999999999999999.99']);
  assert.deepEqual(create.lines, [{ line_number: 1, model_id: 7, quantity: 1, unit_cost: '9999999999999999.99',
    tax_amount: '0.00', line_total: '9999999999999999.99' }]);
  const line = { id: 11, modelId: 7, quantity: 3, unitCost: '1250.50' };
  const update = readProcurement({ ...draft, lines: [line] }, { editing: true });
  assert.equal(update.procurement.total_amount, '3751.50');
  assert.deepEqual(update.lines, [{ id: 11, model_id: 7, quantity: 3, unit_cost: '1250.50',
    tax_amount: '0.00', line_total: '3751.50' }]);
  assert.throws(() => readProcurement(draft, { editing: true }), /saved purchase line/u);
  assert.throws(() => readProcurement({ ...draft, lines: [line, line] }, { editing: true }), /each saved purchase line/u);
  assert.throws(() => readProcurement({ ...draft, lines: [{ ...draft.lines[0], quantity: 2 }] }), /too large/u);
  assert.throws(() => readProcurement({ ...draft, purchaseDate: '2026-02-31' }), /real.*purchase date/u);
  assert.throws(() => readProcurement({ ...draft, currency: 'US' }), /currency/u);
});

test('test purchase orders cannot be created or relabeled as standard procurement drafts', async () => {
  const draft = { vendorId: 4, purchaseOrderNumber: ' TEST-PO-001 ', currency: 'INR',
    lines: [{ modelId: 7, quantity: 1, unitCost: '500' }] };
  assert.throws(() => readProcurement(draft), /do not support test purchase orders/u);
  const edit = { ...draft, lines: [{ ...draft.lines[0], id: 23 }] };
  assert.throws(() => readProcurement(edit, { editing: true }), /do not support test purchase orders/u);

  const trx = table => {
    assert.ok(['vendors', 'asset_procurements'].includes(table));
    const existing = table === 'vendors' ? { id: 4, status: 'active' }
      : { id: 1, status: 'draft', purchase_order_number: 'TEST-PO-001' };
    return { where() { return this; }, forUpdate() { return this; }, first() { return existing; } };
  };
  const repository = createPhysicalAssetRepository(() => ({ transaction: work => work(trx) }));
  const service = createPhysicalAssetService(repository);
  await assert.rejects(service.updateProcurement('1', { ...edit, purchaseOrderNumber: 'PO-001' }, { actorUserId: 1 }),
    { status: 409, code: 'ASSET_TEST_PROCUREMENT_LOCKED' });
});

test('warranties validate registered asset, provider, dates and existing type options', () => {
  const values = { assetId: '4', providerName: ' Provider Inc ', startDate: '2026-12-01', endDate: '2027-12-01',
    warrantyType: 'vendor', warrantyReference: ' REF-1 ', supportContact: ' +1 555 0100 ', coverageNotes: 'Notes' };
  assert.deepEqual(readWarranty(values), {
    asset_id: 4, provider_name: 'Provider Inc', start_date: '2026-12-01', end_date: '2027-12-01',
    warranty_type: 'vendor', warranty_reference: 'REF-1', support_contact: '+1 555 0100', coverage_notes: 'Notes',
  });
  assert.throws(() => readWarranty({ ...values, startDate: '2027-12-02' }), /precede/u);
  assert.throws(() => readWarranty({ ...values, endDate: '2027-02-29' }), /real.*warranty end date/u);
  assert.throws(() => readWarranty({ ...values, providerName: ' ' }), /provider/u);
  assert.throws(() => readWarranty({ ...values, assetId: null }), /registered asset/u);
  assert.throws(() => readWarranty({ ...values, warrantyType: 'invalid' }), /warranty type/u);
  assert.throws(() => readWarranty({ ...values, status: 'void' }), /unsupported fields/u);
});

test('maintenance accepts append-only evidence and validates dates, claims and state boundaries', () => {
  const report = { assetId: '7', reportedByEmployeeId: '2', reportedDate: '2026-12-01',
    maintenanceType: 'repair', issueCategory: 'hardware', issueDescription: ' Intermittent power loss ' };
  assert.equal(readMaintenance(report).values.status, 'reported');
  assert.equal(readMaintenance(report).values.issue_description, 'Intermittent power loss');
  assert.deepEqual(maintenanceTransitions.reported, ['assigned', 'rejected']);
  assert.deepEqual(maintenanceTransitions.closed, []);
  assert.throws(() => readMaintenance({ ...report, ticketNumber: 'USER-1' }), /unsupported fields/u);
  assert.throws(() => readMaintenance({ ...report, status: 'assigned' }), /start as Reported/u);
  assert.throws(() => readMaintenance({ ...report, reportedByEmployeeId: null }), /reporting employee/u);
  assert.throws(() => readMaintenance({ ...report, isWarrantyClaim: true }), /asset warranty/u);
  assert.throws(() => readMaintenance({ ...report, repairCompletionDate: '2026-12-02' }), /completion requires a repair start/u);
  assert.throws(() => readMaintenance({ ...report, reportedDate: '2026-02-31' }), /real.*reported date/u);

  const edit = { ...report, status: 'in_progress', expectedStatus: 'assigned', technicianUserId: 3, repairStartDate: '2026-12-02',
    parts: [{ name: 'Power supply', quantity: 2 }], costs: [{ amount: '540.50', currency: 'usd' }] };
  assert.throws(() => readMaintenance(edit, { editing: true }), /Refresh the maintenance request/u);
  const parsed = readMaintenance({ ...edit, expectedUpdatedAt: '2026-12-01T12:00:00.123Z' }, { editing: true });
  assert.deepEqual(parsed.parts.map(part => [part.part_name, part.quantity]), [['Power supply', 2]]);
  assert.deepEqual(parsed.costs.map(cost => [cost.amount, cost.currency]), [['540.50', 'USD']]);
  assert.equal(maintenancePathId('18446744073709551615'), '18446744073709551615');
  assert.throws(() => maintenancePathId('18446744073709551616'), { status: 404, code: 'ASSET_MAINTENANCE_NOT_FOUND' });
});

test('physical verification validates observed evidence and forbids overriding registered data or the verifier', () => {
  const matched = { assetId: '7', verificationDate: '2026-12-01', observedSerialNumber: ' A  123 ', observedLocationId: '2',
    physicalCondition: 'good', result: 'matched', findings: ' Checked ', requestKey: 'c7f08b30-ae1e-43a6-85b8-b942403384d6' };
  assert.deepEqual(readVerification(matched), { ...matched, assetId: 7, observedSerialNumber: 'A  123',
    observedLocationId: 2, findings: 'Checked' });
  assert.throws(() => readVerification({ ...matched, registeredSerialNumber: 'A 123' }), /unsupported fields/u);
  assert.throws(() => readVerification({ ...matched, verifiedBy: 'Other person' }), /unsupported fields/u);
  assert.throws(() => readVerification({ ...matched, observedLocationId: '' }), /observed location/u);
  assert.throws(() => readVerification({ ...matched, observedSerialNumber: ' ' }), /observed serial number/u);
  assert.throws(() => readVerification({ ...matched, observedSerialNumber: 'A\n1' }), /control characters/u);
  assert.throws(() => readVerification({ ...matched, verificationDate: '2999-01-01' }), /future/u);
  assert.throws(() => readVerification({ ...matched, requestKey: 'retry' }), /submission identifier/u);
  assert.throws(() => readVerification({ ...matched, result: 'missing' }), /Clear the observed/u);
  assert.equal(readVerification({ ...matched, result: 'missing', observedSerialNumber: null, observedLocationId: null,
    physicalCondition: null }).result, 'missing');
});

test('database rule errors become clear conflicts', () => {
  assert.equal(translate(new AssetRuleError('ASSET_ALREADY_ASSIGNED')).status, 409);
  const duplicate = translate(Object.assign(new Error('Duplicate'), { code: 'ER_DUP_ENTRY', sqlMessage: "for key 'uq_asset_assignments_open'" }));
  assert.equal(duplicate.code, 'ASSET_ALREADY_ASSIGNED');
  assert.equal(translate(Object.assign(new Error('x'), { sqlState: '45000' })).code, 'ASSET_STATUS_RULE');
  assert.equal(translate(new AssetRuleError('ASSET_SERIAL_DUPLICATE', { assetCode: 'LTP-0001' })).message,
    'This serial number is already registered to LTP-0001.');
  assert.equal(translate(new AssetRuleError('PHYSICAL_ASSET_NOT_FOUND')).status, 404);
});

test('procurement drafts record optional invoice, tax and notes, and the total includes tax', () => {
  const line = { modelId: 3, quantity: 2, unitCost: '1000.50' };
  const plain = readProcurement({ vendorId: 1, currency: 'INR', lines: [line] });
  assert.deepEqual([plain.procurement.invoice_number, plain.procurement.invoice_date, plain.procurement.tax_amount,
    plain.procurement.total_amount, plain.procurement.notes], [null, null, '0.00', '2001.00', null]);
  const full = readProcurement({ vendorId: 1, currency: 'INR', lines: [line], invoiceNumber: ' INV-42 ',
    invoiceDate: '2026-12-01', taxAmount: '360.18', notes: 'GST 18%' });
  assert.deepEqual([full.procurement.invoice_number, full.procurement.invoice_date, full.procurement.subtotal_amount,
    full.procurement.tax_amount, full.procurement.total_amount, full.procurement.notes],
  ['INV-42', '2026-12-01', '2001.00', '360.18', '2361.18', 'GST 18%']);
  assert.throws(() => readProcurement({ vendorId: 1, currency: 'INR', lines: [line], taxAmount: '-5' }), /tax amount/u);
  assert.throws(() => readProcurement({ vendorId: 1, currency: 'INR', lines: [line], invoiceDate: '2999-01-01' }), /invoice date/u);
  const post = require('../src/modules/physical-assets/physical-asset.validation.js').readProcurementDecision('post', {});
  assert.deepEqual([post.invoiceNumber, post.invoiceDate], [null, null]);
});

test('procurement drafts accept test-style supplier invoice numbers', () => {
  const draft = { vendorId: 4, purchaseOrderNumber: 'PO-100', currency: 'INR', invoiceNumber: 'TEST-INV-001',
    lines: [{ modelId: 7, quantity: 1, unitCost: '500' }] };
  assert.equal(readProcurement(draft).procurement.invoice_number, 'TEST-INV-001');
});
