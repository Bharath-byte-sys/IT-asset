'use strict';

// Phase 2 PRD §5.8 (asset transfers: Approved By, Transfer Status, full history) and §5.15 (disposal approval workflow,
// supporting values, data sanitization, asset status update). It uses the existing asset_transfers,
// asset_transfer_history, asset_disposals and asset_disposal_approvals tables and their database guards.
//
// Approval authority: neither PRD names the approver role. Decisions are therefore limited to approvers an IT Admin
// configures explicitly (app_settings key physical_asset_approvals). Nothing is configured by default, so no request
// can be approved until that business decision is made. A requester can never decide their own request, and
// Business Users (dashboard-only, PRD §4.3) can never be configured.

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { eligibleCostCenter, eligibleDepartment } = require('../organization/organization-eligibility.js');
const { fields: f, invalid, pathId, utcToday } = require('./physical-asset.validation.js');
const { permissions } = require('./physical-asset.policy.js');
const { buhLabel } = require('./physical-asset.repository.js');

const SETTINGS_KEY = 'physical_asset_approvals';
const AUDIT_MODULE = 'physical_assets';
const SAMPLE_CLASS = 'sample_test';
const disposalMethods = ['sale', 'scrap', 'donation', 'e_waste', 'vendor_return', 'other'];
// Assets in these states cannot be transferred or put forward for disposal.
const closedStatuses = ['disposed'];

const conflict = (code, message) => new AuthError(409, code, message);
const forbidden = (code = 'FORBIDDEN', message = 'This operation is not permitted.') => new AuthError(403, code, message);
const notFound = (code, message) => new AuthError(404, code, message);

const isoDate = value => value == null ? null
  : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const isoInstant = value => value == null ? null : value instanceof Date ? value.toISOString()
  : String(value).replace(' ', 'T').replace(/(\.\d{3})\d*$/u, '$1') + 'Z';
const money = value => value == null ? null : Number(value).toFixed(2);
const transferReference = id => 'TRF-' + String(id).padStart(6, '0');
const disposalReference = id => 'DSP-' + String(id).padStart(6, '0');

// ---------- validation ----------
function readSettingsInput(input) {
  const fields = f.body(input, ['transferApproverUserIds', 'disposalApproverUserIds', 'expectedRevision']);
  const revision = fields.expectedRevision == null ? 0 : fields.expectedRevision;
  if (!Number.isSafeInteger(revision) || revision < 0) throw invalid('Refresh the approval settings and try again.');
  return {
    transferApproverUserIds: f.idList(fields.transferApproverUserIds, 'transfer approvers'),
    disposalApproverUserIds: f.idList(fields.disposalApproverUserIds, 'disposal approvers'),
    expectedRevision: revision,
  };
}

function readTransferInput(input) {
  const fields = f.body(input, ['assetId', 'toEmployeeId', 'toLocationId', 'toDepartmentId', 'toCostCenterId', 'transferDate', 'reason']);
  const values = {
    assetId: f.id(fields.assetId, 'an asset', { required: true }),
    toEmployeeId: f.id(fields.toEmployeeId, 'the new employee'),
    toLocationId: f.id(fields.toLocationId, 'the new location'),
    toDepartmentId: f.id(fields.toDepartmentId, 'the new owning department'),
    toCostCenterId: f.id(fields.toCostCenterId, 'the new cost center'),
    transferDate: f.date(fields.transferDate, 'the transfer date', { required: true }),
    reason: f.text(fields.reason, 'a transfer reason', { max: 500, required: true }),
  };
  if (values.toCostCenterId != null && values.toDepartmentId == null) throw invalid('Select the new owning department for the cost center.');
  if (values.toEmployeeId == null && values.toLocationId == null && values.toDepartmentId == null) {
    throw invalid('Choose a new employee, location or owning department.');
  }
  return values;
}

function readRemarks(input, { required = false } = {}) {
  const fields = f.body(input ?? {}, ['remarks']);
  return f.text(fields.remarks, 'remarks', { max: 500, required });
}

function readDisposalInput(input) {
  const fields = f.body(input, ['assetId', 'reason', 'method', 'condition', 'proposedDate', 'expectedSaleValue',
    'expectedCharges', 'buyerOrRecipient', 'dataSanitizationRequired', 'remarks']);
  return {
    assetId: f.id(fields.assetId, 'an asset', { required: true }),
    reason: f.text(fields.reason, 'a disposal reason', { max: 500, required: true }),
    method: f.choice(fields.method, 'a disposal method', disposalMethods),
    condition: f.choice(fields.condition, 'the asset condition', f.conditions),
    proposedDate: f.date(fields.proposedDate, 'the proposed disposal date', { required: true }),
    saleValue: f.money(fields.expectedSaleValue, 'the expected sale value') ?? '0.00',
    charges: f.money(fields.expectedCharges, 'the expected disposal charges') ?? '0.00',
    buyer: f.text(fields.buyerOrRecipient, 'the buyer or recipient', { max: 200 }),
    sanitizationRequired: f.flag(fields.dataSanitizationRequired, 'Data sanitization required', false),
    remarks: f.longText(fields.remarks, 'Remarks', 1000),
  };
}

