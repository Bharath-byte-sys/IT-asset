'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { fields, invalid, pathId } = require('./physical-asset.validation.js');

const moduleName = 'physical_assets';
const auditPrefix = 'asset_clearance_';
const unresolved = ['pending', 'missing', 'damaged'];
const resolved = ['returned', 'exception', 'written_off'];
const notFound = () => new AuthError(404, 'ASSET_CLEARANCE_NOT_FOUND', 'The physical asset clearance could not be found.');
const employeeMissing = () => new AuthError(404, 'ASSET_CLEARANCE_EMPLOYEE_NOT_FOUND', 'The employee could not be found.');
const conflict = (code, message) => new AuthError(409, code, message);
const dateOnly = value => value == null ? null : (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);
const instant = value => value == null ? null : value instanceof Date ? value.toISOString() : new Date(String(value).replace(' ', 'T') + 'Z').toISOString();
const stringId = value => value == null ? null : String(value);

function parseDate(value) {
  const date = fields.date(value, 'the exit date', { required: true });
  if (date < '1000-01-01') throw invalid('Use an exit date in year 1000 or later.');
  return date;
}

function readClearanceInput(input, creating = false) {
  const values = fields.body(input, creating ? ['employeeId', 'exitDate', 'remarks'] : ['exitDate', 'remarks']);
  return {
    ...(creating && { employeeId: fields.id(values.employeeId, 'an employee', { required: true }) }),
    exitDate: parseDate(values.exitDate), remarks: fields.longText(values.remarks, 'Clearance remarks', 500),
  };
}

function readReason(input, label) {
  const values = fields.body(input, ['reason']);
  const reason = fields.longText(values.reason, label, 500);
  if (!reason) throw invalid('Enter ' + label.toLowerCase() + '.');
  return reason;
}

function itemPathId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/u.test(value) || BigInt(value) > 18446744073709551615n) throw notFound();
  return value;
}

function byId(db, id) {
  return db('employee_asset_clearances').where('id', id);
}

function pendingQuery(db, employeeId) {
  return db('employee_asset_clearances').where('open_employee_id', employeeId);
}

// Integration callers hold the employee row lock before using any of the clearance helpers.
function pendingClearanceForEmployee(trx, employeeId) {
  return pendingQuery(trx, employeeId).forUpdate().first('id', 'employee_id', 'exit_date', 'status');
}

function officialOpenAssignments(db) {
  return db('asset_assignments as aa').join('physical_assets as a', 'a.id', 'aa.asset_id')
    .where('aa.data_class', 'official').where('a.data_class', 'official').whereNotNull('aa.open_asset_id');
}

function currentAssignments(db, employeeId) {
  return officialOpenAssignments(db).where('aa.employee_id', employeeId).orderBy('aa.id');
}

function officialReturns(db) {
  return db('asset_returns as r').join('asset_assignments as aa', 'aa.id', 'r.assignment_id').join('physical_assets as a', 'a.id', 'r.asset_id')
    .where({ 'a.data_class': 'official', 'aa.data_class': 'official' });
}

function unresolvedReturnFindings(db) {
  const missing = db('asset_return_items as ri').select(db.raw('1'))
    .where('ri.return_id', db.ref('r.id')).where('ri.quantity_missing', '>', 0);
  const documented = db('employee_asset_clearance_items as ci').join('employee_asset_clearances as c', 'c.id', 'ci.clearance_id')
    .select(db.raw('1')).where('ci.return_id', db.ref('r.id')).where('ci.assignment_id', db.ref('r.assignment_id'))
    .where('ci.asset_id', db.ref('r.asset_id')).where('c.employee_id', db.ref('r.employee_id'))
    .whereIn('ci.outcome', resolved).whereNotNull('ci.resolved_at').whereNotNull('ci.resolved_by_user_id');
  return officialReturns(db)
    .where(group => group.where('r.return_status', 'partial').orWhere('r.physical_condition', 'damaged').orWhere('r.outcome_status', 'damaged')
      .orWhereRaw("REGEXP_LIKE(COALESCE(r.damage_details, ''), '[^[:space:]]')").orWhereExists(missing))
    .whereNotExists(documented);
}

