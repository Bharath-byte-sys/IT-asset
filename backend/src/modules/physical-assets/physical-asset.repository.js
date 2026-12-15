'use strict';

const { getDatabase } = require('../../config/database.js');
const { PLACEHOLDER_VENDOR_CODE, placeholderVendorId } = require('../subscriptions/catalog-placeholder.js');
const { withCurrentAssetDepreciation } = require('./asset-depreciation-projection.js');
const { moneyUnits } = require('./asset-depreciation-calculation.js');
const { createVerification, readVerifications } = require('./physical-asset-verification.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { eligibleBuh, eligibleCostCenter, eligibleDepartment, eligibleDivision } = require('../organization/organization-eligibility.js');
const { createMaintenance, getMaintenance, readMaintenance, readMaintenanceTechnicians, updateMaintenance } = require('./physical-asset-maintenance.js');
const { changedAssetTestMarkers, hasSampleMarkers, invalid, isTestReference, SAMPLE_NOTE_PREFIX, utcToday, validateModelSpecification }
  = require('./physical-asset.validation.js');
const { openCustody, sameCustody, lockCustodyEmployees } = require('./physical-asset-custody.js');
const { pendingClearanceForEmployee, syncClearanceForEmployee, syncClearanceAfterReturn } = require('./employee-asset-clearance.js');
const { readAssetSpecifications, assetSpecificationView, saveAssetSpecifications } = require('./physical-asset-specifications.js');

const AUDIT_MODULE = 'physical_assets';
// The database stores the class in data_class (fixed at registration, checked against both markers). Test assignments
// inherit it, so fictional custody is never mistaken for genuine custody, exit clearance or official reporting.
const SAMPLE_CLASS = 'sample_test';
const isSampleAsset = row => row.data_class === SAMPLE_CLASS;

class AssetRuleError extends Error {
  constructor(code, details) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

const fail = (code, details) => { throw new AssetRuleError(code, details); };
const numberOrNull = value => value == null ? null : Number(value);
const moneyText = value => value == null ? null : Number(value).toFixed(2);
const isoDate = value => {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};
const isoInstant = value => {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value).replace(' ', 'T').replace(/(\.\d{3})\d*$/u, '$1') + 'Z';
};

// BUH display label, matching the Phase 1 organization directory: configured name, then the code owner's name, then the code.
function buhLabel(db, buh = 'b', reference = 'bref') {
  return db.raw(`COALESCE(NULLIF(TRIM(${buh}.buh_name), ''), NULLIF(TRIM(${reference}.full_name), ''), ${buh}.buh_code)`);
}

async function audit(trx, context, values) {
  if (context?.actorUserId == null) return;
  await writeAuditEvent(trx, { actorUserId: context.actorUserId, ipAddress: context.ipAddress, module: AUDIT_MODULE, ...values });
}

// Database triggers read these session values for status history; reset them at the start of every write.
async function statusContext(trx, reason, actorUserId) {
  await trx.raw('SET @asset_status_reason = ?, @app_user_id = ?', [reason ?? null, actorUserId ?? null]);
}

function changes(previous, next) {
  const keys = [...new Set([...Object.keys(previous ?? {}), ...Object.keys(next ?? {})])];
  const changed = keys.filter(key => JSON.stringify(previous?.[key] ?? null) !== JSON.stringify(next?.[key] ?? null));
  return {
    changed,
    previousValues: Object.fromEntries(changed.map(key => [key, previous?.[key] ?? null])),
    newValues: Object.fromEntries(changed.map(key => [key, next?.[key] ?? null])),
  };
}

// ---------- masters ----------

const masterTables = {
  categories: { table: 'asset_categories', code: 'category_code', name: 'category_name', action: 'category' },
  manufacturers: { table: 'manufacturers', code: 'manufacturer_code', name: 'manufacturer_name', action: 'manufacturer' },
  models: { table: 'asset_models', name: 'model_name', action: 'model' },
  locations: { table: 'asset_locations', code: 'location_code', name: 'location_name', action: 'location' },
  accessories: { table: 'asset_accessories', code: 'accessory_code', name: 'accessory_name', action: 'accessory' },
  'specification-attributes': { table: 'asset_specification_attributes', action: 'specification_attribute' },
};

async function readMasters(db) {
  const [categories, manufacturers, models, locations, accessories, attributes, specificationRows] = await Promise.all([
    db('asset_categories as c').leftJoin('asset_categories as p', 'p.id', 'c.parent_category_id')
      .select('c.*', 'p.category_name as parent_name',
        db.raw('(SELECT COUNT(*) FROM physical_assets a WHERE a.category_id = c.id) AS asset_count'),
        db.raw("EXISTS (SELECT 1 FROM physical_assets a WHERE a.asset_code LIKE CONCAT(c.asset_code_prefix, '-%')) AS prefix_used"))
      .orderBy('c.category_name').orderBy('c.id'),
    db('manufacturers as m').select('m.*',
      db.raw('(SELECT COUNT(*) FROM asset_models x WHERE x.manufacturer_id = m.id) AS model_count'))
      .orderBy('m.manufacturer_name').orderBy('m.id'),
    db('asset_models as x').join('manufacturers as m', 'm.id', 'x.manufacturer_id').join('asset_categories as c', 'c.id', 'x.category_id')
      .select('x.*', 'm.manufacturer_name', 'c.category_name',
        db.raw('(SELECT COUNT(*) FROM physical_assets a WHERE a.model_id = x.id) AS asset_count'))
      .orderBy('m.manufacturer_name').orderBy('x.model_name').orderBy('x.id'),
    db('asset_locations as l').leftJoin('asset_locations as p', 'p.id', 'l.parent_location_id')
      .select('l.*', 'p.location_name as parent_name').orderBy('l.location_name').orderBy('l.id'),
    db('asset_accessories').select('*').orderBy('accessory_name').orderBy('id'),
    db('asset_specification_attributes').orderBy('category_id').orderBy('sort_order').orderBy('id'),
    db('model_specifications').select('model_id', 'attribute_id', 'value_text').orderBy('attribute_id'),
  ]);
  const specificationsByModel = Map.groupBy(specificationRows, row => row.model_id);
  return {
    specificationAttributes: attributes.map(row => ({
      id: row.id, categoryId: row.category_id, key: row.attribute_key, label: row.attribute_label,
      dataType: row.data_type, unit: row.unit, appliesTo: row.applies_to, required: Boolean(row.is_required),
      sortOrder: row.sort_order, status: row.status,
    })),
    categories: categories.map(row => ({
      id: row.id, code: row.category_code, name: row.category_name, parentId: row.parent_category_id, parentName: row.parent_name ?? null,
      description: row.description, capitalizationApplicable: Boolean(row.capitalization_applicable),
      depreciationApplicable: Boolean(row.depreciation_applicable), defaultUsefulLifeMonths: row.default_useful_life_months,
      trackingRequired: Boolean(row.asset_tracking_required), assetCodePrefix: row.asset_code_prefix,
      assetCodePrefixLocked: Number(row.prefix_used) === 1, status: row.status,
      assetCount: Number(row.asset_count),
    })),
    manufacturers: manufacturers.map(row => ({
      id: row.id, code: row.manufacturer_code, name: row.manufacturer_name, website: row.website, contactEmail: row.contact_email,
      contactPhone: row.contact_phone, supportInformation: row.support_information, status: row.status, modelCount: Number(row.model_count),
    })),
    models: models.map(row => ({
      id: row.id, name: row.model_name, modelNumber: row.model_number, manufacturerId: row.manufacturer_id,
      manufacturerName: row.manufacturer_name, categoryId: row.category_id, categoryName: row.category_name,
      description: row.product_description, defaultWarrantyMonths: row.default_warranty_months, status: row.lifecycle_status,
      assetCount: Number(row.asset_count),
      specifications: (specificationsByModel.get(row.id) ?? []).map(specification => ({
        attributeId: specification.attribute_id, value: specification.value_text,
      })),
    })),
    locations: locations.map(row => ({
      id: row.id, code: row.location_code, name: row.location_name, locationType: row.location_type,
      parentId: row.parent_location_id, parentName: row.parent_name ?? null, address: row.address, status: row.status,
    })),
    accessories: accessories.map(row => ({
      id: row.id, code: row.accessory_code, name: row.accessory_name, description: row.description, status: row.status,
    })),
  };
}

async function readMasterItem(db, group, id) {
  const collection = group === 'specification-attributes' ? 'specificationAttributes' : group;
  return (await readMasters(db))[collection].find(item => item.id === id) ?? null;
}

async function checkMasterReferences(trx, group, values, id) {
  if (group === 'categories' && values.parent_category_id != null) {
    if (values.parent_category_id === id) fail('ASSET_CATEGORY_CYCLE');
    let current = values.parent_category_id;
    const visited = new Set();
    while (current != null) {
      if (current === id || visited.has(current)) fail('ASSET_CATEGORY_CYCLE');
      visited.add(current);
      const parent = await trx('asset_categories').where('id', current).first('id', 'parent_category_id', 'status');
      if (!parent) fail('ASSET_MASTER_REFERENCE_NOT_FOUND');
      current = parent.parent_category_id;
    }
  }
  if (group === 'locations' && values.parent_location_id != null) {
    let current = values.parent_location_id;
    const visited = new Set();
    while (current != null) {
      if (current === id || visited.has(current)) fail('ASSET_LOCATION_CYCLE');
      visited.add(current);
      const parent = await trx('asset_locations').where('id', current).first('id', 'parent_location_id');
      if (!parent) fail('ASSET_MASTER_REFERENCE_NOT_FOUND');
      current = parent.parent_location_id;
    }
  }
  if (group === 'specification-attributes') {
    const category = await trx('asset_categories').where('id', values.category_id).forShare().first('status');
    if (!category) fail('ASSET_CATEGORY_NOT_FOUND');
    if (id == null && category.status !== 'active') fail('ASSET_CATEGORY_INACTIVE');
  }
  if (group === 'models') {
    const [manufacturer, category] = await Promise.all([
      trx('manufacturers').where('id', values.manufacturer_id).forShare().first('id', 'status'),
      trx('asset_categories').where('id', values.category_id).forShare().first('id', 'status'),
    ]);
    if (!manufacturer || !category) fail('ASSET_MASTER_REFERENCE_NOT_FOUND');
    return { manufacturer, category };
  }
  return {};
}

function checkActiveModelReferences(references, values, previous) {
  if ((previous?.manufacturer_id !== values.manufacturer_id && references.manufacturer.status !== 'active')
    || (previous?.category_id !== values.category_id && references.category.status !== 'active')) {
    fail('ASSET_MASTER_REFERENCE_INACTIVE');
  }
}

async function saveModelSpecifications(trx, modelId, categoryId, edits, { creating = false, changingCategory = false } = {}) {
  if (!creating && !changingCategory && !edits?.length) return null;
  const saved = creating ? [] : await trx('model_specifications').where('model_id', modelId)
    .orderBy('attribute_id').forUpdate().select('attribute_id', 'value_text');
  if (changingCategory && saved.length) fail('ASSET_MODEL_SPECIFICATIONS_IN_USE');

  const attributes = await trx('asset_specification_attributes').where({ category_id: categoryId, status: 'active' })
    .whereIn('applies_to', ['model', 'both']).forShare();
  const attributesById = new Map(attributes.map(attribute => [attribute.id, attribute]));
  const before = new Map(saved.map(row => [row.attribute_id, row.value_text]));
  const after = new Map(before);
  const upserts = [];
  const removals = [];
  for (const { attributeId, value } of edits ?? []) {
    const attribute = attributesById.get(attributeId);
    if (!attribute) fail('ASSET_MODEL_SPECIFICATION_RELATION');
    if (value === (before.get(attributeId) ?? null)) continue;
    const checked = validateModelSpecification(attribute, value);
    if (checked === null) {
      after.delete(attributeId);
      removals.push(attributeId);
    } else {
      after.set(attributeId, checked);
      upserts.push({ model_id: modelId, attribute_id: attributeId, value_text: checked });
    }
  }

  const missing = attributes.find(attribute => attribute.is_required && !after.get(attribute.id)?.trim());
  if (missing) throw invalid('Enter a value for ' + missing.attribute_label + '.');
  if (upserts.length) {
    await trx('model_specifications').insert(upserts).onConflict(['model_id', 'attribute_id']).merge(['value_text']);
  }
  if (removals.length) {
    await trx('model_specifications').where('model_id', modelId).whereIn('attribute_id', removals).del();
  }
  return upserts.length || removals.length ? { before: Object.fromEntries(before), after: Object.fromEntries(after) } : null;
}

function prefixUsedByAsset(trx, prefix) {
  return trx('physical_assets').where('asset_code', 'like', prefix + '-%').first('id');
}

async function nextCategoryPrefix(trx, code) {
  const base = code.replace(/[^A-Za-z0-9]/gu, '').toUpperCase().slice(0, 10);
  let prefix = base;
  for (let number = 2; ; number += 1) {
    if (!await trx('asset_categories').where('asset_code_prefix', prefix).first('id')
        && !await prefixUsedByAsset(trx, prefix)) return prefix;
    const suffix = String(number);
    prefix = base.slice(0, 10 - suffix.length) + suffix;
  }
}

async function duplicateMaster(trx, group, values, id) {
  // The unique (category_id, attribute_key) index protects concurrent attribute creation.
  if (group === 'specification-attributes') return;
  const { table, code, name } = masterTables[group];
  const query = trx(table).whereNot('id', id ?? 0).forUpdate();
  if (group === 'models') {
    query.where('manufacturer_id', values.manufacturer_id).whereRaw('TRIM(model_name) = ?', [values.model_name]);
  } else {
    query.where(function sameIdentity() {
      this.whereRaw('TRIM(??) = ?', [code, values[code]]);
      if (group !== 'locations') this.orWhereRaw('TRIM(??) = ?', [name, values[name]]);
    });
  }
  if (await query.first('id')) fail('ASSET_MASTER_DUPLICATE');
}

// ---------- organization lookups (Phase 1 masters, read only) ----------

async function readEmployees(db, where = query => query) {
  const rows = await where(db('employees as e')
    .leftJoin('departments as d', function eligibleDepartmentJoin() {
      this.on('d.id', 'e.department_id').andOnVal('d.status', 'active').andOnNull('d.archived_at');
    })
    .leftJoin('divisions as v', function eligibleDivisionJoin() {
      this.on('v.id', 'd.division_id').andOnVal('v.status', 'active').andOnNull('v.archived_at');
    })
    .leftJoin('buh_master as b', function eligibleBuhJoin() {
      this.on('b.id', 'v.buh_id').andOnVal('b.status', 'Active').andOnNull('b.archived_at');
    })
    .leftJoin('employees as bref', 'bref.employee_code', 'b.buh_code')
    .where('e.is_active', true).whereNull('e.exit_date').whereNull('e.archived_at'))
    .select('e.id', 'e.employee_code', 'e.full_name', 'e.work_email', 'd.id as department_id', 'd.department_name',
      'v.id as division_id', 'v.division_name', 'b.id as buh_id', buhLabel(db).wrap('', ' AS buh_label'))
    .orderBy('e.full_name').orderBy('e.id');
  return rows.map(row => {
    const placed = row.department_id != null && row.division_id != null && row.buh_id != null;
    return {
      id: row.id, employeeCode: row.employee_code, fullName: row.full_name, email: row.work_email ?? null,
      departmentId: placed ? row.department_id : null, departmentName: placed ? row.department_name : null,
      divisionId: placed ? row.division_id : null, divisionName: placed ? row.division_name : null,
      buhId: placed ? row.buh_id : null, buhName: placed ? row.buh_label : null,
    };
  });
}

async function readLookups(db) {
  const [masters, employees, organization, costCenters, vendors, buhs, divisions, maintenanceTechnicians] = await Promise.all([
    readMasters(db),
    readEmployees(db),
    eligibleDepartment(db('departments as d'), 'd')
      .leftJoin('employees as bref', 'bref.employee_code', 'eligible_buh.buh_code')
      .select('d.id as department_id', 'd.department_name', 'eligible_division.id as division_id',
        'eligible_division.division_name', 'eligible_buh.id as buh_id', buhLabel(db, 'eligible_buh').wrap('', ' AS buh_label'))
      .orderBy('buh_label').orderBy('eligible_division.division_name').orderBy('d.department_name'),
    eligibleCostCenter(db('cost_centers as c'), 'c')
      .select('c.id', 'c.department_id', 'c.cost_center_code', 'c.cost_center_name').orderBy('c.cost_center_code'),
    db('vendors').whereRaw('LOWER(status) = ?', ['active']).select('id', 'vendor_name', 'vendor_code').orderBy('vendor_name').orderBy('id'),
    // Every active, non-archived BUH and Division, including any that has no eligible Department yet.
    eligibleBuh(db('buh_master as b'), 'b').leftJoin('employees as bref', 'bref.employee_code', 'b.buh_code')
      .select('b.id', buhLabel(db).wrap('', ' AS buh_label')).orderBy('buh_label').orderBy('b.id'),
    eligibleDivision(db('divisions as v'), 'v').select('v.id', 'v.division_name', 'v.buh_id').orderBy('v.division_name').orderBy('v.id'),
    readMaintenanceTechnicians(db),
  ]);
  return {
    masters, employees, maintenanceTechnicians,
    organization: organization.map(row => ({
      departmentId: row.department_id, departmentName: row.department_name, divisionId: row.division_id,
      divisionName: row.division_name, buhId: row.buh_id, buhName: row.buh_label,
    })),
    organizationUnits: {
      buhs: buhs.map(row => ({ id: row.id, name: row.buh_label })),
      divisions: divisions.map(row => ({ id: row.id, name: row.division_name, buhId: row.buh_id })),
    },
    costCenters: costCenters.map(row => ({ id: row.id, departmentId: row.department_id, code: row.cost_center_code, name: row.cost_center_name })),
    vendors: vendors.map(row => ({ id: row.id, name: row.vendor_name, code: row.vendor_code })),
  };
}

// ---------- assets ----------

function assetQuery(db) {
  const query = db('physical_assets as a')
    .join('asset_categories as c', 'c.id', 'a.category_id')
    .join('manufacturers as m', 'm.id', 'a.manufacturer_id')
    .join('asset_models as x', 'x.id', 'a.model_id')
    .leftJoin('vendors as vendor', 'vendor.id', 'a.vendor_id')
    .leftJoin('departments as d', 'd.id', 'a.department_id')
    .leftJoin('divisions as v', 'v.id', 'a.division_id')
    .leftJoin('buh_master as b', 'b.id', 'a.buh_id')
    .leftJoin('employees as bref', 'bref.employee_code', 'b.buh_code')
    .leftJoin('cost_centers as cc', 'cc.id', 'a.cost_center_id')
    .leftJoin('employees as custodian', 'custodian.id', 'a.custodian_employee_id')
    .leftJoin('asset_locations as l', 'l.id', 'a.location_id')
    .leftJoin('asset_assignments as open_assignment', 'open_assignment.open_asset_id', 'a.id')
    .select('a.*', 'c.category_name', 'm.manufacturer_name', 'x.model_name', 'x.model_number', 'vendor.vendor_name',
      'd.department_name', 'v.division_name', buhLabel(db).wrap('', ' AS buh_label'),
      'cc.cost_center_code', 'cc.cost_center_name', 'custodian.full_name as custodian_name', 'custodian.employee_code as custodian_code',
      'l.location_name', 'open_assignment.id as assignment_id', 'open_assignment.employee_id as assignment_employee_id',
      'open_assignment.employee_code_snapshot as assignment_employee_code', 'open_assignment.employee_name_snapshot as assignment_employee_name',
      'open_assignment.assigned_at as assignment_assigned_at', 'open_assignment.expected_return_date as assignment_expected_return',
      'open_assignment.assignment_type as assignment_type', 'open_assignment.data_class as assignment_data_class', 'open_assignment.department_name as assignment_department_name',
      'open_assignment.division_name as assignment_division_name', 'open_assignment.buh_label as assignment_buh_label',
      // Prefer the latest coverage that has started, then the earliest future expiry.
      db('asset_warranties as w').select('w.end_date').where('w.asset_id', db.ref('a.id')).andWhere('w.status', 'active')
        .orderByRaw('w.start_date > UTC_DATE() ASC')
        .orderByRaw('CASE WHEN w.start_date <= UTC_DATE() THEN w.end_date END DESC')
        .orderBy('w.end_date').limit(1).as('warranty_end'));
  return withCurrentAssetDepreciation(db, query);
}

function assetView(row, specifications) {
  return {
    id: row.id, assetCode: row.asset_code, name: row.asset_name,
    categoryId: row.category_id, categoryName: row.category_name,
    manufacturerId: row.manufacturer_id, manufacturerName: row.manufacturer_name,
    modelId: row.model_id, modelName: row.model_name, modelNumber: row.model_number,
    serialNumber: row.serial_number, serviceTag: row.service_tag, internalTag: row.internal_tag_number, barcode: row.barcode_value,
    description: row.description, macAddress: row.mac_address, ipAddress: row.ip_address, configuration: row.configuration,
    specifications: assetSpecificationView(specifications),
    vendorId: row.vendor_id, vendorName: row.vendor_name ?? null, purchaseOrderNumber: row.purchase_order_number,
    invoiceNumber: row.invoice_number, purchaseDate: isoDate(row.purchase_date), currency: row.currency,
    warrantyEndDate: isoDate(row.warranty_end),
    purchaseCost: moneyText(row.purchase_cost), capitalizedCost: moneyText(row.capitalized_cost),
    netBookValue: row.net_book_value ?? null, accumulatedDepreciation: row.accumulated_depreciation ?? null,
    buhId: row.buh_id, buhName: row.buh_label ?? null, divisionId: row.division_id, divisionName: row.division_name ?? null,
    departmentId: row.department_id, departmentName: row.department_name ?? null,
    costCenterId: row.cost_center_id, costCenterCode: row.cost_center_code ?? null, costCenterName: row.cost_center_name ?? null,
    custodianEmployeeId: row.custodian_employee_id, custodianName: row.custodian_name ?? null, custodianCode: row.custodian_code ?? null,
    locationId: row.location_id, locationName: row.location_name ?? null,
    status: row.status, condition: row.asset_condition, capitalizationStatus: row.capitalization_status,
    depreciationMethod: row.depreciation_method, usefulLifeMonths: row.useful_life_months, residualValue: moneyText(row.residual_value),
    disposalDate: isoDate(row.disposal_date), notes: row.notes, isSample: isSampleAsset(row),
    assignment: row.assignment_id == null ? null : {
      id: Number(row.assignment_id), employeeId: row.assignment_employee_id, employeeCode: row.assignment_employee_code,
      employeeName: row.assignment_employee_name, assignedAt: isoInstant(row.assignment_assigned_at),
      expectedReturnDate: isoDate(row.assignment_expected_return), assignmentType: row.assignment_type,
      isTest: row.assignment_data_class === SAMPLE_CLASS,
      // The employee's organization as snapshotted at assignment, distinct from the asset's owning organization above.
      departmentName: row.assignment_department_name ?? null, divisionName: row.assignment_division_name ?? null,
      buhName: row.assignment_buh_label ?? null,
    },
    createdAt: isoInstant(row.created_at), updatedAt: isoInstant(row.updated_at),
  };
}

async function readAsset(db, id) {
  const row = await assetQuery(db).where('a.id', id).first();
  return row ? assetView(row, await readAssetSpecifications(db, id)) : null;
}

async function readAssetHistory(db, id) {
  const [statusHistory, records, maintenance, stocktake] = await Promise.all([
    db('asset_status_history as h').leftJoin('users as u', 'u.id', 'h.actor_user_id').leftJoin('employees as e', 'e.id', 'u.employee_id')
      .where('h.asset_id', id).select('h.id', 'h.from_status', 'h.to_status', 'h.reason', 'h.changed_at', 'e.full_name as actor_name')
      .orderBy('h.changed_at', 'desc').orderBy('h.id', 'desc'),
    readRecords(db, id),
    readMaintenance(db, { assetId: id }),
    readVerifications(db, { assetId: id }),
  ]);
  return {
    statusHistory: statusHistory.map(row => ({ id: Number(row.id), fromStatus: row.from_status, toStatus: row.to_status,
      reason: row.reason, changedAt: isoInstant(row.changed_at), actorName: row.actor_name ?? null })),
    ...records, maintenance, stocktake,
  };
}

async function readRecords(db, assetId) {
  const scoped = query => assetId == null ? query : query.where('t.asset_id', assetId);
  const [assignments, items, returns, returnItems] = await Promise.all([
    scoped(db('asset_assignments as t').join('physical_assets as a', 'a.id', 't.asset_id')
      .leftJoin('users as u', 'u.id', 't.assigned_by_user_id').leftJoin('employees as by_employee', 'by_employee.id', 'u.employee_id'))
      .select('t.*', 'a.asset_code', 'a.asset_name', 'a.serial_number', 'by_employee.full_name as assigned_by_name')
      .orderBy('t.assigned_at', 'desc').orderBy('t.id', 'desc'),
    scoped(db('asset_assignment_items as i').join('asset_assignments as t', 't.id', 'i.assignment_id')
      .leftJoin('asset_accessories as acc', 'acc.id', 'i.accessory_id').leftJoin('physical_assets as linked', 'linked.id', 'i.linked_asset_id'))
      .select('i.id', 'i.assignment_id', 'i.accessory_id', 'i.quantity', 'acc.accessory_name', 'linked.asset_name as linked_asset_name')
      .orderBy('i.id'),
    scoped(db('asset_returns as t').join('physical_assets as a', 'a.id', 't.asset_id')
      .join('asset_assignments as assignment', 'assignment.id', 't.assignment_id')
      .leftJoin('users as u', 'u.id', 't.received_by_user_id').leftJoin('employees as receiver', 'receiver.id', 'u.employee_id'))
      .select('t.*', 'a.asset_code', 'a.asset_name', 'a.serial_number', 'assignment.employee_code_snapshot',
        'assignment.employee_name_snapshot', 'assignment.data_class as assignment_data_class', 'receiver.full_name as received_by_name')
      .orderBy('t.return_date', 'desc').orderBy('t.id', 'desc'),
    scoped(db('asset_return_items as ri').join('asset_returns as t', 't.id', 'ri.return_id')
      .join('asset_assignment_items as i', 'i.id', 'ri.assignment_item_id').leftJoin('asset_accessories as acc', 'acc.id', 'i.accessory_id')
      .leftJoin('physical_assets as linked', 'linked.id', 'i.linked_asset_id'))
      .select('ri.return_id', 'ri.assignment_item_id', 'ri.quantity_returned', 'ri.quantity_missing', 'acc.accessory_name',
        'linked.asset_name as linked_asset_name').orderBy('ri.id'),
  ]);
  const itemsByAssignment = Map.groupBy(items, item => String(item.assignment_id));
  const itemsByReturn = Map.groupBy(returnItems, item => String(item.return_id));
  return {
    assignments: assignments.map(row => ({
      id: Number(row.id), assetId: row.asset_id, assetCode: row.asset_code, assetName: row.asset_name, serialNumber: row.serial_number,
      employeeId: row.employee_id, employeeCode: row.employee_code_snapshot, employeeName: row.employee_name_snapshot,
      buhId: row.buh_id, buhName: row.buh_label, divisionId: row.division_id, divisionName: row.division_name,
      departmentId: row.department_id, departmentName: row.department_name,
      assignedAt: isoInstant(row.assigned_at), expectedReturnDate: isoDate(row.expected_return_date), endedAt: isoInstant(row.ended_at),
      assignmentType: row.assignment_type, condition: row.condition_at_handover, remarks: row.handover_remarks,
      acknowledgedAt: isoInstant(row.acknowledged_at), status: row.status, assignedByName: row.assigned_by_name ?? null,
      isTest: row.data_class === SAMPLE_CLASS,
      items: (itemsByAssignment.get(String(row.id)) ?? []).map(item => ({
        id: Number(item.id), accessoryId: item.accessory_id, name: item.accessory_name ?? item.linked_asset_name, quantity: item.quantity,
      })),
    })),
    returns: returns.map(row => {
      const lines = itemsByReturn.get(String(row.id)) ?? [];
      return {
        id: Number(row.id), assignmentId: Number(row.assignment_id), assetId: row.asset_id, assetCode: row.asset_code,
        assetName: row.asset_name, serialNumber: row.serial_number, employeeId: row.employee_id,
        employeeCode: row.employee_code_snapshot, employeeName: row.employee_name_snapshot, returnDate: isoDate(row.return_date),
        condition: row.physical_condition, outcome: row.outcome_status, damageDetails: row.damage_details,
        inspectionRemarks: row.inspection_remarks, returnStatus: row.return_status, receivedByName: row.received_by_name ?? null,
        recordedAt: isoInstant(row.recorded_at), isTest: row.assignment_data_class === SAMPLE_CLASS,
        accessoriesReturned: lines.filter(line => line.quantity_returned > 0).map(line => line.accessory_name),
        missingAccessories: lines.filter(line => line.quantity_missing > 0).map(line => line.accessory_name),
        accessoryResults: lines.map(line => ({
          assignmentItemId: Number(line.assignment_item_id), name: line.accessory_name ?? line.linked_asset_name,
          quantityReturned: Number(line.quantity_returned), quantityMissing: Number(line.quantity_missing),
        })),
      };
    }),
  };
}

async function nextAssetCode(trx, prefix) {
  await trx('asset_code_sequences').insert({ prefix, last_number: 0 }).onConflict('prefix').ignore();
  const sequence = await trx('asset_code_sequences').where({ prefix }).forUpdate().first('last_number');
  let number = sequence.last_number;
  let code;
  do {
    number += 1;
    code = prefix + '-' + String(number).padStart(4, '0');
  } while (await trx('physical_assets').where('asset_code', code).first('id'));
  await trx('asset_code_sequences').where({ prefix }).update({ last_number: number });
  return code;
}

// Validates every reference a registration or edit uses. Saved references may stay as they are even if
// their masters later became inactive; new or changed references must be active.
async function checkAssetReferences(trx, values, previous) {
  const changed = key => !previous || previous[key] !== values[key];
  const [category, manufacturer, model] = await Promise.all([
    trx('asset_categories').where('id', values.category_id).forShare().first('id', 'status', 'asset_code_prefix'),
    trx('manufacturers').where('id', values.manufacturer_id).forShare().first('id', 'status'),
    trx('asset_models').where('id', values.model_id).forShare().first('id', 'lifecycle_status', 'manufacturer_id', 'category_id'),
  ]);
  if (!category) fail('ASSET_CATEGORY_NOT_FOUND');
  if (!manufacturer) fail('ASSET_MANUFACTURER_NOT_FOUND');
  if (!model) fail('ASSET_MODEL_NOT_FOUND');
  if (changed('category_id') && category.status !== 'active') fail('ASSET_CATEGORY_INACTIVE');
  if (changed('manufacturer_id') && manufacturer.status !== 'active') fail('ASSET_MANUFACTURER_INACTIVE');
  if (changed('model_id') && model.lifecycle_status !== 'active') fail('ASSET_MODEL_INACTIVE');
  if (model.manufacturer_id !== values.manufacturer_id || model.category_id !== values.category_id) fail('ASSET_MODEL_MISMATCH');

  if (values.location_id != null) {
    const location = await trx('asset_locations').where('id', values.location_id).forShare().first('id', 'status');
    if (!location) fail('ASSET_LOCATION_NOT_FOUND');
    if (changed('location_id') && location.status !== 'active') fail('ASSET_LOCATION_INACTIVE');
  }
  if (values.vendor_id != null && changed('vendor_id')) {
    const vendor = await trx('vendors').where('id', values.vendor_id).forShare().first('id', 'status');
    if (!vendor) fail('ASSET_VENDOR_NOT_FOUND');
    if (String(vendor.status).toLowerCase() !== 'active') fail('ASSET_VENDOR_INACTIVE');
  }
  if (values.department_id != null && changed('department_id')) {
    const department = await eligibleDepartment(trx('departments as d').where('d.id', values.department_id), 'd').forShare().first('d.id');
    if (!department) fail('ASSET_DEPARTMENT_INELIGIBLE');
  }
  if (values.cost_center_id != null && (changed('cost_center_id') || changed('department_id'))) {
    const center = await eligibleCostCenter(trx('cost_centers as c').where('c.id', values.cost_center_id), 'c')
      .forShare().first('c.id', 'c.department_id');
    if (!center) fail('ASSET_COST_CENTER_INELIGIBLE');
    if (center.department_id !== values.department_id) fail('ASSET_COST_CENTER_MISMATCH');
  }
  if (values.custodian_employee_id != null && changed('custodian_employee_id')) {
    const employee = await trx('employees').where({ id: values.custodian_employee_id, is_active: true })
      .whereNull('exit_date').whereNull('archived_at').forShare().first('id');
    if (!employee) fail('ASSET_CUSTODIAN_INELIGIBLE');
  }
  return { category };
}

async function checkSerial(trx, serial, id) {
  const duplicate = await trx('physical_assets').whereRaw('UPPER(TRIM(serial_number)) = UPPER(?)', [serial])
    .whereNot('id', id ?? 0).forUpdate().first('asset_code');
  if (duplicate) fail('ASSET_SERIAL_DUPLICATE', { assetCode: duplicate.asset_code });
}

const auditedAssetKeys = ['asset_name', 'category_id', 'manufacturer_id', 'model_id', 'serial_number', 'service_tag', 'internal_tag_number',
  'barcode_value', 'vendor_id', 'purchase_order_number', 'invoice_number', 'purchase_date', 'currency', 'purchase_cost',
  'department_id', 'cost_center_id', 'custodian_employee_id', 'location_id', 'status', 'asset_condition', 'capitalization_status',
  'depreciation_method', 'useful_life_months', 'residual_value'];
const assetSnapshot = row => Object.fromEntries(auditedAssetKeys.map(key => {
  const value = row?.[key];
  if (value instanceof Date) return [key, isoDate(value)];
  if (['purchase_cost', 'residual_value'].includes(key) && value != null) return [key, Number(value).toFixed(2)];
  return [key, value ?? null];
}));

async function assignWithin(trx, id, input, context) {
  await lockCustodyEmployees(trx, input.employeeId);
  await statusContext(trx, null, context.actorUserId);
  const asset = await trx('physical_assets').where('id', id).forUpdate()
    .first('id', 'asset_code', 'status', 'location_id', 'data_class');
  if (!asset) fail('PHYSICAL_ASSET_NOT_FOUND');
  if (await trx('asset_assignments').where('open_asset_id', id).forUpdate().first('id')) fail('ASSET_ALREADY_ASSIGNED');
  if (asset.status !== 'available') fail('ASSET_NOT_AVAILABLE', { status: asset.status });
  const [employee] = await readEmployees(trx, query => query.where('e.id', input.employeeId).forShare());
  if (!employee) fail('ASSET_EMPLOYEE_INELIGIBLE');
  if (employee.departmentId == null) fail('ASSET_EMPLOYEE_ORGANIZATION_MISSING');
  if (input.accessoryIds.length) {
    const active = await trx('asset_accessories').whereIn('id', input.accessoryIds).where('status', 'active').forShare().pluck('id');
    if (active.length !== input.accessoryIds.length) fail('ASSET_ACCESSORY_INELIGIBLE');
  }
  const now = trx.raw('UTC_TIMESTAMP(3)');
  const assignedAt = input.assignedDate >= utcToday() ? now : input.assignedDate + ' 00:00:00.000';
  let assignmentId;
  try {
    [assignmentId] = await trx('asset_assignments').insert({
      asset_id: id, employee_id: employee.id, assignment_type: input.assignmentType, assigned_at: assignedAt,
      expected_return_date: input.expectedReturnDate, status: 'active', condition_at_handover: input.condition,
      handover_remarks: input.remarks, acknowledged_at: input.acknowledged ? now : null,
      acknowledgement_method: input.acknowledged ? 'digital' : null, location_id: asset.location_id,
      assigned_by_user_id: context.actorUserId,
    });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') fail('ASSET_ALREADY_ASSIGNED');
    throw error;
  }
  if (input.accessoryIds.length) {
    await trx('asset_assignment_items').insert(input.accessoryIds.map(accessoryId => ({
      assignment_id: assignmentId, item_type: 'accessory', accessory_id: accessoryId, quantity: 1,
      condition_at_handover: input.condition,
    })));
  }
  const testAssignment = isSampleAsset(asset);
  await statusContext(trx, (testAssignment ? 'TEST assignment (sample hardware, not genuine custody) to ' : 'Assigned to ')
    + (employee.employeeCode ?? 'employee ' + employee.id), context.actorUserId);
  await trx('physical_assets').where('id', id).update({
    // Ownership fields are deliberately untouched: the employee's organization is snapshotted on the assignment row.
    status: 'assigned', asset_condition: input.condition, updated_by: context.actorUserId,
  });
  await statusContext(trx, null, null);
  if (!testAssignment) await syncClearanceForEmployee(trx, employee.id, context);
  await audit(trx, context, { action: 'asset_assigned', recordId: id, newValues: {
    assignment_id: Number(assignmentId), asset_code: asset.asset_code, employee_id: employee.id, employee_code: employee.employeeCode,
    department_id: employee.departmentId, division_id: employee.divisionId, buh_id: employee.buhId,
    assignment_type: input.assignmentType, accessory_ids: input.accessoryIds, data_class: asset.data_class,
  } });
  return { asset: await readAsset(trx, id), assignmentId: Number(assignmentId) };
}


// Procurement drafts and their purchase lines (asset_procurements, asset_purchase_lines).
async function readProcurements(db, id) {
  const scoped = query => id == null ? query : query.where('p.id', id);
  const [procurements, lines] = await Promise.all([
    scoped(db('asset_procurements as p').join('vendors as v', 'v.id', 'p.vendor_id')
      .leftJoin('users as u', 'u.id', 'p.created_by').leftJoin('employees as creator', 'creator.id', 'u.employee_id'))
      .select('p.*', 'v.vendor_name', 'creator.full_name as created_by_name')
      .orderBy('p.purchase_date', 'desc').orderBy('p.id', 'desc'),
    scoped(db('asset_purchase_lines as l').join('asset_procurements as p', 'p.id', 'l.procurement_id')
      .join('asset_categories as c', 'c.id', 'l.category_id')
      .leftJoin('asset_models as m', 'm.id', 'l.model_id').leftJoin('manufacturers as mf', 'mf.id', 'm.manufacturer_id'))
      .select('l.*', 'c.category_name', 'm.model_name', 'm.model_number', 'mf.manufacturer_name')
      .orderBy('l.procurement_id').orderBy('l.line_number'),
  ]);
  const linesByProcurement = Map.groupBy(lines, line => String(line.procurement_id));
  return procurements.map(row => ({
    id: Number(row.id), reference: row.procurement_reference, vendorId: row.vendor_id, vendorName: row.vendor_name,
    purchaseOrderNumber: row.purchase_order_number, invoiceNumber: row.invoice_number, invoiceDate: isoDate(row.invoice_date),
    notes: row.notes ?? null, purchaseDate: isoDate(row.purchase_date),
    currency: row.currency, subtotalAmount: procurementMoneyText(row.subtotal_amount), taxAmount: procurementMoneyText(row.tax_amount),
    totalAmount: procurementMoneyText(row.total_amount), status: row.status, createdByName: row.created_by_name ?? null,
    createdAt: isoInstant(row.created_at),
    lines: (linesByProcurement.get(String(row.id)) ?? []).map(line => ({
      id: Number(line.id), lineNumber: line.line_number, categoryId: line.category_id, categoryName: line.category_name,
      modelId: line.model_id, modelName: line.model_name ?? null, modelNumber: line.model_number ?? null,
      manufacturerName: line.manufacturer_name ?? null, description: line.description, quantity: line.quantity,
      unitCost: procurementMoneyText(line.unit_cost), lineTotal: procurementMoneyText(line.line_total),
    })),
  }));
}

const procurementReference = id => 'PROC-' + String(id).padStart(6, '0');
const procurementMoneyText = value => typeof value === 'string' ? value : moneyText(value);

// A draft saved without a vendor uses the shared "Not specified" placeholder (the database needs a vendor).
async function withProcurementVendor(trx, procurement) {
  if (procurement.vendor_id != null) return procurement;
  return { ...procurement, vendor_id: await placeholderVendorId(trx) };
}

async function lockProcurementVendor(trx, vendorId) {
  // Keep the vendor locked through save so two drafts cannot claim the same nonblank PO.
  const vendor = await trx('vendors').where('id', vendorId).forUpdate().first('id', 'status', 'vendor_code');
  if (!vendor) fail('ASSET_VENDOR_NOT_FOUND');
  if (String(vendor.status).toLowerCase() !== 'active') fail('ASSET_VENDOR_INACTIVE');
  return { unspecified: vendor.vendor_code === PLACEHOLDER_VENDOR_CODE };
}

async function savedProcurementLines(trx, procurement, lines, excludedId, vendor) {
  // Purchase order numbers are unique per vendor; drafts without a vendor are not compared with each other.
  if (procurement.purchase_order_number !== null && !vendor?.unspecified) {
    const sameOrder = trx('asset_procurements').where('vendor_id', procurement.vendor_id)
      .whereRaw('TRIM(purchase_order_number) = ?', [procurement.purchase_order_number]).whereNot('status', 'cancelled');
    if (excludedId != null) sameOrder.whereNot('id', excludedId);
    if (await sameOrder.first('id')) fail('ASSET_PROCUREMENT_PO_DUPLICATE');
  }
  const modelIds = [...new Set(lines.map(line => line.model_id))];
  const models = await trx('asset_models').whereIn('id', modelIds).forShare().select('id', 'category_id', 'lifecycle_status');
  const byId = new Map(models.map(model => [model.id, model]));
  for (const modelId of modelIds) {
    const model = byId.get(modelId);
    if (!model) fail('ASSET_MODEL_NOT_FOUND');
    if (model.lifecycle_status !== 'active') fail('ASSET_MODEL_INACTIVE');
  }
  return lines.map(line => ({ ...line, category_id: byId.get(line.model_id).category_id }));
}

function procurementSnapshot(saved) {
  return {
    procurement_reference: saved.reference, vendor_id: saved.vendorId, purchase_order_number: saved.purchaseOrderNumber,
    purchase_date: saved.purchaseDate, currency: saved.currency, invoice_number: saved.invoiceNumber,
    invoice_date: saved.invoiceDate, tax_amount: saved.taxAmount, total_amount: saved.totalAmount, notes: saved.notes,
    lines: saved.lines.map(line => ({ model_id: line.modelId, category_id: line.categoryId, quantity: line.quantity,
      unit_cost: line.unitCost, line_total: line.lineTotal })),
  };
}

async function lockEditableProcurement(trx, id, lines) {
  const current = await trx('asset_procurements').where({ id }).forUpdate().first();
  if (!current) fail('ASSET_PROCUREMENT_NOT_FOUND');
  if (isTestReference(current.purchase_order_number)) fail('ASSET_TEST_PROCUREMENT_LOCKED');
  // Invoice, tax, notes and supporting documents are part of the draft; posting or linked assets lock it.
  if (current.status !== 'draft' || current.posted_at != null || current.purchased_by_user_id != null) fail('ASSET_PROCUREMENT_DRAFT_LOCKED');

  const existing = await trx('asset_purchase_lines').where('procurement_id', id).forUpdate().select('id', 'tax_amount');
  if (existing.some(line => Number(line.tax_amount) !== 0)
      || await trx('physical_assets').where('procurement_id', id).first('id')) fail('ASSET_PROCUREMENT_DRAFT_LOCKED');
  const ids = new Set(existing.map(line => Number(line.id)));
  if (ids.size !== lines.length || lines.some(line => !ids.has(line.id))) fail('ASSET_PROCUREMENT_LINES_CHANGED');
}

async function readWarranties(db, id) {
  const query = db('asset_warranties as w').join('physical_assets as a', 'a.id', 'w.asset_id')
    .select('w.*', 'a.asset_code', 'a.asset_name', 'a.data_class')
    .orderBy('w.end_date', 'desc').orderBy('w.id', 'desc');
  if (id != null) query.where('w.id', id);
  return (await query).map(row => ({
    id: Number(row.id), assetId: Number(row.asset_id), assetCode: row.asset_code, assetName: row.asset_name,
    isSample: isSampleAsset(row), providerName: row.provider_name, providerVendorId: row.provider_vendor_id,
    startDate: isoDate(row.start_date), endDate: isoDate(row.end_date), warrantyType: row.warranty_type,
    warrantyReference: row.warranty_reference, supportContact: row.support_contact, coverageNotes: row.coverage_notes,
    status: row.status, createdAt: isoInstant(row.created_at), updatedAt: isoInstant(row.updated_at),
  }));
}

function warrantyMetadata(row) {
  return {
    asset_id: Number(row.asset_id), provider_name: row.provider_name,
    start_date: isoDate(row.start_date), end_date: isoDate(row.end_date), warranty_type: row.warranty_type,
    warranty_reference: row.warranty_reference, support_contact: row.support_contact, coverage_notes: row.coverage_notes,
  };
}

function createPhysicalAssetRepository(database = getDatabase) {
  const read = work => database().transaction(work, { readOnly: true });
  const write = work => database().transaction(work);

  async function writeMaster(group, work) {
    if (group !== 'categories') return write(work);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await database().transaction(async trx => {
          // The ordered range lock serializes prefix and ancestry checks, including inserts.
          // Asset registration holds a shared lock on its category before reading the prefix.
          await trx('asset_categories').select('id').orderBy('id').forUpdate();
          return work(trx);
        }, { isolationLevel: 'repeatable read' });
      } catch (error) {
        if (error.code === 'ER_LOCK_DEADLOCK' && attempt === 0) continue;
        if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) fail('ASSET_CATEGORY_WRITE_CONFLICT');
        throw error;
      }
    }
  }

  return {
    lookups: () => read(readLookups),
    masters: () => read(readMasters),
    records: () => read(async trx => ({
      ...await readRecords(trx), procurements: await readProcurements(trx), warranties: await readWarranties(trx),
      maintenance: await readMaintenance(trx), stocktake: await readVerifications(trx),
    })),
    verifications: () => read(readVerifications),
    createVerification: (input, context) => write(trx => createVerification(trx, input, context)),
    maintenance: () => read(readMaintenance),
    getMaintenance: id => read(trx => getMaintenance(trx, id)),
    createMaintenance: (input, context) => write(trx => createMaintenance(trx, input, context)),
    updateMaintenance: (id, input, context) => write(trx => updateMaintenance(trx, id, input, context)),
    procurements: () => read(trx => readProcurements(trx)),
    warranties: () => read(trx => readWarranties(trx)),
    getWarranty: id => read(async trx => {
      const [item] = await readWarranties(trx, id);
      if (!item) fail('ASSET_WARRANTY_NOT_FOUND');
      return item;
    }),

    createWarranty(values, context) {
      return write(async trx => {
        // Lock the asset so simultaneous repeats see the same active, exact warranty.
        const asset = await trx('physical_assets').where('id', values.asset_id).forUpdate().first('id');
        if (!asset) fail('PHYSICAL_ASSET_NOT_FOUND');
        const candidates = await trx('asset_warranties').where({
          asset_id: values.asset_id, start_date: values.start_date, end_date: values.end_date,
          warranty_type: values.warranty_type, status: 'active',
        }).whereNull('provider_vendor_id').orderBy('id');
        const existing = candidates.find(candidate => !changes(warrantyMetadata(candidate), values).changed.length);
        if (existing) return (await readWarranties(trx, existing.id))[0];
        const [id] = await trx('asset_warranties').insert({ ...values, status: 'active', created_by: context.actorUserId });
        await audit(trx, context, { action: 'asset_warranty_created', recordId: id, newValues: { ...values, status: 'active' } });
        return (await readWarranties(trx, id))[0];
      });
    },

    updateWarranty(id, { asset_id: assetId, ...values }, context) {
      return write(async trx => {
        const previous = await trx('asset_warranties').where({ id }).forUpdate().first();
        if (!previous) fail('ASSET_WARRANTY_NOT_FOUND');
        if (Number(previous.asset_id) !== assetId) fail('ASSET_WARRANTY_ASSET_IMMUTABLE');
        if (previous.status !== 'active') fail('ASSET_WARRANTY_READ_ONLY');
        const diff = changes(warrantyMetadata(previous), { ...values, asset_id: assetId });
        if (diff.changed.length) {
          await trx('asset_warranties').where({ id }).update(values);
          await audit(trx, context, { action: 'asset_warranty_updated', recordId: id,
            previousValues: diff.previousValues, newValues: diff.newValues });
        }
        return (await readWarranties(trx, id))[0];
      });
    },

    createProcurement({ procurement: input, lines }, context) {
      return write(async trx => {
        const procurement = await withProcurementVendor(trx, input);
        const vendor = await lockProcurementVendor(trx, procurement.vendor_id);
        const items = await savedProcurementLines(trx, procurement, lines, undefined, vendor);
        const [id] = await trx('asset_procurements').insert({ ...procurement, status: 'draft', created_by: context.actorUserId });
        await trx('asset_procurements').where({ id }).update({ procurement_reference: procurementReference(id) });
        await trx('asset_purchase_lines').insert(items.map(line => ({ ...line, procurement_id: id })));
        const [saved] = await readProcurements(trx, id);
        await audit(trx, context, { action: 'procurement_draft_created', recordId: id, newValues: procurementSnapshot(saved) });
        return saved;
      });
    },

    // Posting records the supplier invoice and closes the draft (status 'posted' is immutable afterwards);
    // cancelling withdraws an unposted draft. Both keep the record and its audit history (Phase 2 PRD §5.5 Section C).
    decideProcurement(id, action, input, context) {
      return write(async trx => {
        const current = await trx('asset_procurements').where({ id }).forUpdate().first();
        if (!current) fail('ASSET_PROCUREMENT_NOT_FOUND');
        if (current.status !== 'draft' || current.posted_at != null) fail('ASSET_PROCUREMENT_DRAFT_LOCKED');
        const [before] = await readProcurements(trx, id);
        if (action === 'post') {
          if (isTestReference(current.purchase_order_number)) fail('ASSET_TEST_PROCUREMENT_LOCKED');
          if (current.purchase_date == null) fail('ASSET_PROCUREMENT_DATE_REQUIRED');
          await lockProcurementVendor(trx, current.vendor_id);
          // Verification confirms the invoice recorded on the draft unless a new one is entered here.
          const invoiceNumber = input.invoiceNumber ?? current.invoice_number;
          const invoiceDate = input.invoiceDate ?? isoDate(current.invoice_date);
          if (!invoiceNumber || !invoiceDate) fail('ASSET_PROCUREMENT_INVOICE_REQUIRED');
          await trx('asset_procurements').where({ id }).update({ status: 'posted', posted_at: trx.raw('UTC_TIMESTAMP(3)'),
            invoice_number: invoiceNumber, invoice_date: invoiceDate, purchased_by_user_id: context.actorUserId,
            ...(input.notes != null && { notes: input.notes }) });
        } else {
          await trx('asset_procurements').where({ id }).update({ status: 'cancelled',
            notes: [current.notes, 'Cancelled: ' + input.reason].filter(Boolean).join('\n') });
        }
        const [saved] = await readProcurements(trx, id);
        await audit(trx, context, { action: action === 'post' ? 'procurement_posted' : 'procurement_cancelled', recordId: id,
          previousValues: { status: before.status }, newValues: { status: saved.status, invoiceNumber: saved.invoiceNumber,
            ...(input.reason && { reason: input.reason }) } });
        return saved;
      });
    },

    updateProcurement(id, { procurement: input, lines }, context) {
      return write(async trx => {
        const procurement = await withProcurementVendor(trx, input);
        const vendor = await lockProcurementVendor(trx, procurement.vendor_id);
        await lockEditableProcurement(trx, id, lines);
        const items = await savedProcurementLines(trx, procurement, lines, id, vendor);
        const [before] = await readProcurements(trx, id);
        await trx('asset_procurements').where({ id }).update(procurement);
        for (const { id: lineId, ...values } of items) {
          await trx('asset_purchase_lines').where({ id: lineId, procurement_id: id }).update(values);
        }
        const [saved] = await readProcurements(trx, id);
        const diff = changes(procurementSnapshot(before), procurementSnapshot(saved));
        if (diff.changed.length) {
          await audit(trx, context, { action: 'procurement_draft_updated', recordId: id,
            previousValues: diff.previousValues, newValues: diff.newValues });
        }
        return saved;
      });
    },

    listAssets: () => read(async trx => {
      const [assets, specifications] = await Promise.all([assetQuery(trx).orderBy('a.asset_code'), readAssetSpecifications(trx)]);
      const byAsset = Map.groupBy(specifications, item => item.asset_id);
      return assets.map(asset => assetView(asset, byAsset.get(asset.id)));
    }),
    async getAsset(id) {
      return read(async trx => {
        const item = await readAsset(trx, id);
        return item ? { ...item, history: await readAssetHistory(trx, id) } : null;
      });
    },

    createMaster(group, { specifications, ...values }, context) {
      return writeMaster(group, async trx => {
        const references = await checkMasterReferences(trx, group, values, null);
        if (group === 'models') checkActiveModelReferences(references, values);
        await duplicateMaster(trx, group, values, null);
        const inserted = group === 'categories'
          ? { ...values, asset_code_prefix: await nextCategoryPrefix(trx, values.category_code) } : values;
        const { table, action } = masterTables[group];
        const createdBy = ['categories', 'models'].includes(group) ? { created_by: context.actorUserId } : {};
        const [id] = await trx(table).insert({ ...inserted, ...createdBy });
        const saved = group === 'models'
          ? await saveModelSpecifications(trx, id, values.category_id, specifications, { creating: true }) : null;
        await audit(trx, context, { action: action + '_created', recordId: id,
          newValues: saved ? { ...inserted, specifications: saved.after } : inserted });
        return readMasterItem(trx, group, id);
      });
    },

    updateMaster(group, id, { specifications, ...values }, context) {
      return writeMaster(group, async trx => {
        const { table, action } = masterTables[group];
        const previous = await trx(table).where('id', id).forUpdate().first();
        if (!previous) fail('ASSET_MASTER_NOT_FOUND');
        if (group === 'specification-attributes') {
          if (previous.category_id !== values.category_id || previous.attribute_key !== values.attribute_key) {
            fail('ASSET_SPECIFICATION_IDENTITY_LOCKED');
          }
          if (['data_type', 'applies_to', 'unit'].some(key => previous[key] !== values[key])) {
            if (await trx('model_specifications').where('attribute_id', id).first('attribute_id')
              || await trx('asset_specifications').where('attribute_id', id).first('attribute_id')) {
              fail('ASSET_SPECIFICATION_DEFINITION_IN_USE');
            }
          }
        }
        const references = await checkMasterReferences(trx, group, values, id);
        const changingCategory = group === 'models' && previous.category_id !== values.category_id;
        if (group === 'models') {
          if ((previous.manufacturer_id !== values.manufacturer_id || changingCategory)
            && await trx('physical_assets').where('model_id', id).first('id')) fail('ASSET_MODEL_IN_USE');
          checkActiveModelReferences(references, values, previous);
        }
        await duplicateMaster(trx, group, values, id);
        const saved = group === 'models'
          ? await saveModelSpecifications(trx, id, values.category_id, specifications, { changingCategory }) : null;
        const before = Object.fromEntries(Object.keys(values).map(key => [key, previous[key] instanceof Buffer ? null : previous[key]]));
        const normalizedBefore = Object.fromEntries(Object.entries(before).map(([key, value]) =>
          [key, typeof value === 'number' && typeof values[key] === 'boolean' ? Boolean(value) : value]));
        const diff = changes(normalizedBefore, values);
        if (diff.changed.length) await trx(table).where('id', id).update(values);
        if (diff.changed.length || saved) {
          await audit(trx, context, { action: action + '_updated', recordId: id,
            previousValues: saved ? { ...diff.previousValues, specifications: saved.before } : diff.previousValues,
            newValues: saved ? { ...diff.newValues, specifications: saved.after } : diff.newValues });
        }
        return readMasterItem(trx, group, id);
      });
    },

    createAsset({ specifications, ...values }, context) {
      return write(async trx => {
        await statusContext(trx, 'Registered', context.actorUserId);
        const { category } = await checkAssetReferences(trx, values, null);
        await checkSerial(trx, values.serial_number, null);
        const assetCode = await nextAssetCode(trx, category.asset_code_prefix);
        const dataClass = hasSampleMarkers(values) ? SAMPLE_CLASS : 'official';
        const [id] = await trx('physical_assets').insert({ ...values, asset_code: assetCode, created_by: context.actorUserId,
          data_class: dataClass });
        const savedSpecs = await saveAssetSpecifications(trx, id, values, specifications);
        const saved = await trx('physical_assets').where('id', id).first();
        await audit(trx, context, { action: 'asset_registered', recordId: id,
          newValues: { asset_code: assetCode, ...assetSnapshot(saved), data_class: dataClass,
            ...(savedSpecs && { specifications: savedSpecs.after }) } });
        await statusContext(trx, null, null);
        return readAsset(trx, id);
      });
    },

    updateAsset(id, { specifications, ...values }, context) {
      return write(async trx => {
        await statusContext(trx, null, context.actorUserId);
        const previous = await trx('physical_assets').where('id', id).forUpdate().first();
        if (!previous) fail('PHYSICAL_ASSET_NOT_FOUND');
        if (previous.status === 'disposed') fail('ASSET_DISPOSED');
        const next = { ...previous, ...values };
        if (isSampleAsset(previous) && !hasSampleMarkers(next)) fail('ASSET_SAMPLE_MARKER_REQUIRED');
        if (!isSampleAsset(previous) && changedAssetTestMarkers(previous, next)) fail('ASSET_TEST_MARKERS_IMMUTABLE');
        const changesBasis = previous.currency !== next.currency || previous.capitalization_status !== next.capitalization_status
          || moneyUnits(previous.capitalized_cost) !== moneyUnits(next.capitalized_cost);
        if (changesBasis && (
          await trx('asset_depreciation_schedules').where('open_asset_id', id).first('id')
          || await trx('asset_depreciation_entries').where('asset_id', id).whereIn('status', ['posted', 'reversed']).first('id')
        )) {
          fail('ASSET_DEPRECIATION_BASIS_LOCKED');
        }
        const open = await trx('asset_assignments').where('open_asset_id', id).forUpdate().first('id');
        // Organizational ownership (department → division → BUH, cost center, custodian) is independent of who holds the
        // asset, so it stays editable while assigned. The physical location moves only through Return or Transfer.
        if (open && (previous.location_id ?? null) !== (values.location_id ?? null)) fail('ASSET_CUSTODY_LOCKED');
        await checkAssetReferences(trx, values, previous);
        if (String(previous.serial_number ?? '').toUpperCase() !== values.serial_number.toUpperCase()) {
          await checkSerial(trx, values.serial_number, id);
        }
        const savedSpecs = await saveAssetSpecifications(trx, id, values, specifications, previous);
        const before = assetSnapshot(previous);
        const after = assetSnapshot(next);
        const diff = changes(before, after);
        const otherChanged = ['description', 'mac_address', 'ip_address', 'configuration', 'notes']
          .some(key => (previous[key] ?? null) !== (values[key] ?? null));
        if (diff.changed.length || otherChanged) {
          await trx('physical_assets').where('id', id).update({ ...values, updated_by: context.actorUserId });
        }
        if (diff.changed.length || otherChanged || savedSpecs) {
          await audit(trx, context, { action: 'asset_updated', recordId: id,
            previousValues: { ...diff.previousValues, ...(savedSpecs && { specifications: savedSpecs.before }) },
            newValues: { ...diff.newValues, ...(savedSpecs && { specifications: savedSpecs.after }) } });
        }
        await statusContext(trx, null, null);
        return readAsset(trx, id);
      });
    },

    assignAsset(id, input, context) {
      return write(trx => assignWithin(trx, id, input, context));
    },

    returnAsset(id, input, context) {
      return write(async trx => {
        const observed = await openCustody(trx, id);
        await lockCustodyEmployees(trx, observed?.employee_id);
        await statusContext(trx, null, context.actorUserId);
        const asset = await trx('physical_assets').where('id', id).forUpdate().first('id', 'asset_code', 'status');
        if (!asset) fail('PHYSICAL_ASSET_NOT_FOUND');
        const assignment = await trx('asset_assignments').where('open_asset_id', id).forUpdate()
          .first('id', 'employee_id', 'employee_code_snapshot', 'data_class', trx.raw('DATE(assigned_at) AS assigned_date'));
        if (!sameCustody(observed, assignment) || (input.assignmentId != null && Number(assignment?.id) !== input.assignmentId)) {
          fail('ASSET_RETURN_ASSIGNMENT_CHANGED');
        }
        if (!assignment) fail('ASSET_NOT_ASSIGNED');
        if (input.returnDate < isoDate(assignment.assigned_date)) fail('ASSET_RETURN_BEFORE_ASSIGNMENT');
        const items = await trx('asset_assignment_items').where('assignment_id', assignment.id).select('id', 'quantity').orderBy('id');
        const issued = new Map(items.map(item => [Number(item.id), Number(item.quantity)]));
        const returned = new Map(input.returnedItems
          ? input.returnedItems.map(item => [item.assignmentItemId, item.quantityReturned])
          : input.returnedItemIds.map(itemId => [itemId, issued.get(itemId)]));
        for (const [itemId, quantity] of returned) {
          if (!issued.has(itemId)) fail('ASSET_RETURN_ITEM_MISMATCH');
          if (quantity > issued.get(itemId)) fail('ASSET_RETURN_QUANTITY_EXCEEDS_ISSUED');
        }
        const results = [...issued].map(([itemId, quantity]) => {
          const quantityReturned = returned.get(itemId) ?? 0;
          return { assignment_item_id: itemId, quantity_returned: quantityReturned, quantity_missing: quantity - quantityReturned,
            item_condition: quantityReturned > 0 ? input.condition : null };
        });
        const missing = results.filter(item => item.quantity_missing > 0);
        const clearance = assignment.data_class === 'official'
          ? await pendingClearanceForEmployee(trx, assignment.employee_id) : null;
        const [returnId] = await trx('asset_returns').insert({
          assignment_id: assignment.id, asset_id: id, employee_id: assignment.employee_id,
          clearance_id: clearance?.id ?? null, return_date: input.returnDate,
          physical_condition: input.condition, damage_details: input.damageDetails, inspection_remarks: input.inspectionRemarks,
          outcome_status: input.outcome, return_status: missing.length ? 'partial' : 'complete', received_by_user_id: context.actorUserId,
        });
        if (results.length) {
          await trx('asset_return_items').insert(results.map(item => ({ ...item, return_id: returnId })));
        }
        await trx('asset_assignments').where('id', assignment.id).update({
          status: 'returned', ended_at: trx.raw('GREATEST(UTC_TIMESTAMP(3), assigned_at)'), ended_by_user_id: context.actorUserId,
          end_reason: 'Returned' + (missing.length ? ' with missing accessories' : ''),
        });
        if (input.outcome !== asset.status) {
          await statusContext(trx, (assignment.data_class === SAMPLE_CLASS ? 'TEST assignment returned by ' : 'Returned by ')
            + (assignment.employee_code_snapshot ?? 'employee ' + assignment.employee_id), context.actorUserId);
        }
        await trx('physical_assets').where('id', id).update({
          status: input.outcome, asset_condition: input.condition, updated_by: context.actorUserId,
        });
        await statusContext(trx, null, null);
        if (clearance) {
          await syncClearanceAfterReturn(trx, {
            employeeId: assignment.employee_id, assignmentId: assignment.id, assetId: id, returnId,
            actorUserId: context.actorUserId, ipAddress: context.ipAddress,
          });
        }
        await audit(trx, context, { action: 'asset_returned', recordId: id, previousValues: { status: asset.status }, newValues: {
          return_id: Number(returnId), assignment_id: Number(assignment.id), asset_code: asset.asset_code, employee_id: assignment.employee_id,
          outcome: input.outcome, condition: input.condition, missing_item_ids: missing.map(item => item.assignment_item_id),
          data_class: assignment.data_class,
        } });
        return { asset: await readAsset(trx, id), returnId: Number(returnId) };
      });
    },
  };
}

module.exports = {
  SAMPLE_NOTE_PREFIX, SAMPLE_CLASS, createPhysicalAssetRepository, AssetRuleError, buhLabel };
