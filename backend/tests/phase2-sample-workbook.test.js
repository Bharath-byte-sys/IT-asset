'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildPlan, excelDate, planOwnership, SAMPLE_CLASS } = require('../src/scripts/phase2-sample-workbook.js');
const { applyOwnership } = require('../src/scripts/import-phase2-hardware-sample.js');

const fixture = { fixture_data_class: SAMPLE_CLASS };
function workbook(overrides = {}) {
  return {
    asset_categories: [{ ...fixture, category_ref: 'CAT-UPS', name: 'UPS', category_code: 'UPS', description: 'Battery backup',
      capitalization: false, depreciation: false, default_life_months: 0, individual_tracking: true, status: 'active' }],
    manufacturers: [{ ...fixture, manufacturer_ref: 'MFG-APC', manufacturer_name: 'APC', manufacturer_code: 'APC', website: 'https://www.apc.com', status: 'active' }],
    asset_models: [{ ...fixture, model_ref: 'MOD-UPS', category_ref: 'CAT-UPS', manufacturer_ref: 'MFG-APC', model_name: 'Back-UPS 1100',
      model_number: '1100VA', description: 'UPS', default_warranty_months: 12, status: 'active' }],
    asset_locations: [{ ...fixture, location_ref: 'LOC-IT-STORE', city: 'Chennai', site: 'Guindy', building_or_area: 'IT Store',
      room_or_floor: 'Stock Room', status: 'Active' }],
    asset_accessories: [{ ...fixture, accessory_ref: 'ACC-KBD', accessory_name: 'Keyboard', accessory_category: 'Peripheral', return_tracking: true }],
    asset_procurements: [{ ...fixture, procurement_ref: 'PROC-1', existing_vendor_name: 'Existing Vendor', po_number: 'DEMO-PO-1', invoice_reference: 'DEMO-INV-1' }],
    asset_specification_attributes: [{ ...fixture, attribute_ref: 'ATTR-UPS', attribute_name: 'Capacity (VA)' }],
    asset_specifications: [{ ...fixture, asset_fixture_ref: 'HW-1', attribute_ref: 'ATTR-UPS', value: 1100 }],
    physical_assets: [
      { ...fixture, asset_fixture_ref: 'HW-1', demo_serial_number: 'DEMO-SN-1', internal_tag: 'DEMO-HW-1', asset_name: 'Back-UPS 1100',
        model_ref: 'MOD-UPS', procurement_ref: 'PROC-1', purchase_date: 46296, purchase_cost_inr: 8500, currency: 'INR',
        expected_current_status: 'Assigned', location_ref: 'LOC-IT-STORE', employee_code_if_assigned: 'IL000001',
        cost_center_code_if_valid: 'CC-1', sample_warning: 'SAMPLE / NOT REAL COMPANY ASSET' },
    ],
    asset_assignments: [{ ...fixture, assignment_ref: 'AS-1', asset_fixture_ref: 'HW-1', existing_employee_number: 'IL000001' }],
    ...overrides,
  };
}

test('the plan registers fictional hardware as available, unowned, uncapitalized and clearly marked', () => {
  const plan = buildPlan(workbook());
  const [asset] = plan.assets;
  assert.equal(excelDate(46296), '2026-10-01');
  assert.deepEqual(plan.categories[0].input, {
    code: 'UPS', name: 'UPS', parentId: null, description: '[SAMPLE DATA] Battery backup', capitalizationApplicable: false,
    depreciationApplicable: false, defaultUsefulLifeMonths: null, trackingRequired: true, assetCodePrefix: 'UPS', status: 'active',
  });
  assert.deepEqual(plan.locations[0].input, { code: 'IT-STORE', name: 'Guindy IT Store - Stock Room', locationType: 'store', parentId: null,
    address: '[SAMPLE DATA] Guindy, Chennai. ' + SAMPLE_CLASS, status: 'active' });
  assert.equal(asset.input.status, 'available');
  assert.equal(asset.input.capitalizationStatus, 'not_capitalized');
  assert.equal(asset.input.configuration, 'Capacity (VA): 1100');
  assert.match(asset.input.notes, /^\[SAMPLE DATA\] SAMPLE \/ NOT REAL COMPANY ASSET\. Fixture HW-1/u);
  for (const key of ['employeeId', 'custodianEmployeeId', 'departmentId', 'costCenterId']) assert.equal(key in asset.input, false, key);
  assert.deepEqual(plan.statusNotes.map(note => [note.ref, note.scenario]), [['HW-1', 'Assigned']]);
  assert.ok(plan.skipped.some(entry => entry.sheet === 'asset_assignments' && /unassigned/u.test(entry.reason)));
});