function readReturnFindings(db, employeeId) {
  return unresolvedReturnFindings(db).where('r.employee_id', employeeId).orderBy('r.id', 'desc')
    .select('r.id as return_id', 'r.assignment_id', 'r.asset_id', 'r.return_date', 'r.return_status', 'r.physical_condition',
      'r.outcome_status', 'r.damage_details', 'r.received_by_user_id', 'r.recorded_at',
      'aa.assigned_at', 'aa.status as assignment_status', 'a.asset_code', 'a.asset_name', 'a.serial_number',
      db('asset_return_items as ri').where('ri.return_id', db.ref('r.id')).sum('ri.quantity_missing').as('missing_quantity'));
}

function mergeChecklist(assignments, findings) {
  const byAssignment = new Map(assignments.map(row => [String(row.assignment_id), row]));
  const seen = new Set();
  for (const row of findings) {
    const assignment = String(row.assignment_id);
    if (seen.has(assignment)) continue;
    seen.add(assignment);
    byAssignment.set(assignment, { ...row, outcome: clearanceOutcomeForReturn(row) });
  }
  return [...byAssignment.values()];
}

async function lockEmployee(trx, employeeId) {
  const employee = await trx('employees').where('id', employeeId).forUpdate().first('id', 'exit_date');
  if (!employee) throw employeeMissing();
  return employee;
}

function employeeView(row) {
  return { id: Number(row.id), code: row.employee_code, name: row.full_name, isActive: Boolean(row.is_active), exitDate: dateOnly(row.exit_date) };
}

async function readEmployees(db) {
  const employees = await db('employees as e').where(function eligible() {
    this.where(group => group.where('e.is_active', true).whereNull('e.archived_at'))
      .orWhereNotNull('e.exit_date')
      .orWhereExists(officialOpenAssignments(db).select(db.raw('1')).where('aa.employee_id', db.ref('e.id')))
      .orWhereExists(unresolvedReturnFindings(db).select(db.raw('1')).where('r.employee_id', db.ref('e.id')))
      .orWhereExists(db('employee_asset_clearances as c').select(db.raw('1')).where('c.employee_id', db.ref('e.id')));
  }).select('e.id', 'e.employee_code', 'e.full_name', 'e.is_active', 'e.exit_date').orderBy('e.full_name').orderBy('e.id');
  return employees.map(employeeView);
}

async function audit(trx, clearanceId, context, event, previousValues, newValues, remarks) {
  if (!context?.actorUserId) return;
  await writeAuditEvent(trx, {
    actorUserId: context.actorUserId, ipAddress: context.ipAddress, module: moduleName,
    action: auditPrefix + event, recordId: Number(clearanceId), previousValues, newValues, remarks,
  });
}

async function syncClearanceForEmployee(trx, employeeId, context) {
  const clearance = await pendingClearanceForEmployee(trx, employeeId);
  if (!clearance) return;
  const assignments = await currentAssignments(trx, employeeId).select('aa.id as assignment_id', 'aa.asset_id').forUpdate();
  const candidates = mergeChecklist(assignments, await readReturnFindings(trx, employeeId));
  if (!candidates.length) return;
  const items = trx('employee_asset_clearance_items').where('clearance_id', clearance.id);
  const saved = await items.clone().whereIn('assignment_id', candidates.map(row => row.assignment_id))
    .forUpdate().select('id', 'assignment_id', 'return_id', 'outcome');
  const existing = new Map(saved.map(row => [String(row.assignment_id), row]));
  const added = [];
  const linked = [];
  for (const row of candidates) {
    const item = existing.get(String(row.assignment_id));
    const finding = row.return_id == null ? {} : {
      outcome: row.outcome, return_id: row.return_id, resolved_by_user_id: row.received_by_user_id, resolved_at: row.recorded_at,
    };
    if (!item) {
      added.push({ clearance_id: clearance.id, asset_id: row.asset_id, assignment_id: row.assignment_id, ...finding });
    } else if (finding.return_id != null && item.return_id == null && unresolved.includes(item.outcome)) {
      await items.clone().where('id', item.id).update(finding);
      linked.push(row);
    }
  }
  if (added.length) await trx('employee_asset_clearance_items').insert(added);
  if (added.length || linked.length) {
    await audit(trx, clearance.id, context, 'checklist_updated', null, {
      assignmentIds: added.map(row => String(row.assignment_id)),
      returnFindings: [...added, ...linked].filter(row => row.return_id != null)
        .map(row => ({ assignmentId: String(row.assignment_id), returnId: String(row.return_id), outcome: row.outcome })),
    });
  }
}