function readCompletionInput(input) {
  const fields = f.body(input, ['disposalDate', 'bookValue', 'saleValue', 'charges', 'buyerOrRecipient',
    'sanitizedDate', 'sanitizationMethod', 'sanitizationCertificateRef', 'remarks']);
  const bookValue = f.money(fields.bookValue, 'the book value at disposal');
  if (bookValue == null) throw invalid('Enter the book value at disposal confirmed by Finance.');
  return {
    disposalDate: f.date(fields.disposalDate, 'the disposal date', { required: true, notFuture: true }),
    bookValue,
    saleValue: f.money(fields.saleValue, 'the final sale value'),
    charges: f.money(fields.charges, 'the final disposal charges'),
    buyer: f.text(fields.buyerOrRecipient, 'the buyer or recipient', { max: 200 }),
    sanitizedDate: f.date(fields.sanitizedDate, 'the sanitization date', { notFuture: true }),
    sanitizationMethod: f.text(fields.sanitizationMethod, 'the sanitization method', { max: 100 }),
    sanitizationCertificateRef: f.text(fields.sanitizationCertificateRef, 'the sanitization certificate reference', { max: 100 }),
    remarks: f.longText(fields.remarks, 'Remarks', 1000),
  };
}

// ---------- shared reads ----------
function activeStaff(db) {
  return db('users as u').join('roles as r', 'r.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id').join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'r.code': 'admin', 'p.code': permissions.view, 'u.status': 'active', 'u.password_change_required': false, 'e.is_active': true })
    .whereNull('u.temporary_password_expires_at').whereNull('e.exit_date').whereNull('e.archived_at');
}

async function eligibleApprovers(db) {
  return (await activeStaff(db).select('u.id', 'e.full_name as name', 'e.employee_code as code').orderBy('e.full_name'))
    .map(row => ({ id: Number(row.id), name: row.name, employeeCode: row.code }));
}

async function readSettings(db, { lock = false } = {}) {
  const query = db('app_settings').where('setting_key', SETTINGS_KEY).first('setting_value', 'revision', 'updated_at');
  const row = await (lock ? query.forUpdate() : query);
  if (!row) return { transferApproverUserIds: [], disposalApproverUserIds: [], revision: 0, updatedAt: null };
  const value = typeof row.setting_value === 'string' ? JSON.parse(row.setting_value) : row.setting_value;
  return {
    transferApproverUserIds: (value.transferApproverUserIds ?? []).map(Number),
    disposalApproverUserIds: (value.disposalApproverUserIds ?? []).map(Number),
    revision: Number(row.revision), updatedAt: isoInstant(row.updated_at),
  };
}

// Configured approvers who are still eligible (active IT Admin accounts); stale entries never grant authority.
async function activeApprovers(db, kind, { lock = false } = {}) {
  const settings = await readSettings(db, { lock });
  const configured = kind === 'transfer' ? settings.transferApproverUserIds : settings.disposalApproverUserIds;
  if (!configured.length) return [];
  const eligible = new Set((await eligibleApprovers(db)).map(row => row.id));
  return configured.filter(id => eligible.has(id));
}

const hasIndependentApprover = (approvers, actorId) => approvers.some(id => id !== Number(actorId));

async function requireApproverOtherThan(db, kind, requesterId) {
  const approvers = await activeApprovers(db, kind, { lock: true });
  if (!hasIndependentApprover(approvers, requesterId)) {
    throw conflict('ASSET_APPROVAL_AUTHORITY_UNCONFIGURED', 'An IT Admin must configure an eligible ' + kind
      + ' approver other than the requester before this request can be submitted.');
  }
}

async function requireDecider(db, kind, actorId, requesterId) {
  if (Number(actorId) === Number(requesterId)) {
    throw forbidden('ASSET_APPROVAL_SELF_DECISION', 'The requester cannot decide their own request.');
  }
  if (!(await activeApprovers(db, kind, { lock: true })).includes(Number(actorId))) {
    throw forbidden('ASSET_APPROVAL_NOT_CONFIGURED_APPROVER', 'Only a configured ' + kind + ' approver can decide this request.');
  }
}

async function setActor(trx, reason, actorId) {
  await trx.raw('SET @asset_status_reason = ?, @app_user_id = ?', [reason ?? null, actorId ?? null]);
}

function audit(trx, context, action, recordId, previousValues, newValues, remarks) {
  return writeAuditEvent(trx, { actorUserId: context.actorUserId, ipAddress: context.ipAddress, module: AUDIT_MODULE,
    action, recordId, previousValues: previousValues ?? null, newValues: newValues ?? null, remarks: remarks ?? null });
}

