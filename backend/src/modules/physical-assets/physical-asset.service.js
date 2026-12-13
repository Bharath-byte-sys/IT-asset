'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { AssetRuleError, createPhysicalAssetRepository } = require('./physical-asset.repository.js');
const validation = require('./physical-asset.validation.js');

const conflicts = {
  ASSET_MASTER_DUPLICATE: 'That code or name is already in use.',
  ASSET_CATEGORY_CYCLE: 'A category cannot be its own parent or ancestor.',
  ASSET_CATEGORY_WRITE_CONFLICT: 'Categories changed while saving. Refresh and try again.',
  ASSET_LOCATION_CYCLE: 'A location cannot be its own parent or ancestor.',
  ASSET_MASTER_REFERENCE_INACTIVE: 'Choose an active manufacturer and category when changing a model relationship.',
  ASSET_MODEL_SPECIFICATION_RELATION: 'Choose specifications configured for this model category.',
  ASSET_MODEL_SPECIFICATIONS_IN_USE: 'This model has saved specifications, so its category cannot change.',
  ASSET_SPECIFICATION_DUPLICATE: 'A specification already uses this key in the selected category.',
  ASSET_SPECIFICATION_IDENTITY_LOCKED: 'The category and key of a specification cannot change.',
  ASSET_SPECIFICATION_DEFINITION_IN_USE: 'This specification has saved values. Keep its data type, scope, and unit.',
  ASSET_MODEL_IN_USE: 'Registered assets use this model, so its manufacturer and category cannot change.',
  ASSET_CATEGORY_INACTIVE: 'Choose an active category.',
  ASSET_MANUFACTURER_INACTIVE: 'Choose an active manufacturer.',
  ASSET_MODEL_INACTIVE: 'Choose an active model.',
  ASSET_MODEL_MISMATCH: 'The model must belong to the selected manufacturer and category.',
  ASSET_LOCATION_INACTIVE: 'Choose an active location.',
  ASSET_VENDOR_INACTIVE: 'Choose an active vendor.',
  ASSET_DEPARTMENT_INELIGIBLE: 'Choose an active department in an active division and BUH.',
  ASSET_COST_CENTER_INELIGIBLE: 'Choose an active cost center.',
  ASSET_COST_CENTER_MISMATCH: 'The cost center must belong to the selected department.',
  ASSET_CUSTODIAN_INELIGIBLE: 'Choose an active employee as custodian.',
  ASSET_SERIAL_DUPLICATE: 'This serial number is already registered.',
  ASSET_BARCODE_DUPLICATE: 'This barcode is already registered.',
  ASSET_INTERNAL_TAG_DUPLICATE: 'This internal tag is already registered.',
  ASSET_DISPOSED: 'Disposed assets are read-only.',
  ASSET_SAMPLE_MARKER_REQUIRED: 'Sample / test assets must keep the [SAMPLE DATA] note prefix and DEMO- serial number.',
  ASSET_TEST_MARKERS_IMMUTABLE: 'Test identifiers cannot be added to or changed on an existing official asset.',
  ASSET_DEPRECIATION_BASIS_LOCKED: 'This asset has a depreciation schedule or posted history. Finance must review any currency or capitalized-basis change.',
  ASSET_CUSTODY_LOCKED: 'Use Return or Transfer to change the location of an assigned asset.',
  ASSET_ALREADY_ASSIGNED: 'This asset is already assigned to an employee. Record a return first.',
  ASSET_NOT_AVAILABLE: 'Only an available asset can be assigned.',
  ASSET_EMPLOYEE_INELIGIBLE: 'Choose an active employee who has not exited.',
  ASSET_EMPLOYEE_ORGANIZATION_MISSING: 'This employee has no active Department in the employee master. Update the employee record first.',
  ASSET_ACCESSORY_INELIGIBLE: 'Choose active accessories only.',
  ASSET_NOT_ASSIGNED: 'This asset has no active assignment to return.',
  ASSET_RETURN_BEFORE_ASSIGNMENT: 'The return date cannot precede the assignment date.',
  ASSET_RETURN_ITEM_MISMATCH: 'Returned items must belong to the current assignment.',
  ASSET_RETURN_ASSIGNMENT_CHANGED: 'The asset assignment has changed. Refresh and review who currently holds the asset before recording its return.',
  ASSET_RETURN_QUANTITY_EXCEEDS_ISSUED: 'A returned quantity cannot exceed the quantity issued on the current assignment.',
  ASSET_STATUS_RULE: 'This change is not allowed for the asset’s current status.',
  ASSET_PROCUREMENT_PO_DUPLICATE: 'This vendor already has a procurement with that purchase order number.',
  ASSET_PROCUREMENT_DRAFT_LOCKED: 'Only unposted drafts without linked assets can be edited here.',
  ASSET_PROCUREMENT_INVOICE_REQUIRED: 'Enter the supplier invoice number and invoice date before posting.',
  ASSET_TEST_PROCUREMENT_LOCKED: 'This existing test purchase order is read-only. Procurement drafts do not support test classification.',
  ASSET_PROCUREMENT_DATE_REQUIRED: 'Record the purchase date on the draft before posting it.',
  ASSET_PROCUREMENT_LINES_CHANGED: 'Keep the existing purchase lines. Refresh the draft before editing again.',
  ASSET_VERIFICATION_REQUEST_CONFLICT: 'This verification submission has already been used. Open a new verification.',
  ASSET_MAINTENANCE_OPEN: 'This asset already has an open maintenance request.',
  ASSET_MAINTENANCE_WRITE_CONFLICT: 'Another change was in progress. Refresh and try again.',
  ASSET_WARRANTY_ASSET_IMMUTABLE: 'An existing warranty belongs to its original asset and cannot be moved.',
  ASSET_WARRANTY_READ_ONLY: 'Superseded and void warranties are read-only.',
};
const missing = {
  ASSET_MASTER_NOT_FOUND: 'The asset master record could not be found.',
  ASSET_MASTER_REFERENCE_NOT_FOUND: 'A selected parent, manufacturer or category could not be found.',
  PHYSICAL_ASSET_NOT_FOUND: 'The physical asset could not be found.',
  ASSET_CATEGORY_NOT_FOUND: 'The selected category could not be found.',
  ASSET_MANUFACTURER_NOT_FOUND: 'The selected manufacturer could not be found.',
  ASSET_MODEL_NOT_FOUND: 'The selected model could not be found.',
  ASSET_LOCATION_NOT_FOUND: 'The selected location could not be found.',
  ASSET_VENDOR_NOT_FOUND: 'The selected vendor could not be found.',
  ASSET_PROCUREMENT_NOT_FOUND: 'The procurement draft could not be found.',
  ASSET_WARRANTY_NOT_FOUND: 'The warranty could not be found.',
};
const duplicateIndexes = [
  ['uq_asset_spec_attributes_key', 'ASSET_SPECIFICATION_DUPLICATE'],
  ['uq_asset_stocktakes_code', 'ASSET_VERIFICATION_REQUEST_CONFLICT'],
  ['uq_maintenance_requests_open', 'ASSET_MAINTENANCE_OPEN'],
  ['uq_maintenance_requests_ticket', 'ASSET_MAINTENANCE_WRITE_CONFLICT'],
  ['uq_physical_assets_serial', 'ASSET_SERIAL_DUPLICATE'], ['uq_physical_assets_barcode', 'ASSET_BARCODE_DUPLICATE'],
  ['uq_physical_assets_internal_tag', 'ASSET_INTERNAL_TAG_DUPLICATE'], ['uq_asset_assignments_open', 'ASSET_ALREADY_ASSIGNED'],
];