function clearanceOutcomeForReturn(evidence) {
  if (evidence.return_status === 'partial' || Number(evidence.missing_quantity ?? 0) > 0) return 'missing';
  if (evidence.physical_condition === 'damaged' || evidence.outcome_status === 'damaged' || evidence.damage_details?.trim()) return 'damaged';
  return 'returned';
}

async function syncClearanceAfterReturn(trx, { employeeId, assignmentId, assetId, returnId, actorUserId, ipAddress }) {
  const clearance = await pendingClearanceForEmployee(trx, employeeId);
  if (!clearance) return;
  const evidence = await officialReturns(trx)
    .where({ 'r.id': returnId, 'r.employee_id': employeeId, 'r.asset_id': assetId, 'r.assignment_id': assignmentId })
    .first('r.return_status', 'r.physical_condition', 'r.outcome_status', 'r.damage_details',
      trx('asset_return_items as ri').where('ri.return_id', trx.ref('r.id')).sum('ri.quantity_missing').as('missing_quantity'));
  if (!evidence) return;
  const matchItem = trx('employee_asset_clearance_items').where({ clearance_id: clearance.id, assignment_id: assignmentId });
  const existing = await matchItem.clone().forUpdate().first('id', 'outcome', 'return_id');
  if (existing?.return_id != null) return;
  const outcome = clearanceOutcomeForReturn(evidence);
  const values = { outcome, return_id: returnId, resolved_by_user_id: actorUserId, resolved_at: trx.raw('UTC_TIMESTAMP(3)') };
  let itemId = existing?.id;
  if (existing) {
    await matchItem.update(values);
  } else {
    [itemId] = await trx('employee_asset_clearance_items').insert({ ...values, clearance_id: clearance.id, assignment_id: assignmentId, asset_id: assetId });
  }
  await audit(trx, clearance.id, { actorUserId, ipAddress }, 'return_recorded', { outcome: existing?.outcome ?? null },
    { itemId: String(itemId), assignmentId: String(assignmentId), returnId: String(returnId), outcome });
}

async function assertExitClearanceReady(trx, employeeId) {
  const pending = await pendingClearanceForEmployee(trx, employeeId);
  if (pending) {
    throw conflict('ASSET_CLEARANCE_PENDING', 'Finish the pending physical asset clearance before recording the employee exit.');
  }
  if (await unresolvedReturnFindings(trx).where('r.employee_id', employeeId).first('r.id')) {
    throw conflict('ASSET_CLEARANCE_OUTSTANDING', 'Resolve recorded missing or damaged physical asset returns before recording the employee exit.');
  }
  const outstanding = await currentAssignments(trx, employeeId).select('aa.id').forUpdate();
  if (!outstanding.length) return;

  const clearance = await trx('employee_asset_clearances').where({ employee_id: employeeId, status: 'cleared_with_exception' })
    .orderBy('id', 'desc').forUpdate().first('id', 'exception_reason', 'exception_approved_by_user_id', 'exception_approved_at');
  if (clearance?.exception_reason?.trim() && clearance.exception_approved_by_user_id != null && clearance.exception_approved_at != null) {
    const authorized = await trx('employee_asset_clearance_items')
      .where({ clearance_id: clearance.id, outcome: 'exception', resolved_by_user_id: clearance.exception_approved_by_user_id })
      .whereNotNull('resolved_at').whereIn('assignment_id', outstanding.map(assignment => assignment.id)).forUpdate().pluck('assignment_id');
    if (new Set(authorized.map(String)).size === outstanding.length) return;
  }
  throw conflict('ASSET_CLEARANCE_OUTSTANDING', 'Return the outstanding physical assets or record an authorized physical asset clearance exception before recording the employee exit.');
}