async function lockAsset(trx, id) {
  const asset = await trx('physical_assets').where('id', id).forUpdate()
    .first('id', 'asset_code', 'asset_name', 'serial_number', 'status', 'location_id', 'department_id', 'division_id', 'buh_id',
      'cost_center_id', 'data_class', 'currency', 'purchase_cost', 'capitalized_cost');
  if (!asset) throw notFound('PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
  return asset;
}

const userName = (db, alias, column) => db('users as ' + alias + 'u').join('employees as ' + alias + 'e', alias + 'e.id', alias + 'u.employee_id')
  .where(alias + 'u.id', db.ref(column)).select(alias + 'e.full_name').limit(1);

// ---------- transfers ----------
async function readTransfers(db, id) {
  const query = db('asset_transfers as t').join('physical_assets as a', 'a.id', 't.asset_id')
    .leftJoin('employees as fe', 'fe.id', 't.from_employee_id').leftJoin('employees as te', 'te.id', 't.to_employee_id')
    .leftJoin('departments as fd', 'fd.id', 't.from_department_id').leftJoin('departments as td', 'td.id', 't.to_department_id')
    .leftJoin('divisions as fv', 'fv.id', 't.from_division_id').leftJoin('divisions as tv', 'tv.id', 't.to_division_id')
    .leftJoin('buh_master as fb', 'fb.id', 't.from_buh_id').leftJoin('buh_master as tb', 'tb.id', 't.to_buh_id')
    .leftJoin('employees as fbr', 'fbr.employee_code', 'fb.buh_code')
    .leftJoin('employees as tbr', 'tbr.employee_code', 'tb.buh_code')
    .leftJoin('asset_locations as fl', 'fl.id', 't.from_location_id').leftJoin('asset_locations as tl', 'tl.id', 't.to_location_id')
    .select('t.*', 'a.asset_code', 'a.asset_name', 'a.serial_number', 'a.data_class',
      'fe.full_name as from_employee_name', 'fe.employee_code as from_employee_code',
      'te.full_name as to_employee_name', 'te.employee_code as to_employee_code',
      'fd.department_name as from_department_name', 'td.department_name as to_department_name',
      'fv.division_name as from_division_name', 'tv.division_name as to_division_name',
      buhLabel(db, 'fb', 'fbr').wrap('', ' AS from_buh_name'),
      buhLabel(db, 'tb', 'tbr').wrap('', ' AS to_buh_name'),
      'fl.location_name as from_location_name', 'tl.location_name as to_location_name',
      userName(db, 'rq', 't.requested_by_user_id').as('requested_by_name'),
      userName(db, 'ap', 't.approved_by_user_id').as('decided_by_name'))
    .orderBy('t.created_at', 'desc').orderBy('t.id', 'desc');
  if (id != null) query.where('t.id', id);
  const rows = await query;
  const history = rows.length ? await db('asset_transfer_history as h').leftJoin('users as u', 'u.id', 'h.actor_user_id')
    .leftJoin('employees as e', 'e.id', 'u.employee_id').whereIn('h.transfer_id', rows.map(row => row.id))
    .select('h.*', 'e.full_name as actor_name').orderBy('h.occurred_at').orderBy('h.id') : [];
  const byTransfer = Map.groupBy(history, row => String(row.transfer_id));
  return rows.map(row => ({
    id: Number(row.id), reference: transferReference(row.id), assetId: row.asset_id, assetCode: row.asset_code,
    assetName: row.asset_name, serialNumber: row.serial_number, isSample: row.data_class === SAMPLE_CLASS,
    transferType: row.transfer_type, status: row.status, transferDate: isoDate(row.transfer_date), reason: row.transfer_reason,
    previousEmployee: row.from_employee_name ?? null, previousEmployeeCode: row.from_employee_code ?? null,
    newEmployee: row.to_employee_name ?? null, newEmployeeCode: row.to_employee_code ?? null,
    previousDepartment: row.from_department_name ?? null, newDepartment: row.to_department_name ?? null,
    previousDivision: row.from_division_name ?? null, newDivision: row.to_division_name ?? null,
    previousBuh: row.from_buh_name ?? null, newBuh: row.to_buh_name ?? null,
    previousLocation: row.from_location_name ?? null, newLocation: row.to_location_name ?? null,
    requestedById: row.requested_by_user_id, requestedBy: row.requested_by_name ?? null,
    // The schema names the decider column approved_by_user_id; for a rejection it records who rejected.
    decidedById: row.approved_by_user_id, decidedBy: row.decided_by_name ?? null, decidedAt: isoInstant(row.approved_at),
    approvedBy: row.status === 'rejected' ? null : row.decided_by_name ?? null,
    completedAt: isoInstant(row.completed_at), remarks: row.remarks, createdAt: isoInstant(row.created_at),
    history: (byTransfer.get(String(row.id)) ?? []).map(entry => ({
      id: Number(entry.id), fromStatus: entry.from_status, toStatus: entry.to_status, remarks: entry.remarks,
      actorName: entry.actor_name ?? null, occurredAt: isoInstant(entry.occurred_at),
    })),
  }));
}

function transferType(changes) {
  if (changes.length > 1) return 'mixed';
  return changes[0];
}

async function createTransfer(trx, input, context) {
  await setActor(trx, null, context.actorUserId);
  const asset = await lockAsset(trx, input.assetId);
  if (closedStatuses.includes(asset.status) || asset.status === 'retired') {
    throw conflict('ASSET_TRANSFER_STATUS', 'Retired or disposed assets cannot be transferred.');
  }
  if (await trx('asset_transfers').where('open_asset_id', asset.id).forUpdate().first('id')) {
    throw conflict('ASSET_TRANSFER_OPEN', 'This asset already has an open transfer request.');
  }
  const assignment = await trx('asset_assignments').where('open_asset_id', asset.id).forUpdate()
    .first('id', 'employee_id', 'buh_id', 'division_id', 'department_id');
  const changes = [];
  const row = {
    asset_id: asset.id, from_assignment_id: assignment?.id ?? null, from_employee_id: assignment?.employee_id ?? null,
    from_buh_id: asset.buh_id, from_division_id: asset.division_id, from_department_id: asset.department_id,
    from_cost_center_id: asset.cost_center_id, from_location_id: asset.location_id,
    transfer_date: input.transferDate, transfer_reason: input.reason, status: 'requested',
    requested_by_user_id: context.actorUserId,
  };
  if (input.toEmployeeId != null) {
    if (!assignment) throw conflict('ASSET_TRANSFER_NOT_ASSIGNED', 'Only an assigned asset can move between employees. Use Assign for an available asset.');
    if (Number(assignment.employee_id) === input.toEmployeeId) throw conflict('ASSET_TRANSFER_SAME_EMPLOYEE', 'Choose a different employee.');
    const employee = await trx('employees as e').join('departments as d', 'd.id', 'e.department_id')
      .where('e.id', input.toEmployeeId).where('e.is_active', true).whereNull('e.exit_date').whereNull('e.archived_at')
      .first('e.id');
    if (!employee) throw conflict('ASSET_EMPLOYEE_INELIGIBLE', 'Choose an active employee with a department who has not exited.');
    row.to_employee_id = input.toEmployeeId;
    changes.push('employee');
  }
  if (input.toLocationId != null) {
    if (Number(asset.location_id) === input.toLocationId) throw conflict('ASSET_TRANSFER_SAME_LOCATION', 'Choose a different location.');
    if (!await trx('asset_locations').where({ id: input.toLocationId, status: 'active' }).first('id')) {
      throw conflict('ASSET_LOCATION_INACTIVE', 'Choose an active location.');
    }
    row.to_location_id = input.toLocationId;
    changes.push('location');
  }
  if (input.toDepartmentId != null) {
    if (Number(asset.department_id) === input.toDepartmentId && (input.toCostCenterId ?? null) === (asset.cost_center_id ?? null)) {
      throw conflict('ASSET_TRANSFER_SAME_DEPARTMENT', 'Choose a different owning department or cost center.');
    }
    const department = await eligibleDepartment(trx('departments as d'), 'd').where('d.id', input.toDepartmentId)
      .first('d.id', 'd.division_id', 'eligible_division.buh_id as buh_id');
    if (!department) throw conflict('ASSET_DEPARTMENT_INELIGIBLE', 'Choose an active department in an active division and BUH.');
    if (input.toCostCenterId != null) {
      const center = await eligibleCostCenter(trx('cost_centers as c'), 'c').where('c.id', input.toCostCenterId).first('c.department_id');
      if (!center) throw conflict('ASSET_COST_CENTER_INELIGIBLE', 'Choose an active cost center.');
      if (Number(center.department_id) !== input.toDepartmentId) {
        throw conflict('ASSET_COST_CENTER_MISMATCH', 'The cost center must belong to the selected department.');
      }
    }
    Object.assign(row, { to_department_id: department.id, to_division_id: department.division_id, to_buh_id: department.buh_id,
      to_cost_center_id: input.toCostCenterId ?? null });
    if (Number(department.buh_id) !== Number(asset.buh_id)) changes.push('buh');
    else if (Number(department.division_id) !== Number(asset.division_id)) changes.push('division');
    else changes.push('department');
  }
  row.transfer_type = transferType(changes);
  await requireApproverOtherThan(trx, 'transfer', context.actorUserId);
  const [id] = await trx('asset_transfers').insert(row);
  await audit(trx, context, 'asset_transfer_requested', asset.id, null, {
    transfer_id: Number(id), reference: transferReference(id), asset_code: asset.asset_code, transfer_type: row.transfer_type,
    to_employee_id: row.to_employee_id ?? null, to_location_id: row.to_location_id ?? null,
    to_department_id: row.to_department_id ?? null, transfer_date: input.transferDate, data_class: asset.data_class,
  }, input.reason);
  return (await readTransfers(trx, id))[0];
}

async function lockTransfer(trx, id) {
  const transfer = await trx('asset_transfers').where('id', id).forUpdate().first();
  if (!transfer) throw notFound('ASSET_TRANSFER_NOT_FOUND', 'The transfer request could not be found.');
  return transfer;
}

async function executeTransfer(trx, transfer, context) {
  const asset = await lockAsset(trx, transfer.asset_id);
  if (closedStatuses.includes(asset.status) || asset.status === 'retired') {
    throw conflict('ASSET_TRANSFER_STATUS', 'Retired or disposed assets cannot be transferred.');
  }
  const open = await trx('asset_assignments').where('open_asset_id', asset.id).forUpdate().first();
  if ((open?.id ?? null) !== (transfer.from_assignment_id ?? null)) {
    throw conflict('ASSET_TRANSFER_STALE', 'The asset custody changed after this request. Cancel it and submit a new transfer.');
  }
  const reference = transferReference(transfer.id);
  let toAssignmentId = null;
  const newLocation = transfer.to_location_id ?? asset.location_id;
  if (transfer.to_employee_id != null) {
    await trx('asset_assignments').where('id', open.id).update({
      status: 'transferred', ended_at: trx.raw('GREATEST(UTC_TIMESTAMP(3), assigned_at)'), ended_by_user_id: context.actorUserId,
      end_reason: 'Transferred (' + reference + ')',
    });
    [toAssignmentId] = await trx('asset_assignments').insert({
      asset_id: asset.id, employee_id: transfer.to_employee_id, assignment_type: open.assignment_type,
      assigned_at: trx.raw('UTC_TIMESTAMP(3)'), expected_return_date: open.expected_return_date, status: 'active',
      condition_at_handover: open.condition_at_handover, handover_remarks: 'Transferred from assignment #' + open.id + ' (' + reference + ')',
      location_id: newLocation, source_transfer_id: transfer.id, assigned_by_user_id: context.actorUserId,
    });
    const items = await trx('asset_assignment_items').where('assignment_id', open.id)
      .select('item_type', 'accessory_id', 'quantity', 'condition_at_handover');
    if (items.length) await trx('asset_assignment_items').insert(items.map(item => ({ ...item, assignment_id: toAssignmentId })));
  }
  const assetChanges = {};
  if (transfer.to_location_id != null) assetChanges.location_id = transfer.to_location_id;
  if (transfer.to_department_id != null) {
    Object.assign(assetChanges, { department_id: transfer.to_department_id, cost_center_id: transfer.to_cost_center_id });
  }
  if (Object.keys(assetChanges).length) {
    await trx('physical_assets').where('id', asset.id).update({ ...assetChanges, updated_by: context.actorUserId });
  }
  await trx('asset_transfers').where('id', transfer.id).update({
    status: 'completed', completed_at: trx.raw('UTC_TIMESTAMP(3)'), to_assignment_id: toAssignmentId,
  });
  await audit(trx, context, 'asset_transfer_completed', asset.id, {
    assignment_id: open?.id ?? null, employee_id: open?.employee_id ?? null, location_id: asset.location_id,
    department_id: asset.department_id, cost_center_id: asset.cost_center_id,
  }, {
    transfer_id: Number(transfer.id), reference, assignment_id: toAssignmentId == null ? open?.id ?? null : Number(toAssignmentId),
    employee_id: transfer.to_employee_id ?? open?.employee_id ?? null, ...assetChanges, data_class: asset.data_class,
  });
}

async function decideTransfer(trx, id, action, remarks, context) {
  await setActor(trx, remarks, context.actorUserId);
  const transfer = await lockTransfer(trx, id);
  if (action === 'cancel') {
    if (!['requested', 'approved'].includes(transfer.status)) throw conflict('ASSET_TRANSFER_STATUS', 'Only an open transfer can be cancelled.');
    if (Number(transfer.requested_by_user_id) !== Number(context.actorUserId) && context.role !== 'admin') {
      throw forbidden('ASSET_TRANSFER_CANCEL', 'Only the requester or an IT Admin can cancel this transfer.');
    }
    await trx('asset_transfers').where('id', id).update({ status: 'cancelled', remarks: remarks ?? 'Cancelled' });
  } else if (action === 'complete') {
    if (transfer.status !== 'approved') throw conflict('ASSET_TRANSFER_STATUS', 'Only an approved transfer can be completed.');
    if (isoDate(transfer.transfer_date) > utcToday()) {
      throw conflict('ASSET_TRANSFER_NOT_DUE', 'This transfer can be completed on or after its transfer date.');
    }
    await executeTransfer(trx, transfer, context);
  } else {
    if (transfer.status !== 'requested') throw conflict('ASSET_TRANSFER_STATUS', 'This transfer has already been decided.');
    await requireDecider(trx, 'transfer', context.actorUserId, transfer.requested_by_user_id);
    const status = action === 'approve' ? 'approved' : 'rejected';
    await trx('asset_transfers').where('id', id).update({
      status, approved_by_user_id: context.actorUserId, approved_at: trx.raw('UTC_TIMESTAMP(3)'), remarks,
    });
    await audit(trx, context, 'asset_transfer_' + status, transfer.asset_id, { status: transfer.status },
      { status, transfer_id: Number(id), reference: transferReference(id) }, remarks);
    // An approved transfer that is due takes effect at once; a future-dated one waits for Complete.
    if (status === 'approved' && isoDate(transfer.transfer_date) <= utcToday()) {
      await executeTransfer(trx, { ...transfer, status: 'approved' }, context);
    }
  }
  if (action === 'cancel') {
    await audit(trx, context, 'asset_transfer_cancelled', transfer.asset_id, { status: transfer.status },
      { status: 'cancelled', transfer_id: Number(id), reference: transferReference(id) }, remarks);
  }
  await setActor(trx, null, null);
  return (await readTransfers(trx, id))[0];
}

// ---------- disposals ----------
async function readDisposals(db, id) {
  const query = db('asset_disposals as d').join('physical_assets as a', 'a.id', 'd.asset_id')
    .select('d.*', 'a.asset_code', 'a.asset_name', 'a.serial_number', 'a.status as asset_status', 'a.data_class',
      'a.capitalized_cost', 'a.purchase_cost', 'a.currency as asset_currency',
      userName(db, 'rq', 'd.requested_by_user_id').as('requested_by_name'),
      userName(db, 'cp', 'd.completed_by_user_id').as('completed_by_name'),
      userName(db, 'sz', 'd.sanitized_by_user_id').as('sanitized_by_name'))
    .orderBy('d.created_at', 'desc').orderBy('d.id', 'desc');
  if (id != null) query.where('d.id', id);
  const rows = await query;
  const approvals = rows.length ? await db('asset_disposal_approvals as p').join('users as u', 'u.id', 'p.approver_user_id')
    .join('employees as e', 'e.id', 'u.employee_id').whereIn('p.disposal_id', rows.map(row => row.id))
    .select('p.*', 'e.full_name as approver_name').orderBy('p.approval_level') : [];
  const byDisposal = Map.groupBy(approvals, row => String(row.disposal_id));
  return rows.map(row => {
    const decisions = (byDisposal.get(String(row.id)) ?? []).map(entry => ({
      level: entry.approval_level, approverId: entry.approver_user_id, approver: entry.approver_name, decision: entry.decision,
      decidedAt: isoInstant(entry.decided_at), remarks: entry.remarks,
    }));
    return {
      id: Number(row.id), reference: disposalReference(row.id), assetId: row.asset_id, assetCode: row.asset_code,
      assetName: row.asset_name, serialNumber: row.serial_number, assetStatus: row.asset_status, isSample: row.data_class === SAMPLE_CLASS,
      reason: row.disposal_reason, method: row.disposal_method, condition: row.asset_condition,
      proposedDate: isoDate(row.requested_date), disposalDate: isoDate(row.disposal_date), currency: row.currency,
      purchaseCost: money(row.purchase_cost_at_disposal), accumulatedDepreciation: money(row.accumulated_depreciation_at_disposal),
      bookValue: money(row.book_value_at_disposal), saleValue: money(row.sale_value), charges: money(row.disposal_charges),
      gainLoss: row.book_value_at_disposal == null ? null : money(row.gain_loss), buyerOrRecipient: row.buyer_or_recipient,
      dataSanitizationRequired: Boolean(row.data_sanitization_required), sanitizedAt: isoInstant(row.data_sanitized_at),
      sanitizationMethod: row.sanitization_method, sanitizationCertificateRef: row.sanitization_certificate_ref,
      sanitizedBy: row.sanitized_by_name ?? null, status: row.status, requestedById: row.requested_by_user_id,
      requestedBy: row.requested_by_name ?? null, completedBy: row.completed_by_name ?? null, completedAt: isoInstant(row.completed_at),
      remarks: row.remarks, createdAt: isoInstant(row.created_at), approvals: decisions,
      approvedBy: decisions.find(entry => entry.decision === 'approved')?.approver ?? null,
    };
  });
}

async function createDisposal(trx, input, context) {
  await setActor(trx, null, context.actorUserId);
  const asset = await lockAsset(trx, input.assetId);
  if (asset.status === 'disposed') throw conflict('ASSET_DISPOSED', 'Disposed assets are read-only.');
  if (await trx('asset_assignments').where('open_asset_id', asset.id).first('id')) {
    throw conflict('ASSET_DISPOSAL_ASSIGNED', 'Record a return before requesting disposal of an assigned asset (PRD §5.13).');
  }
  if (await trx('asset_disposals').where('live_asset_id', asset.id).forUpdate().first('id')) {
    throw conflict('ASSET_DISPOSAL_OPEN', 'This asset already has an open disposal request.');
  }
  if (await trx('asset_transfers').where('open_asset_id', asset.id).first('id')) {
    throw conflict('ASSET_TRANSFER_OPEN', 'Cancel or complete the open transfer before requesting disposal.');
  }
  await requireApproverOtherThan(trx, 'disposal', context.actorUserId);
  const [id] = await trx('asset_disposals').insert({
    asset_id: asset.id, disposal_reason: input.reason, disposal_method: input.method, asset_condition: input.condition,
    requested_date: input.proposedDate, currency: asset.currency, sale_value: input.saleValue, disposal_charges: input.charges,
    buyer_or_recipient: input.buyer, data_sanitization_required: input.sanitizationRequired, status: 'requested',
    requested_by_user_id: context.actorUserId, remarks: input.remarks,
  });
  await trx('asset_disposals').where('id', id).update({ status: 'pending_approval', updated_at: trx.raw('UTC_TIMESTAMP(3)') });
  await audit(trx, context, 'asset_disposal_submitted', asset.id, null, {
    disposal_id: Number(id), reference: disposalReference(id), asset_code: asset.asset_code, method: input.method,
    proposed_date: input.proposedDate, expected_sale_value: input.saleValue, expected_charges: input.charges,
    data_sanitization_required: input.sanitizationRequired, data_class: asset.data_class,
  }, input.reason);
  return (await readDisposals(trx, id))[0];
}

async function lockDisposal(trx, id) {
  const disposal = await trx('asset_disposals').where('id', id).forUpdate().first();
  if (!disposal) throw notFound('ASSET_DISPOSAL_NOT_FOUND', 'The disposal request could not be found.');
  return disposal;
}

async function decideDisposal(trx, id, action, remarks, context) {
  const disposal = await lockDisposal(trx, id);
  if (action === 'cancel') {
    if (!['requested', 'pending_approval', 'approved'].includes(disposal.status)) {
      throw conflict('ASSET_DISPOSAL_STATUS', 'Only an open disposal request can be cancelled.');
    }
    if (Number(disposal.requested_by_user_id) !== Number(context.actorUserId) && context.role !== 'admin') {
      throw forbidden('ASSET_DISPOSAL_CANCEL', 'Only the requester or an IT Admin can cancel this disposal request.');
    }
    await trx('asset_disposals').where('id', id).update({ status: 'cancelled', updated_at: trx.raw('UTC_TIMESTAMP(3)'),
      remarks: [disposal.remarks, 'Cancelled: ' + (remarks ?? 'no remarks')].filter(Boolean).join('\n').slice(0, 1000) });
  } else {
    if (disposal.status !== 'pending_approval') throw conflict('ASSET_DISPOSAL_STATUS', 'This disposal request is not awaiting approval.');
    await requireDecider(trx, 'disposal', context.actorUserId, disposal.requested_by_user_id);
    const decision = action === 'approve' ? 'approved' : 'rejected';
    // Level 1 is the configured approval; the database refuses approval while any recorded level is not approved.
    await trx('asset_disposal_approvals').insert({
      disposal_id: id, approval_level: 1, approver_user_id: context.actorUserId, decision,
      decided_at: trx.raw('UTC_TIMESTAMP(3)'), remarks,
    });
    await trx('asset_disposals').where('id', id).update({ status: decision, updated_at: trx.raw('UTC_TIMESTAMP(3)') });
  }
  const status = action === 'cancel' ? 'cancelled' : action === 'approve' ? 'approved' : 'rejected';
  await audit(trx, context, 'asset_disposal_' + status, disposal.asset_id, { status: disposal.status },
    { status, disposal_id: Number(id), reference: disposalReference(id) }, remarks);
  return (await readDisposals(trx, id))[0];
}

async function completeDisposal(trx, id, input, context) {
  const disposal = await lockDisposal(trx, id);
  if (disposal.status !== 'approved') throw conflict('ASSET_DISPOSAL_STATUS', 'Only an approved disposal can be completed.');
  const asset = await lockAsset(trx, disposal.asset_id);
  if (await trx('asset_assignments').where('open_asset_id', asset.id).first('id')) {
    throw conflict('ASSET_DISPOSAL_ASSIGNED', 'Record a return before completing the disposal.');
  }
  if (disposal.data_sanitization_required && (!input.sanitizedDate || !input.sanitizationMethod)) {
    throw invalid('Enter the sanitization date and method: this disposal requires data sanitization (PRD §5.15).');
  }
  const posted = await trx('asset_depreciation_entries').where('asset_id', asset.id).sum({ total: 'depreciation_amount' }).first()
    .catch(() => null);
  const accumulated = posted?.total == null ? null : Number(posted.total).toFixed(2);
  await trx('asset_disposals').where('id', id).update({
    status: 'completed', disposal_date: input.disposalDate, book_value_at_disposal: input.bookValue,
    purchase_cost_at_disposal: asset.capitalized_cost ?? asset.purchase_cost, accumulated_depreciation_at_disposal: accumulated,
    sale_value: input.saleValue ?? disposal.sale_value, disposal_charges: input.charges ?? disposal.disposal_charges,
    buyer_or_recipient: input.buyer ?? disposal.buyer_or_recipient,
    data_sanitized_at: input.sanitizedDate ? input.sanitizedDate + ' 00:00:00.000' : null,
    sanitization_method: input.sanitizationMethod, sanitization_certificate_ref: input.sanitizationCertificateRef,
    sanitized_by_user_id: input.sanitizedDate ? context.actorUserId : null,
    completed_by_user_id: context.actorUserId, completed_at: trx.raw('UTC_TIMESTAMP(3)'), updated_at: trx.raw('UTC_TIMESTAMP(3)'),
    remarks: [disposal.remarks, input.remarks].filter(Boolean).join('\n').slice(0, 1000) || null,
  });
  const reason = 'Disposed under ' + disposalReference(id);
  if (asset.status !== 'retired') {
    await setActor(trx, 'Retired for disposal ' + disposalReference(id), context.actorUserId);
    await trx('physical_assets').where('id', asset.id).update({ status: 'retired', updated_by: context.actorUserId });
  }
  await setActor(trx, reason, context.actorUserId);
  await trx('physical_assets').where('id', asset.id).update({
    status: 'disposed', disposal_date: input.disposalDate, updated_by: context.actorUserId,
  });
  await setActor(trx, null, null);
  await audit(trx, context, 'asset_disposal_completed', asset.id, { status: asset.status }, {
    status: 'disposed', disposal_id: Number(id), reference: disposalReference(id), disposal_date: input.disposalDate,
    book_value: input.bookValue, sale_value: input.saleValue ?? money(disposal.sale_value),
    charges: input.charges ?? money(disposal.disposal_charges), data_class: asset.data_class,
  });
  return (await readDisposals(trx, id))[0];
}

// ---------- service ----------
function translate(error) {
  if (error instanceof AuthError) return error;
  if (error.code === 'ER_DUP_ENTRY') {
    const message = String(error.sqlMessage ?? '');
    if (message.includes('uq_asset_transfers_open')) return conflict('ASSET_TRANSFER_OPEN', 'This asset already has an open transfer request.');
    if (message.includes('uq_asset_disposals_live')) return conflict('ASSET_DISPOSAL_OPEN', 'This asset already has an open disposal request.');
    if (message.includes('uq_asset_assignments_open')) return conflict('ASSET_ALREADY_ASSIGNED', 'This asset is already assigned.');
  }
  if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
    return conflict('ASSET_APPROVAL_WRITE_CONFLICT', 'Another change was in progress. Refresh and try again.');
  }
  // Database triggers are the final guard (status transitions, approval-before-disposal, immutability).
  if (error.sqlState === '45000') return conflict('ASSET_STATUS_RULE', error.sqlMessage ?? 'This change is not allowed.');
  if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
    return new AuthError(503, 'PHYSICAL_ASSET_SCHEMA_UNAVAILABLE', 'The physical asset tables are unavailable. Run the Phase 2 migrations.');
  }
  return error;
}