function translate(error) {
  if (error instanceof AuthError) return error;
  let code = error instanceof AssetRuleError ? error.code : null;
  if (!code && error.code === 'ER_DUP_ENTRY') {
    code = duplicateIndexes.find(([index]) => String(error.sqlMessage ?? error.message).includes(index))?.[1] ?? 'ASSET_MASTER_DUPLICATE';
  }
  if (!code && (error.code === 'ER_ROW_IS_REFERENCED_2' || error.code === 'ER_ROW_IS_REFERENCED')) code = 'ASSET_MODEL_IN_USE';
  // Lifecycle and assignment triggers are the last line of defence for concurrent writes.
  if (!code && error.sqlState === '45000') code = 'ASSET_STATUS_RULE';
  if (!code && (error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_BAD_FIELD_ERROR')) {
    return new AuthError(503, 'PHYSICAL_ASSET_SCHEMA_UNAVAILABLE', 'The physical asset tables are unavailable. Run the Phase 2 migrations.');
  }
  if (code && Object.hasOwn(conflicts, code)) {
    const message = code === 'ASSET_SERIAL_DUPLICATE' && error.details?.assetCode
      ? 'This serial number is already registered to ' + error.details.assetCode + '.' : conflicts[code];
    return new AuthError(409, code, message);
  }
  if (code && Object.hasOwn(missing, code)) return new AuthError(404, code, missing[code]);
  return error;
}

async function run(operation) {
  try {
    return await operation();
  } catch (error) {
    throw translate(error);
  }
}

async function runMaintenance(operation) {
  return run(async () => {
    try {
      return await operation();
    } catch (error) {
      if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
        throw new AssetRuleError('ASSET_MAINTENANCE_WRITE_CONFLICT');
      }
      throw error;
    }
  });
}