test('the plan refuses rows that are not marked fictional or that use real-looking serials', () => {
  const book = workbook();
  assert.throws(() => buildPlan({ ...book, manufacturers: [{ ...book.manufacturers[0], fixture_data_class: 'COMPANY' }] }), /refusing/u);
  assert.throws(() => buildPlan({ ...book, physical_assets: [{ ...book.physical_assets[0], demo_serial_number: 'SN-REAL-1' }] }), /DEMO-/u);
  assert.throws(() => buildPlan({ ...book, physical_assets: [book.physical_assets[0], { ...book.physical_assets[0], asset_fixture_ref: 'HW-2' }] }),
    /repeats a serial/u);
  const { asset_models: _models, ...missing } = book;
  assert.throws(() => buildPlan(missing), /missing sheets: asset_models/u);
});

test('ownership comes only from the workbook asset rows and resolves to exactly one active department', async () => {
  const rows = [
    { ...fixture, asset_fixture_ref: 'HW-1', demo_serial_number: 'DEMO-1', employee_source_division: 'Power Engineering (S)',
      employee_source_department: 'Research & Development', cost_center_code_if_valid: 'CC-RD-001' },
    { ...fixture, asset_fixture_ref: 'HW-2', demo_serial_number: 'DEMO-2', employee_source_division: 'Unknown Division',
      employee_source_department: 'Research & Development' },
    { ...fixture, asset_fixture_ref: 'HW-3', demo_serial_number: 'DEMO-3' },
  ];
  const plan = planOwnership({ physical_assets: rows });
  assert.deepEqual(plan.mapped.map(item => item.assetRef), ['HW-1', 'HW-2']);
  assert.deepEqual(plan.unmapped.map(item => item.assetRef), ['HW-3']);

  const asset = (id, serialNumber, extra = {}) => ({ id, serialNumber, isSample: true, departmentId: null, name: 'x', ...extra });
  const updates = [];
  const service = {
    lookups: async () => ({
      organization: [
        { departmentId: 13, departmentName: 'Research & Development (S)', divisionName: 'Power Engineering (S)', buhName: 'BUH S' },
        { departmentId: 32, departmentName: 'Research & Development (L)', divisionName: 'Power Engineering (L)', buhName: 'BUH L' },
      ],
      costCenters: [{ id: 7, code: 'CC-RD-001', departmentId: 13 }],
    }),
    listAssets: async () => [asset(1, 'DEMO-1'), asset(2, 'DEMO-2'), asset(3, 'DEMO-3')],
    updateAsset: async (id, input) => { updates.push([id, input.departmentId, input.costCenterId]); },
  };
  const dry = await applyOwnership({ plan, service, actorUserId: 1, apply: false });
  assert.equal(dry.inserted, 1);
  assert.equal(updates.length, 0, 'A dry run writes nothing.');
  const applied = await applyOwnership({ plan, service, actorUserId: 1, apply: true });
  assert.deepEqual(updates, [['1', 13, 7]]);
  assert.equal(applied.unresolved.length, 1, 'An unmatched division is reported, never guessed.');

  service.listAssets = async () => [asset(1, 'DEMO-1', { departmentId: 13, departmentName: 'R&D (S)' }), asset(2, 'DEMO-2')];
  assert.deepEqual(await applyOwnership({ plan, service, actorUserId: 1, apply: true }).then(result => [result.inserted, result.existing]), [0, 1]);
  service.listAssets = async () => [asset(1, 'DEMO-1', { isSample: false }), asset(2, 'DEMO-2')];
  await assert.rejects(applyOwnership({ plan, service, actorUserId: 1, apply: true }), /not registered as sample hardware/);
});