function createPhysicalAssetApprovalService({ database = getDatabase } = {}) {
  const run = async work => { try { return await work(); } catch (error) { throw translate(error); } };
  const read = work => run(() => database().transaction(work, { readOnly: true }));
  const write = work => run(() => database().transaction(work));

  return {
    async overview(actor) {
      return read(async trx => {
        const settings = await readSettings(trx);
        const [transferApprovers, disposalApprovers] = await Promise.all([
          activeApprovers(trx, 'transfer'), activeApprovers(trx, 'disposal'),
        ]);
        const userId = Number(actor.id);
        const summary = approvers => ({
          configured: approvers.length > 0,
          canApprove: approvers.includes(userId),
          canRequest: hasIndependentApprover(approvers, userId),
        });
        return {
          transferApproval: summary(transferApprovers),
          disposalApproval: summary(disposalApprovers),
          revision: settings.revision, userId,
        };
      });
    },
    settings: () => read(async trx => ({ ...await readSettings(trx), eligibleApprovers: await eligibleApprovers(trx) })),
    saveSettings: (input, context) => write(async trx => {
      const values = readSettingsInput(input);
      const current = await readSettings(trx, { lock: true });
      if (current.revision !== values.expectedRevision) {
        throw conflict('ASSET_APPROVAL_SETTINGS_CHANGED', 'The approval settings changed. Refresh and try again.');
      }
      const eligible = new Set((await eligibleApprovers(trx)).map(row => row.id));
      const chosen = [...values.transferApproverUserIds, ...values.disposalApproverUserIds];
      if (chosen.some(id => !eligible.has(id))) {
        throw invalid('Approvers must be active IT Admin accounts. Business Users and IT Managers cannot approve asset transfers or disposals.');
      }
      const value = JSON.stringify({ transferApproverUserIds: values.transferApproverUserIds,
        disposalApproverUserIds: values.disposalApproverUserIds });
      const revision = current.revision + 1;
      const row = { setting_value: value, revision, updated_by: context.actorUserId, updated_at: trx.raw('UTC_TIMESTAMP(3)') };
      if (current.revision === 0) await trx('app_settings').insert({ setting_key: SETTINGS_KEY, ...row });
      else await trx('app_settings').where('setting_key', SETTINGS_KEY).update(row);
      await writeAuditEvent(trx, { actorUserId: context.actorUserId, ipAddress: context.ipAddress, module: 'settings',
        action: 'physical_asset_approvers_updated', previousValues: { transferApproverUserIds: current.transferApproverUserIds,
          disposalApproverUserIds: current.disposalApproverUserIds }, newValues: JSON.parse(value) });
      return { ...await readSettings(trx), eligibleApprovers: await eligibleApprovers(trx) };
    }),
    listTransfers: () => read(trx => readTransfers(trx)),
    createTransfer: (input, context) => write(trx => createTransfer(trx, readTransferInput(input), context)),
    decideTransfer: (id, action, input, context) => write(trx => decideTransfer(trx, pathId(id, 'transfer request'), action,
      readRemarks(input, { required: action === 'reject' }), context)),
    listDisposals: () => read(trx => readDisposals(trx)),
    createDisposal: (input, context) => write(trx => createDisposal(trx, readDisposalInput(input), context)),
    decideDisposal: (id, action, input, context) => write(trx => decideDisposal(trx, pathId(id, 'disposal request'), action,
      readRemarks(input, { required: action === 'reject' }), context)),
    completeDisposal: (id, input, context) => write(trx => completeDisposal(trx, pathId(id, 'disposal request'),
      readCompletionInput(input), context)),
  };
}

module.exports = { createPhysicalAssetApprovalService, SETTINGS_KEY, disposalMethods };