const person = (db, alias, column) => db('users as ' + alias + 'u').join('employees as ' + alias + 'e', alias + 'e.id', alias + 'u.employee_id')
  .where(alias + 'u.id', db.ref(column)).select(alias + 'e.full_name').limit(1);
const byClearance = rows => Map.groupBy(rows, row => String(row.clearance_id));

function itemView(row, missingRows = []) {
  return {
    id: stringId(row.id), assetId: Number(row.asset_id), assetCode: row.asset_code, assetName: row.asset_name,
    serialNumber: row.serial_number, assignmentId: String(row.assignment_id), assignedAt: instant(row.assigned_at),
    assignmentStatus: row.assignment_status, outcome: row.outcome ?? 'pending', returnId: stringId(row.return_id),
    returnDate: dateOnly(row.return_date), returnStatus: row.return_status ?? null, condition: row.physical_condition ?? null,
    damageDetails: row.damage_details ?? null, remarks: row.remarks ?? null,
    missingItems: missingRows.map(item => ({ name: item.name, quantity: Number(item.quantity_missing) })),
    resolvedBy: row.resolved_by_name ?? null, resolvedAt: instant(row.resolved_at),
  };
}

async function missingAccessoriesByReturn(db, items) {
  const ids = [...new Set(items.map(item => item.return_id).filter(id => id != null))];
  if (!ids.length) return new Map();
  const rows = await db('asset_return_items as r').join('asset_assignment_items as ai', 'ai.id', 'r.assignment_item_id')
    .leftJoin('asset_accessories as ac', 'ac.id', 'ai.accessory_id').leftJoin('physical_assets as linked', 'linked.id', 'ai.linked_asset_id')
    .whereIn('r.return_id', ids).where('r.quantity_missing', '>', 0)
    .select('r.return_id', 'r.quantity_missing', db.raw('COALESCE(ac.accessory_name, linked.asset_name) AS name'))
    .orderBy('r.id');
  return Map.groupBy(rows, row => String(row.return_id));
}

