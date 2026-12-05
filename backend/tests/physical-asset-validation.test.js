'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { readAsset, readAssignment, readMaster, readReturn } = require('../src/modules/physical-assets/physical-asset.validation.js');
const { translate } = require('../src/modules/physical-assets/physical-asset.service.js');
const { AssetRuleError } = require('../src/modules/physical-assets/physical-asset.repository.js');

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

test('assignment, return and master inputs enforce PRD rules', () => {
  assert.throws(() => readAssignment({ employeeId: 1, assignedDate: '2026-12-02', expectedReturnDate: '2026-12-01' }), /expected return/u);
  assert.throws(() => readAssignment({ employeeId: 1, assignedDate: '2026-12-02', accessoryIds: [1, 1] }), /once/u);
  assert.deepEqual(readAssignment({ employeeId: '7', assignedDate: '2026-12-02' }).employeeId, 7);
  assert.throws(() => readReturn({ returnDate: '2026-12-02', condition: 'damaged', outcome: 'available' }), /damaged asset/u);
  assert.throws(() => readReturn({ returnDate: '2026-12-02', condition: 'good', outcome: 'assigned' }), /return outcome/u);
  assert.equal(readMaster('categories', { code: 'LAP', name: 'Laptop', assetCodePrefix: 'ab1' }).asset_code_prefix, 'AB1');
  assert.throws(() => readMaster('categories', { code: 'LAP', name: 'Laptop', assetCodePrefix: 'TOO-LONG-PREFIX' }), /prefix/u);
  assert.throws(() => readMaster('models', { name: 'X' }), /manufacturer/u);
  assert.throws(() => readMaster('manufacturers', { code: 'A', name: 'B', website: 'ftp://x' }), /website/u);
});

test('new categories derive a valid prefix and require explicit financial flags', () => {
  const details = { name: 'Fixture Category', code: 'EQ.-_01/23456789' };
  const fresh = readMaster('categories', details);
  assert.equal(fresh.asset_code_prefix, 'EQ01234567');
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
    ...update, asset_code_prefix: 'BX5', parent_category_id: null, description: null, capitalization_applicable: true,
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

test('database rule errors become clear conflicts', () => {
  assert.equal(translate(new AssetRuleError('ASSET_ALREADY_ASSIGNED')).status, 409);
  const duplicate = translate(Object.assign(new Error('Duplicate'), { code: 'ER_DUP_ENTRY', sqlMessage: "for key 'uq_asset_assignments_open'" }));
  assert.equal(duplicate.code, 'ASSET_ALREADY_ASSIGNED');
  assert.equal(translate(Object.assign(new Error('x'), { sqlState: '45000' })).code, 'ASSET_STATUS_RULE');
  assert.equal(translate(new AssetRuleError('ASSET_SERIAL_DUPLICATE', { assetCode: 'LTP-0001' })).message,
    'This serial number is already registered to LTP-0001.');
  assert.equal(translate(new AssetRuleError('PHYSICAL_ASSET_NOT_FOUND')).status, 404);
});
