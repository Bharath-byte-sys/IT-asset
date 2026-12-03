'use strict';

// Imports the fictional Phase 2 hardware fixture into the local main database through the physical-asset service, so
// validation, generated Asset IDs, status-history triggers and audit events all apply. Idempotent: masters are matched by
// code or name and assets by serial number; existing rows are reused, never overwritten. Dry run unless --apply is given.
//
//   node src/scripts/import-phase2-hardware-sample.js --workbook=<file.xlsx> --actor-user-id=<active admin user id> [--apply]
//     [--ownership]          also set the owning department / cost center the workbook states on each sample asset row
//     [--test-assignments]   also record the workbook's open TEST assignments of sample hardware to existing employees
const path = require('node:path');
const { closeDatabase, getDatabase } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { createPhysicalAssetService } = require('../modules/physical-assets/physical-asset.service.js');
const { buildPlan, planOwnership, planTestAssignments, readWorkbook } = require('./phase2-sample-workbook.js');

const databaseName = 'it_asset_management';
const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
const lower = value => String(value ?? '').trim().toLowerCase();

function readArguments(argv) {
  const values = Object.fromEntries(argv.filter(arg => arg.startsWith('--')).map(arg => {
    const [key, ...rest] = arg.slice(2).split('=');
    return [key, rest.length ? rest.join('=') : true];
  }));
  if (typeof values.workbook !== 'string') throw new Error('Pass --workbook=<path to the Phase 2 demo .xlsx>.');
  const actorUserId = Number(values['actor-user-id']);
  if (!Number.isSafeInteger(actorUserId) || actorUserId < 1) throw new Error('Pass --actor-user-id=<id of an active admin user> for the audit log.');
  return { workbook: path.resolve(values.workbook), actorUserId, apply: values.apply === true, testAssignments: values['test-assignments'] === true,
    ownership: values.ownership === true };
}

async function checkTarget(db, actorUserId) {
  const environment = loadEnvironment();
  if (environment.DB_NAME !== databaseName || !localHosts.has(environment.DB_HOST)) {
    throw new Error('This import only runs against the local ' + databaseName + ' database.');
  }
  const actor = await db('users as u').join('roles as r', 'r.id', 'u.role_id').where('u.id', actorUserId).first('u.status', 'r.code as role');
  if (actor?.role !== 'admin' || actor.status !== 'active') throw new Error('The audit actor must be an active admin user.');
}

function findMaster(list, item, group) {
  if (group === 'models') {
    return list.find(row => row.manufacturerId === item.input.manufacturerId && lower(row.name) === lower(item.input.name));
  }
  return list.find(row => lower(row.code) === lower(item.input.code)
    || (group !== 'locations' && lower(row.name) === lower(item.input.name)));
}

// Applies a plan through the physical-asset service. Returns per-group counts; with apply=false nothing is written.
async function applyPlan({ plan, service, actorUserId, apply }) {
  const context = { actorUserId, ipAddress: '127.0.0.1' };
  const lookups = await service.lookups();
  const ids = { categories: new Map(), manufacturers: new Map(), models: new Map(), locations: new Map(), accessories: new Map() };
  const summary = {};

  for (const group of ['categories', 'manufacturers', 'models', 'locations', 'accessories']) {
    summary[group] = { inserted: 0, existing: 0 };
    for (const item of plan[group]) {
      if (group === 'models') {
        item.input.manufacturerId = ids.manufacturers.get(item.manufacturerRef) ?? null;
        item.input.categoryId = ids.categories.get(item.categoryRef) ?? null;
      }
      const existing = findMaster(lookups.masters[group], item, group);
      if (existing) {
        ids[group].set(item.ref, existing.id);
        summary[group].existing += 1;
      } else if (apply) {
        const created = await service.createMaster(group, item.input, context);
        ids[group].set(item.ref, created.id);
        summary[group].inserted += 1;
      } else {
        ids[group].set(item.ref, null);
        summary[group].inserted += 1;
      }
    }
  }

  const vendors = new Map(lookups.vendors.map(vendor => [lower(vendor.name), vendor.id]));
  const registered = new Map((await service.listAssets()).map(asset => [lower(asset.serialNumber), asset]));
  summary.assets = { inserted: 0, existing: 0, codes: [] };
  for (const asset of plan.assets) {
    const vendorId = vendors.get(lower(asset.vendorName));
    if (vendorId == null) throw new Error(asset.ref + ' needs the active Phase 1 vendor "' + asset.vendorName + '", which was not found.');
    const existing = registered.get(lower(asset.input.serialNumber));
    if (existing) {
      summary.assets.existing += 1;
      summary.assets.codes.push(asset.ref + ' → ' + existing.assetCode + ' (existing)');
      continue;
    }
    summary.assets.inserted += 1;
    if (!apply) continue;
    const created = await service.createAsset({
      ...asset.input, vendorId, categoryId: ids.categories.get(asset.categoryRef), manufacturerId: ids.manufacturers.get(asset.manufacturerRef),
      modelId: ids.models.get(asset.modelRef), locationId: ids.locations.get(asset.locationRef),
    }, context);
    summary.assets.codes.push(asset.ref + ' → ' + created.assetCode);
  }
  return summary;
}

