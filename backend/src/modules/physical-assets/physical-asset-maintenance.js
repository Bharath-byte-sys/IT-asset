'use strict';

const { randomBytes } = require('node:crypto');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { invalid, maintenanceTransitions, utcToday } = require('./physical-asset.validation.js');

const staffRoles = ['admin', 'it_manager'];
const workingStatuses = ['in_progress', 'awaiting_parts', 'awaiting_vendor'];
const terminalStatuses = ['closed', 'rejected'];
const eligibleAssetStatuses = ['available', 'assigned', 'in_stock', 'under_inspection', 'under_maintenance', 'under_repair', 'damaged'];
const repairAssetStatuses = ['under_maintenance', 'under_repair'];

const conflict = (code, message) => new AuthError(409, code, message);
const notFound = () => new AuthError(404, 'ASSET_MAINTENANCE_NOT_FOUND', 'The maintenance request could not be found.');
const dateOnly = date => date instanceof Date ? date.toISOString().slice(0, 10) : date == null ? null : String(date).slice(0, 10);
const instant = date => date instanceof Date ? date.toISOString() : date == null ? null : new Date(String(date).replace(' ', 'T') + 'Z').toISOString();
const numericId = value => value == null ? null : Number(value);
const sameId = (first, second) => String(first ?? '') === String(second ?? '');
const byRequest = rows => Map.groupBy(rows, row => String(row.maintenance_request_id));