function jsonObject(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

async function readClearances(db, id) {
  const query = db('employee_asset_clearances as c').join('employees as e', 'e.id', 'c.employee_id')
    .select('c.*', 'e.full_name as employee_name', 'e.employee_code',
      person(db, 'i', 'c.initiated_by_user_id').as('initiated_by_name'),
      person(db, 'cl', 'c.cleared_by_user_id').as('cleared_by_name'),
      person(db, 'x', 'c.exception_approved_by_user_id').as('exception_by_name'))
    .orderBy('c.initiated_at', 'desc').orderBy('c.id', 'desc');
  if (id != null) query.where('c.id', id);
  const clearances = await query;
  if (!clearances.length) return [];
  const ids = clearances.map(clearance => clearance.id);
  const [items, history] = await Promise.all([
    db('employee_asset_clearance_items as i').join('physical_assets as a', 'a.id', 'i.asset_id')
      .join('asset_assignments as aa', 'aa.id', 'i.assignment_id').leftJoin('asset_returns as r', 'r.id', 'i.return_id')
      .whereIn('i.clearance_id', ids).select('i.*', 'a.asset_code', 'a.asset_name', 'a.serial_number', 'aa.assigned_at', 'aa.status as assignment_status',
        'r.return_date', 'r.return_status', 'r.physical_condition', 'r.damage_details', person(db, 'ir', 'i.resolved_by_user_id').as('resolved_by_name'))
      .orderBy('a.asset_code').orderBy('i.id'),
    db('audit_logs as log').leftJoin('users as u', 'u.id', 'log.actor_user_id').leftJoin('employees as e', 'e.id', 'u.employee_id')
      .where('log.module', moduleName).whereRaw("log.action LIKE ? ESCAPE '!'", ['asset!_clearance!_%'])
      .whereIn('log.record_id', ids).select('log.id', 'log.record_id as clearance_id', 'log.action', 'log.occurred_at', 'log.remarks',
        'log.previous_values', 'log.new_values', 'e.full_name as actor_name').orderBy('log.occurred_at').orderBy('log.id'),
  ]);

  const itemsByClearance = byClearance(items);
  const missingByReturn = await missingAccessoriesByReturn(db, items);
  const historyByClearance = byClearance(history.filter(row => row.action.startsWith(auditPrefix)));
  return clearances.map(row => {
    const id = String(row.id);
    const checklist = (itemsByClearance.get(id) ?? []).map(item => itemView(item, missingByReturn.get(String(item.return_id))));
    return {
      id: Number(row.id), employeeId: Number(row.employee_id), employeeCode: row.employee_code, employeeName: row.employee_name,
      exitDate: dateOnly(row.exit_date), status: row.status, remarks: row.remarks, initiatedBy: row.initiated_by_name,
      initiatedAt: instant(row.initiated_at), clearedBy: row.cleared_by_name, clearedAt: instant(row.cleared_at),
      exceptionReason: row.exception_reason, exceptionApprovedBy: row.exception_by_name,
      exceptionApprovedAt: instant(row.exception_approved_at), items: checklist,
      outstandingCount: checklist.filter(item => unresolved.includes(item.outcome)).length,
      history: (historyByClearance.get(id) ?? []).map(event => ({
        id: String(event.id), action: event.action.slice(auditPrefix.length), date: instant(event.occurred_at), actor: event.actor_name,
        remarks: event.remarks, previous: jsonObject(event.previous_values), changes: jsonObject(event.new_values),
      })),
    };
  });
}

async function getClearance(db, id) {
  const [item] = await readClearances(db, id);
  if (!item) throw notFound();
  return item;
}

async function employeePreview(db, id) {
  const employee = await db('employees').where('id', id).first('id', 'employee_code', 'full_name', 'is_active', 'exit_date');
  if (!employee) throw employeeMissing();
  const [open, assigned, findings] = await Promise.all([
    pendingQuery(db, id).first('id'),
    currentAssignments(db, id).select('aa.id as assignment_id', 'aa.asset_id', 'aa.assigned_at', 'aa.status as assignment_status',
      'a.asset_code', 'a.asset_name', 'a.serial_number'),
    readReturnFindings(db, id),
  ]);
  const checklist = mergeChecklist(assigned, findings);
  const missingByReturn = await missingAccessoriesByReturn(db, checklist);
  return { employee: employeeView(employee), pending: open ? await getClearance(db, open.id) : null,
    assignments: checklist.map(row => itemView(row, missingByReturn.get(String(row.return_id)))) };
}

function requireMatchingExitDate(employee, exitDate) {
  if (employee.exit_date && dateOnly(employee.exit_date) !== exitDate) {
    throw conflict('ASSET_CLEARANCE_EXIT_DATE', 'Use the employee’s recorded HR exit date for this clearance.');
  }
}

async function createClearance(trx, input, context) {
  const employee = await lockEmployee(trx, input.employeeId);
  requireMatchingExitDate(employee, input.exitDate);
  const pending = await pendingClearanceForEmployee(trx, employee.id);
  if (pending) {
    if (dateOnly(pending.exit_date) !== input.exitDate) throw conflict('ASSET_CLEARANCE_ALREADY_OPEN', 'Update the employee’s existing pending clearance.');
    await syncClearanceForEmployee(trx, employee.id, context);
    return getClearance(trx, pending.id);
  }
  const completed = await trx('employee_asset_clearances').where({ employee_id: employee.id, exit_date: input.exitDate })
    .whereIn('status', ['cleared', 'cleared_with_exception']).orderBy('id', 'desc').first('id');
  if (completed && !await unresolvedReturnFindings(trx).where('r.employee_id', employee.id).first('r.id')) {
    const assignments = await currentAssignments(trx, employee.id).select('aa.id').forUpdate();
    const alreadyExcepted = assignments.length && await trx('employee_asset_clearance_items')
      .where({ clearance_id: completed.id, outcome: 'exception' })
      .whereIn('assignment_id', assignments.map(assignment => assignment.id)).pluck('assignment_id');
    if (!assignments.length || alreadyExcepted.length === assignments.length) return getClearance(trx, completed.id);
  }
  const [id] = await trx('employee_asset_clearances').insert({
    employee_id: employee.id, exit_date: input.exitDate, remarks: input.remarks, initiated_by_user_id: context.actorUserId,
  });
  await audit(trx, id, context, 'created', null, { employeeId: input.employeeId, exitDate: input.exitDate, status: 'pending' }, input.remarks);
  await syncClearanceForEmployee(trx, employee.id, context);
  return getClearance(trx, id);
}

async function lockClearance(trx, id) {
  const reference = await byId(trx, id).first('employee_id');
  if (!reference) throw notFound();
  const employee = await lockEmployee(trx, reference.employee_id);
  const clearance = await byId(trx, id).forUpdate().first();
  if (!clearance) throw notFound();
  if (clearance.status !== 'pending') throw conflict('ASSET_CLEARANCE_READ_ONLY', 'Finished physical asset clearances are read-only.');
  return { employee, clearance };
}

async function updateClearance(trx, id, input, context) {
  const { employee, clearance } = await lockClearance(trx, id);
  requireMatchingExitDate(employee, input.exitDate);
  if (input.exitDate !== dateOnly(clearance.exit_date) || input.remarks !== clearance.remarks) {
    await byId(trx, id).update({ exit_date: input.exitDate, remarks: input.remarks });
    await audit(trx, id, context, 'updated', { exitDate: dateOnly(clearance.exit_date), remarks: clearance.remarks }, input, input.remarks);
  }
  await syncClearanceForEmployee(trx, employee.id, context);
  return getClearance(trx, id);
}

async function completeClearance(trx, id, context, exception = null) {
  const { employee } = await lockClearance(trx, id);
  await syncClearanceForEmployee(trx, employee.id, context);
  const open = await trx('employee_asset_clearance_items').where('clearance_id', id).whereIn('outcome', unresolved)
    .orderBy('id').forUpdate().select('id', 'assignment_id', 'asset_id', 'outcome', 'remarks', 'return_id');
  const assignments = await currentAssignments(trx, employee.id).select('aa.id').forUpdate();
  const unresolvedAssignments = new Set(open.map(item => String(item.assignment_id)));
  if (assignments.some(assignment => !unresolvedAssignments.has(String(assignment.id)))) {
    throw conflict('ASSET_CLEARANCE_CUSTODY_CHANGED', 'The checklist and current custody disagree. Review the affected assignments before completing clearance.');
  }
  const unlinkedReturn = await unresolvedReturnFindings(trx).where('r.employee_id', employee.id)
    .whereNotIn('r.id', open.map(item => item.return_id).filter(returnId => returnId != null)).first('r.id');
  if (unlinkedReturn) {
    throw conflict('ASSET_CLEARANCE_CUSTODY_CHANGED', 'Review the unresolved return evidence before completing clearance.');
  }
  if (!exception && open.length) {
    throw conflict('ASSET_CLEARANCE_OUTSTANDING', 'Return or resolve every outstanding, missing, and damaged item before completing clearance.');
  }
  if (exception && !open.length) throw conflict('ASSET_CLEARANCE_EXCEPTION_UNNEEDED', 'All items are resolved. Complete clearance without an exception.');

  const now = trx.raw('UTC_TIMESTAMP(3)');
  const status = exception ? 'cleared_with_exception' : 'cleared';
  const actor = context.actorUserId;
  if (exception) {
    await trx('employee_asset_clearance_items').where('clearance_id', id).whereIn('id', open.map(item => item.id)).update({
      outcome: 'exception', resolved_by_user_id: actor, resolved_at: now, remarks: exception,
    });
  }
  await byId(trx, id).update({
    status, cleared_by_user_id: actor, cleared_at: now,
    ...(exception && { exception_reason: exception, exception_approved_by_user_id: actor, exception_approved_at: now }),
  });
  await audit(trx, id, context, status, { status: 'pending', outstanding: open }, { status, exception }, exception);
  return getClearance(trx, id);
}

async function cancelClearance(trx, id, reason, context) {
  const { employee } = await lockClearance(trx, id);
  await syncClearanceForEmployee(trx, employee.id, context);
  const open = await trx('employee_asset_clearance_items').where('clearance_id', id).whereIn('outcome', unresolved)
    .forUpdate().select('assignment_id', 'outcome');
  if (open.length) {
    const active = new Set((await currentAssignments(trx, employee.id).select('aa.id').forUpdate()).map(assignment => String(assignment.id)));
    if (open.some(item => item.outcome !== 'pending' || !active.has(String(item.assignment_id)))) {
      throw conflict('ASSET_CLEARANCE_UNRESOLVED_FINDING', 'Resolve the recorded missing or damaged items before cancelling this clearance.');
    }
  }
  await byId(trx, id).update({ status: 'cancelled' });
  await audit(trx, id, context, 'cancelled', { status: 'pending' }, { status: 'cancelled', reason }, reason);
  return getClearance(trx, id);
}

async function changeItem(trx, id, itemId, reason, context, action) {
  const { employee } = await lockClearance(trx, id);
  await syncClearanceForEmployee(trx, employee.id, context);
  const query = trx('employee_asset_clearance_items').where({ clearance_id: id, id: itemId });
  const item = await query.clone().forUpdate().first('id', 'outcome', 'return_id', 'remarks');
  if (!item) throw notFound();
  const missing = action === 'missing';
  if (missing && (item.outcome !== 'pending' || item.return_id)) {
    throw conflict('ASSET_CLEARANCE_ITEM_STATE', 'Only an outstanding item with no recorded return can be marked missing.');
  }
  if (!missing && (!['missing', 'damaged'].includes(item.outcome) || !item.return_id)) {
    throw conflict('ASSET_CLEARANCE_ITEM_STATE', 'Record a genuine asset return before resolving a missing or damaged return finding.');
  }
  const outcome = missing ? 'missing' : 'returned';
  await query.update({ outcome, remarks: reason, resolved_by_user_id: context.actorUserId, resolved_at: trx.raw('UTC_TIMESTAMP(3)') });
  await audit(trx, id, context, missing ? 'item_missing' : 'item_resolved', { outcome: item.outcome, remarks: item.remarks },
    { itemId: String(item.id), outcome, returnId: stringId(item.return_id), reason }, reason);
  return getClearance(trx, id);
}

function createEmployeeAssetClearanceService(database = getDatabase) {
  const read = work => database().transaction(work, { readOnly: true });
  async function write(work) {
    try {
      return await database().transaction(work, { isolationLevel: 'read committed' });
    } catch (error) {
      if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_DUP_ENTRY'].includes(error.code)) {
        throw conflict('ASSET_CLEARANCE_CHANGED', 'The clearance changed while saving. Refresh before trying again.');
      }
      throw error;
    }
  }
  return {
    list: () => read(readClearances),
    employees: () => read(readEmployees),
    employee: id => read(trx => employeePreview(trx, pathId(id, 'employee'))),
    get: id => read(trx => getClearance(trx, pathId(id, 'clearance'))),
    create: (body, context) => write(trx => createClearance(trx, readClearanceInput(body, true), context)),
    update: (id, body, context) => write(trx => updateClearance(trx, pathId(id, 'clearance'), readClearanceInput(body), context)),
    finalize: (id, body, context) => {
      fields.body(body ?? {}, []);
      return write(trx => completeClearance(trx, pathId(id, 'clearance'), context));
    },
    cancel: (id, body, context) => write(trx => cancelClearance(trx, pathId(id, 'clearance'), readReason(body, 'A cancellation reason'), context)),
    exception: (id, body, context) => write(trx => completeClearance(trx, pathId(id, 'clearance'), context, readReason(body, 'An exception reason'))),
    changeItem: (id, itemId, body, context, action) => write(trx => changeItem(trx, pathId(id, 'clearance'), itemPathId(itemId),
      readReason(body, 'A reason'), context, action)),
  };
}

module.exports = {
  createEmployeeAssetClearanceService, pendingClearanceForEmployee, syncClearanceForEmployee,
  syncClearanceAfterReturn, assertExitClearanceReady, clearanceOutcomeForReturn,
};