// Records TEST assignments through the assignment service, so eligibility, the organization snapshot, history and audit
// all apply, and the database stamps each one sample_test from its asset. Only sample assets are ever touched; an asset
// that already has any assignment record is left alone (idempotent). Unknown employees or assets stop the run.
async function applyTestAssignments({ plan, service, actorUserId, apply }) {
  const context = { actorUserId, ipAddress: '127.0.0.1' };
  const [lookups, assets, records] = await Promise.all([service.lookups(), service.listAssets(), service.records()]);
  const employees = new Map(lookups.employees.map(employee => [lower(employee.employeeCode), employee]));
  const accessories = new Map(lookups.masters.accessories.filter(item => item.status === 'active').map(item => [lower(item.code), item.id]));
  const bySerial = new Map(assets.map(asset => [lower(asset.serialNumber), asset]));
  const withHistory = new Set(records.assignments.map(row => row.assetId));
  const summary = { inserted: 0, existing: 0, lines: [] };
  for (const item of plan.assignments) {
    const asset = bySerial.get(lower(item.serialNumber));
    if (!asset) throw new Error(item.ref + ': sample asset ' + item.serialNumber + ' is not registered; import the hardware first.');
    if (!asset.isSample) throw new Error(item.ref + ': ' + asset.assetCode + ' is not a sample asset; refusing to assign it.');
    const employee = employees.get(lower(item.employeeCode));
    if (!employee) throw new Error(item.ref + ': employee ' + item.employeeCode + ' is not an eligible active employee.');
    if (withHistory.has(asset.id)) {
      summary.existing += 1;
      summary.lines.push(item.ref + ' → ' + asset.assetCode + ' already has assignment history (left unchanged)');
      continue;
    }
    const accessoryIds = item.accessoryCodes.map(code => {
      const id = accessories.get(lower(code));
      if (id == null) throw new Error(item.ref + ': accessory ' + code + ' is not an active accessory master.');
      return id;
    });
    summary.inserted += 1;
    summary.lines.push(item.ref + ' → ' + asset.assetCode + ' TEST-assigned to ' + employee.employeeCode + ' on ' + item.assignedDate);
    if (!apply) continue;
    await service.assignAsset(String(asset.id), { employeeId: employee.id, assignedDate: item.assignedDate, assignmentType: 'permanent',
      condition: 'good', remarks: item.remarks, acknowledged: false, accessoryIds }, context);
  }
  return summary;
}

// Department names in main may carry a division suffix such as "(S)"; accept the workbook name only when exactly one
// active department of the named division matches it.
function resolveDepartment(organization, item) {
  const division = organization.filter(unit => lower(unit.divisionName) === lower(item.division));
  const matches = division.filter(unit => lower(unit.departmentName) === lower(item.department)
    || lower(unit.departmentName).startsWith(lower(item.department) + ' ('));
  return matches.length === 1 ? matches[0] : null;
}