function runCustody(operation) {
  return run(async () => {
    try {
      return await operation();
    } catch (error) {
      if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
        throw new AuthError(409, 'ASSET_CUSTODY_WRITE_CONFLICT', 'Custody or exit clearance changed concurrently. Refresh and try again.');
      }
      throw error;
    }
  });
}

function notFound(item) {
  if (!item) throw new AuthError(404, 'PHYSICAL_ASSET_NOT_FOUND', missing.PHYSICAL_ASSET_NOT_FOUND);
  return item;
}

function createPhysicalAssetService(repository = createPhysicalAssetRepository()) {
  return {
    lookups: () => run(() => repository.lookups()),
    listAssets: () => run(() => repository.listAssets()),
    records: () => run(() => repository.records()),
    procurements: () => run(() => repository.procurements()),
    verifications: () => run(() => repository.verifications()),
    createVerification: (input, context) => run(() => repository.createVerification(validation.readVerification(input), context)),
    maintenance: () => run(() => repository.maintenance()),
    getMaintenance: id => run(() => repository.getMaintenance(validation.maintenancePathId(id))),
    createMaintenance: (input, context) => runMaintenance(() => repository.createMaintenance(validation.readMaintenance(input), context)),
    updateMaintenance: (id, input, context) => runMaintenance(() => repository.updateMaintenance(
      validation.maintenancePathId(id), validation.readMaintenance(input, { editing: true }), context)),
    warranties: () => run(() => repository.warranties()),
    getWarranty: id => run(() => repository.getWarranty(validation.pathId(id, 'warranty'))),
    createWarranty: (input, context) => run(() => repository.createWarranty(validation.readWarranty(input), context)),
    updateWarranty: (id, input, context) => run(() => repository.updateWarranty(
      validation.pathId(id, 'warranty'), validation.readWarranty(input), context)),
    getAsset: id => run(async () => notFound(await repository.getAsset(validation.pathId(id, 'physical asset')))),
    createMaster(group, input, context) {
      const name = validation.readMasterGroup(group);
      return run(() => repository.createMaster(name, validation.readMaster(name, input), context));
    },
    updateMaster(group, id, input, context) {
      const name = validation.readMasterGroup(group);
      return run(() => repository.updateMaster(name, validation.pathId(id, 'asset master record'),
        validation.readMaster(name, input, { creating: false }), context));
    },
    createAsset: (input, context) => run(() =>
      repository.createAsset(validation.readAsset(input, { creating: true }), context)),
    updateAsset: (id, input, context) => run(() =>
      repository.updateAsset(validation.pathId(id, 'physical asset'), validation.readAsset(input, { creating: false }), context)),
    assignAsset: (id, input, context) => runCustody(() =>
      repository.assignAsset(validation.pathId(id, 'physical asset'), validation.readAssignment(input), context)),
    createProcurement: (input, context) => run(() => repository.createProcurement(validation.readProcurement(input), context)),
    updateProcurement: (id, input, context) => run(() => repository.updateProcurement(
      validation.pathId(id, 'procurement draft'), validation.readProcurement(input, { editing: true }), context)),
    decideProcurement: (id, action, input, context) => run(() => repository.decideProcurement(
      validation.pathId(id, 'procurement draft'), action, validation.readProcurementDecision(action, input), context)),
    returnAsset: (id, input, context) => runCustody(() =>
      repository.returnAsset(validation.pathId(id, 'physical asset'), validation.readReturn(input), context)),
  };
}

module.exports = { createPhysicalAssetService, translate };