function technicianQuery(db) {
  return db('users as u').join('roles as r', 'r.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
    .whereIn('r.code', staffRoles).where('u.status', 'active').where('e.is_active', true)
    .whereNull('e.exit_date').whereNull('e.archived_at');
}

async function readMaintenanceTechnicians(db) {
  const rows = await technicianQuery(db).select('u.id as user_id', 'e.id as employee_id', 'e.full_name')
    .orderBy('e.full_name').orderBy('u.id');
  return rows.map(row => ({ userId: Number(row.user_id), employeeId: Number(row.employee_id), name: row.full_name }));
}

function mapHistory(row) {
  return { id: String(row.id), fromStatus: row.from_status, status: row.to_status, date: dateOnly(row.occurred_at),
    occurredAt: instant(row.occurred_at), remarks: row.remarks, actorUserId: numericId(row.actor_user_id), actorName: row.actor_name };
}

function mapPart(row) {
  return { id: String(row.id), name: row.part_name, partNumber: row.part_number, quantity: row.quantity,
    oldSerialNumber: row.old_serial_number, newSerialNumber: row.new_serial_number, coveredByWarranty: Boolean(row.covered_by_warranty),
    remarks: row.remarks, recordedByUserId: Number(row.recorded_by_user_id), recordedAt: instant(row.recorded_at) };
}

function mapCost(row) {
  return { id: String(row.id), costType: row.cost_type, amount: row.amount, taxAmount: row.tax_amount, currency: row.currency,
    vendorId: numericId(row.vendor_id), invoiceNumber: row.invoice_number, incurredOn: dateOnly(row.incurred_on),
    recoveredFromWarranty: Boolean(row.recovered_from_warranty), recordedByUserId: Number(row.recorded_by_user_id),
    recordedAt: instant(row.recorded_at) };
}

async function readMaintenance(db, { id, assetId } = {}) {
  const scope = query => {
    if (id != null) query.where('m.id', id);
    if (assetId != null) query.where('m.asset_id', assetId);
    return query;
  };
  const linked = (table, alias) => scope(db(table + ' as ' + alias)
    .join('maintenance_requests as m', 'm.id', alias + '.maintenance_request_id'));
  const [rows, history, parts, costs] = await Promise.all([
    scope(db('maintenance_requests as m').join('physical_assets as a', 'a.id', 'm.asset_id')
      .leftJoin('employees as reporter', 'reporter.id', 'm.reported_by_employee_id')
      .leftJoin('users as reporter_user', 'reporter_user.id', 'm.reported_by_user_id')
      .leftJoin('employees as reporter_account', 'reporter_account.id', 'reporter_user.employee_id')
      .leftJoin('users as technician_user', 'technician_user.id', 'm.assigned_technician_user_id')
      .leftJoin('employees as technician', 'technician.id', 'technician_user.employee_id')
      .leftJoin('vendors as provider', 'provider.id', 'm.service_provider_vendor_id'))
      .select('m.*', 'a.asset_code', 'a.asset_name', 'a.serial_number', 'a.data_class', 'technician.full_name as technician_name',
        'provider.vendor_name as service_provider_name', db.raw('COALESCE(reporter.full_name, reporter_account.full_name) AS reported_by_name'))
      .orderBy('m.reported_at', 'desc').orderBy('m.id', 'desc'),
    linked('maintenance_history', 'h').leftJoin('users as u', 'u.id', 'h.actor_user_id')
      .leftJoin('employees as e', 'e.id', 'u.employee_id').select('h.*', 'e.full_name as actor_name')
      .orderBy('h.occurred_at').orderBy('h.id'),
    linked('maintenance_parts', 'p').select('p.*').orderBy('p.id'),
    linked('maintenance_costs', 'c').select('c.*').orderBy('c.id'),
  ]);
  const historyByRequest = byRequest(history);
  const partsByRequest = byRequest(parts);
  const costsByRequest = byRequest(costs);
  return rows.map(row => {
    const id = String(row.id);
    return {
      id, ticketNumber: row.ticket_number, assetId: Number(row.asset_id), assetCode: row.asset_code, assetName: row.asset_name,
      serialNumber: row.serial_number, isSample: row.data_class === 'sample_test', maintenanceType: row.maintenance_type,
      issueCategory: row.issue_category, issueDescription: row.issue_description, reportedDate: dateOnly(row.reported_at),
      reportedByEmployeeId: numericId(row.reported_by_employee_id), reportedByName: row.reported_by_name,
      technicianUserId: numericId(row.assigned_technician_user_id), technicianName: row.technician_name,
      serviceProviderVendorId: numericId(row.service_provider_vendor_id), serviceProviderName: row.service_provider_name,
      repairStartDate: dateOnly(row.repair_started_at), repairCompletionDate: dateOnly(row.repair_completed_at),
      warrantyId: numericId(row.warranty_id), isWarrantyClaim: Boolean(row.is_warranty_claim), resolutionRemarks: row.resolution_remarks,
      status: row.status, createdAt: instant(row.created_at), updatedAt: instant(row.updated_at),
      allowedStatuses: maintenanceTransitions[row.status] ?? [],
      statusHistory: (historyByRequest.get(id) ?? []).map(mapHistory),
      parts: (partsByRequest.get(id) ?? []).map(mapPart), costs: (costsByRequest.get(id) ?? []).map(mapCost),
    };
  });
}

async function getMaintenance(db, id) {
  const [request] = await readMaintenance(db, { id });
  if (!request) throw notFound();
  return request;
}

async function lockMaintenanceAsset(trx, assetId) {
  const asset = await trx('physical_assets').where('id', assetId).forUpdate().first('id', 'asset_code', 'status', 'data_class');
  if (!asset) throw new AuthError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
  return asset;
}

async function assertNoOpenMaintenance(trx, assetId, requestId = null) {
  const query = trx('maintenance_requests').where('open_asset_id', assetId);
  if (requestId != null) query.whereNot('id', requestId);
  if (await query.forUpdate().first('id')) {
    throw conflict('ASSET_MAINTENANCE_OPEN', 'This asset already has an open maintenance request.');
  }
}

async function assertAssetEligible(trx, asset) {
  if (!eligibleAssetStatuses.includes(asset.status)) {
    throw conflict('ASSET_MAINTENANCE_ASSET_STATUS', 'This asset status does not allow maintenance.');
  }
  if (await trx('asset_disposals').where('live_asset_id', asset.id).first('id')) {
    throw conflict('ASSET_MAINTENANCE_DISPOSAL', 'Cancel the open disposal request before doing maintenance on this asset.');
  }
}

async function assertVendor(trx, id) {
  if (!await trx('vendors').where('id', id).whereRaw('LOWER(status) = ?', ['active']).first('id')) {
    throw invalid('Select an active service provider or cost vendor.');
  }
}

async function checkReferences(trx, values, previous = {}) {
  if (!sameId(values.reported_by_employee_id, previous.reported_by_employee_id)) {
    if (values.reported_by_employee_id == null || !await trx('employees').where('id', values.reported_by_employee_id)
      .where('is_active', true).whereNull('exit_date').whereNull('archived_at').first('id')) {
      throw invalid('Select an active reporting employee.');
    }
  }
  if (values.assigned_technician_user_id != null && !sameId(values.assigned_technician_user_id, previous.assigned_technician_user_id)
      && !await technicianQuery(trx).where('u.id', values.assigned_technician_user_id).first('u.id')) {
    throw invalid('Select an active technician from the employee user accounts.');
  }
  if (values.service_provider_vendor_id != null && !sameId(values.service_provider_vendor_id, previous.service_provider_vendor_id)) {
    await assertVendor(trx, values.service_provider_vendor_id);
  }
  if (values.warranty_id != null && (!sameId(values.warranty_id, previous.warranty_id)
      || values.reported_at !== dateOnly(previous.reported_at) || values.is_warranty_claim !== Boolean(previous.is_warranty_claim))) {
    const warranty = await trx('asset_warranties').where({ id: values.warranty_id, asset_id: values.asset_id, status: 'active' })
      .where('start_date', '<=', values.reported_at).where('end_date', '>=', values.reported_at).first('id');
    if (!warranty) throw invalid('Select an active warranty for this asset covering the reported date.');
  }
}

function validateWorkflow(values, previous) {
  const { status } = values;
  if (previous && status !== previous.status && !(maintenanceTransitions[previous.status] ?? []).includes(status)) {
    throw conflict('ASSET_MAINTENANCE_TRANSITION', 'This maintenance status transition is not allowed.');
  }
  if ((status === 'assigned' || workingStatuses.includes(status)) && values.assigned_technician_user_id == null) {
    throw invalid('Select a technician before assigning or working on this request.');
  }
  if ((status === 'in_progress' || status === 'resolved') && values.repair_started_at == null) throw invalid('Enter the repair start date.');
  if (status === 'resolved' && (!values.repair_completed_at || !values.resolution_remarks)) {
    throw invalid('Enter the repair completion date and resolution remarks before resolving this request.');
  }
  if (status === 'rejected' && !values.resolution_remarks) throw invalid('Enter the rejection reason in Resolution remarks.');
  if (['reported', 'assigned', 'rejected'].includes(status) && (values.repair_started_at || values.repair_completed_at)) {
    throw invalid('Record repair dates when the work begins.');
  }
}

async function insertEvidence(trx, id, input, context) {
  const { values, parts, costs } = input;
  const actor = context.actorUserId;
  for (const vendorId of new Set(costs.map(cost => cost.vendor_id).filter(id => id != null))) await assertVendor(trx, vendorId);
  if (parts.length) await trx('maintenance_parts').insert(parts.map(part => ({
    ...part, maintenance_request_id: id, recorded_by_user_id: actor,
  })));
  if (costs.length) await trx('maintenance_costs').insert(costs.map(cost => ({
    ...cost, maintenance_request_id: id, asset_id: values.asset_id, vendor_id: cost.vendor_id ?? values.service_provider_vendor_id,
    incurred_on: cost.incurred_on ?? values.repair_completed_at ?? (values.reported_at > utcToday() ? values.reported_at : utcToday()),
    recorded_by_user_id: actor,
  })));
}

function ticketNumber() {
  return 'MNT-' + utcToday().replaceAll('-', '') + '-' + randomBytes(6).toString('hex').toUpperCase();
}

function maintenanceAudit(trx, context, asset, id, action, previousValues, newValues, remarks) {
  return writeAuditEvent(trx, { actorUserId: context.actorUserId, ipAddress: context.ipAddress,
    module: 'physical_assets', action, recordId: asset.id, previousValues, remarks,
    newValues: { ...newValues, maintenance_request_id: id, asset_code: asset.asset_code, data_class: asset.data_class } });
}

async function createMaintenance(trx, input, context) {
  const { values } = input;
  const asset = await lockMaintenanceAsset(trx, values.asset_id);
  await assertAssetEligible(trx, asset);
  await assertNoOpenMaintenance(trx, asset.id);
  await checkReferences(trx, values);
  validateWorkflow(values);
  const ticket = ticketNumber();
  const [id] = await trx('maintenance_requests').insert({ ...values, ticket_number: ticket, asset_status_before: asset.status,
    reported_by_user_id: context.actorUserId, created_by: context.actorUserId });
  await insertEvidence(trx, id, input, context);
  await maintenanceAudit(trx, context, asset, String(id), 'asset_maintenance_reported', null,
    { ...values, ticket_number: ticket, parts_added: input.parts, costs_added: input.costs });
  return getMaintenance(trx, String(id));
}

async function changeAssetStatus(trx, asset, status, context) {
  if (asset.status === status) return;
  await trx('physical_assets').where('id', asset.id).update({ status, updated_by: context.actorUserId });
  asset.status = status;
}

async function beginAssetWork(trx, asset, values, context) {
  await assertAssetEligible(trx, asset);
  const target = values.maintenance_type === 'repair' ? 'under_repair' : 'under_maintenance';
  // The existing asset transition guard requires inspection before work on stock or preventive work on a damaged asset.
  if (asset.status === 'in_stock' || asset.status === 'damaged' && target === 'under_maintenance') {
    await changeAssetStatus(trx, asset, 'under_inspection', context);
  }
  await changeAssetStatus(trx, asset, target, context);
}

async function releaseAsset(trx, asset, previous, context) {
  if (!repairAssetStatuses.includes(asset.status)) return;
  if (await trx('asset_assignments').where('open_asset_id', asset.id).forUpdate().first('id')) {
    await changeAssetStatus(trx, asset, 'assigned', context);
    return;
  }
  await changeAssetStatus(trx, asset, 'available', context);
  if (previous.asset_status_before === 'in_stock') await changeAssetStatus(trx, asset, 'in_stock', context);
}

function previousValue(previous, key) {
  if (['reported_at', 'repair_started_at', 'repair_completed_at'].includes(key)) return dateOnly(previous[key]);
  if (key === 'is_warranty_claim') return Boolean(previous[key]);
  if (key.endsWith('_id')) return numericId(previous[key]);
  return previous[key];
}

async function updateMaintenance(trx, id, input, context) {
  const { values } = input;
  const asset = await lockMaintenanceAsset(trx, values.asset_id);
  const previous = await trx('maintenance_requests').where('id', id).forUpdate().first();
  if (!previous) throw notFound();
  if (!sameId(asset.id, previous.asset_id)) throw conflict('ASSET_MAINTENANCE_ASSET_IMMUTABLE', 'The asset on a maintenance request cannot change.');
  if (terminalStatuses.includes(previous.status)) throw conflict('ASSET_MAINTENANCE_READ_ONLY', 'Closed and rejected maintenance requests are read-only.');
  if (previous.status !== input.expectedStatus || input.expectedUpdatedAt && instant(previous.updated_at) !== input.expectedUpdatedAt) {
    throw conflict('ASSET_MAINTENANCE_STALE', 'This maintenance request has changed. Refresh before saving again.');
  }
  if (previous.status === 'resolved' && values.status === 'in_progress') values.repair_completed_at = null;
  validateWorkflow(values, previous);
  await checkReferences(trx, values, previous);
  const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) => previousValue(previous, key) !== value));
  const hasEvidence = input.parts.length || input.costs.length;
  if (!Object.keys(changed).length && !hasEvidence) return getMaintenance(trx, id);

  const remarks = values.resolution_remarks?.slice(0, 1000) ?? null;
  const statusChanged = previous.status !== values.status;
  const isWorking = workingStatuses.includes(values.status);
  const wasWorking = workingStatuses.includes(previous.status);
  await trx.raw('SET @asset_status_reason = ?, @app_user_id = ?, @maintenance_remarks = ?',
    ['Maintenance ' + previous.ticket_number, context.actorUserId, remarks]);
  try {
    if (isWorking && !wasWorking) {
      await assertNoOpenMaintenance(trx, asset.id, id);
      changed.asset_status_before = asset.status;
    }
    if (isWorking && (statusChanged || changed.maintenance_type)) await beginAssetWork(trx, asset, values, context);
    if (statusChanged && values.status === 'resolved' && wasWorking) await releaseAsset(trx, asset, previous, context);
    await trx('maintenance_requests').where('id', id).update(Object.keys(changed).length ? changed : { status: previous.status });
    await insertEvidence(trx, id, input, context);
  } finally {
    await trx.raw('SET @asset_status_reason = NULL, @app_user_id = NULL, @maintenance_remarks = NULL');
  }
  await maintenanceAudit(trx, context, asset, id, statusChanged ? 'asset_maintenance_status_changed' : 'asset_maintenance_updated',
    Object.fromEntries(Object.keys(changed).map(key => [key, previousValue(previous, key)])),
    { ...changed, ticket_number: previous.ticket_number, parts_added: input.parts, costs_added: input.costs }, remarks);
  return getMaintenance(trx, id);
}

module.exports = { createMaintenance, getMaintenance, readMaintenance, readMaintenanceTechnicians, updateMaintenance };