// Sets ownership through the asset update service (validation, division/BUH derivation by trigger, audit). Only sample
// assets with no owning department yet are changed; every other field is sent back unchanged.
async function applyOwnership({ plan, service, actorUserId, apply }) {
  const context = { actorUserId, ipAddress: '127.0.0.1' };
  const [lookups, assets] = await Promise.all([service.lookups(), service.listAssets()]);
  const bySerial = new Map(assets.map(asset => [lower(asset.serialNumber), asset]));
  const summary = { inserted: 0, existing: 0, lines: [], unresolved: [] };
  for (const item of plan.mapped) {
    const asset = bySerial.get(lower(item.serialNumber));
    if (!asset?.isSample) throw new Error(item.assetRef + ': sample asset ' + item.serialNumber + ' is not registered as sample hardware.');
    const unit = resolveDepartment(lookups.organization, item);
    if (!unit) { summary.unresolved.push(asset.assetCode + ': no single active department "' + item.department + '" in "' + item.division + '"'); continue; }
    if (asset.departmentId != null) { summary.existing += 1; summary.lines.push(asset.assetCode + ' already owned by ' + asset.departmentName + ' (left unchanged)'); continue; }
    const center = item.costCenterCode
      ? lookups.costCenters.find(row => lower(row.code) === lower(item.costCenterCode) && row.departmentId === unit.departmentId) : null;
    summary.inserted += 1;
    summary.lines.push(asset.assetCode + ' → ' + unit.buhName + ' › ' + unit.divisionName + ' › ' + unit.departmentName
      + (center ? ' · ' + center.code : item.costCenterCode ? ' · cost center ' + item.costCenterCode + ' not valid here (left blank)' : ''));
    if (!apply) continue;
    await service.updateAsset(String(asset.id), {
      name: asset.name, categoryId: asset.categoryId, manufacturerId: asset.manufacturerId, modelId: asset.modelId,
      serialNumber: asset.serialNumber, serviceTag: asset.serviceTag, internalTag: asset.internalTag, barcode: asset.barcode,
      description: asset.description, macAddress: asset.macAddress, ipAddress: asset.ipAddress, configuration: asset.configuration,
      vendorId: asset.vendorId, purchaseOrderNumber: asset.purchaseOrderNumber, invoiceNumber: asset.invoiceNumber,
      purchaseDate: asset.purchaseDate, currency: asset.currency, purchaseCost: asset.purchaseCost,
      departmentId: unit.departmentId, costCenterId: center?.id ?? null, custodianEmployeeId: asset.custodianEmployeeId,
      locationId: asset.locationId, condition: asset.condition, capitalizationStatus: asset.capitalizationStatus,
      depreciationMethod: asset.depreciationMethod, usefulLifeMonths: asset.usefulLifeMonths, residualValue: asset.residualValue,
      notes: asset.notes,
    }, context);
  }
  return summary;
}

async function run({ workbook, actorUserId, apply, testAssignments = false, ownership = false }, log = console.log) {
  const sheets = readWorkbook(workbook);
  const plan = buildPlan(sheets);
  await checkTarget(getDatabase(), actorUserId);
  const summary = await applyPlan({ plan, service: createPhysicalAssetService(), actorUserId, apply });

  log(apply ? 'Applied to ' + databaseName + '.' : 'Dry run: nothing was written. Re-run with --apply to import.');
  for (const [group, counts] of Object.entries(summary)) log(group.padEnd(14), 'inserted', counts.inserted, '· already present', counts.existing);
  for (const line of summary.assets.codes) log('  ' + line);
  if (ownership) {
    const ownershipPlan = planOwnership(sheets);
    summary.ownership = await applyOwnership({ plan: ownershipPlan, service: createPhysicalAssetService(), actorUserId, apply });
    log('ownership', 'set', summary.ownership.inserted, '· already owned', summary.ownership.existing);
    for (const line of summary.ownership.lines) log('  ' + line);
    for (const line of summary.ownership.unresolved) log('  unresolved ' + line);
    log('  no organization in the workbook (left blank): ' + ownershipPlan.unmapped.map(item => item.assetRef).join(', '));
  }
  if (testAssignments) {
    const assignmentPlan = planTestAssignments(sheets);
    summary.testAssignments = await applyTestAssignments({ plan: assignmentPlan, service: createPhysicalAssetService(), actorUserId, apply });
    log('test assignments', 'inserted', summary.testAssignments.inserted, '· already present', summary.testAssignments.existing);
    for (const line of summary.testAssignments.lines) log('  ' + line);
    for (const entry of assignmentPlan.skipped) log('  skipped ' + entry.ref + ' (' + entry.assetRef + ', ' + entry.employeeCode + '): ' + entry.reason);
  }
  log('Status notes:');
  for (const note of plan.statusNotes) log('  ' + note.ref + ' (' + note.scenario + '): ' + note.reason);
  log('Skipped workbook sheets:');
  for (const entry of plan.skipped) log('  ' + entry.sheet + ' (' + entry.rows + '): ' + entry.reason);
  return summary;
}

if (require.main === module) {
  run(readArguments(process.argv.slice(2)))
    .catch(error => { console.error('Import stopped: ' + (error.message || error)); process.exitCode = 1; })
    .finally(closeDatabase);
}

module.exports = { applyPlan, applyOwnership, applyTestAssignments, run, readArguments };
