'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { createOrganizationRepository } = require('./organization.repository.js');
const { invalid } = require('./organization.validation.js');

function notFound(label) {
  return new AuthError(404, 'ORGANIZATION_RECORD_NOT_FOUND', label + ' was not found.');
}

function conflict(code, message) {
  return new AuthError(409, code, message);
}

async function withDatabaseErrors(work, duplicateMessage) {
  try {
    return await work();
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY' && duplicateMessage) {
      throw conflict('DUPLICATE_ORGANIZATION_RECORD', duplicateMessage);
    }
    if (error.code === 'ER_NO_REFERENCED_ROW_2' || error.code === 'ER_ROW_IS_REFERENCED_2') {
      throw conflict('ORGANIZATION_REFERENCE_CONFLICT', 'A linked record changed. Refresh the page and try again.');
    }
    if (error.code === 'ER_LOCK_DEADLOCK' || error.code === 'ER_LOCK_WAIT_TIMEOUT') {
      throw conflict('ORGANIZATION_WRITE_CONFLICT', 'Another update was in progress. Refresh the page and try again.');
    }
    if (error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_BAD_FIELD_ERROR') {
      throw new AuthError(503, 'ORGANIZATION_SCHEMA_UNAVAILABLE', 'The organization tables or links are unavailable.');
    }
    throw error;
  }
}

async function firstOrNotFound(list, id, label, filters) {
  const [item] = await list({ ...filters, id });
  if (!item) throw notFound(label);
  return item;
}

async function requireActiveBuh(tx, buhId) {
  const buh = await tx.findBuh(buhId);
  if (!buh) throw invalid('The selected BUH does not exist.');
  if (buh.status !== 'Active') throw invalid('The selected BUH is inactive.');
  return buh;
}

async function requireDivision(tx, divisionId) {
  const division = await tx.findDivision(divisionId);
  if (!division) throw invalid('The selected division does not exist.');
  if (division.status === 'inactive') throw invalid('The selected division is inactive.');
  if (division.buh_id != null) await requireActiveBuh(tx, division.buh_id);
  return division;
}

async function requireActiveHead(tx, employeeId) {
  if (employeeId === null) return;
  const employee = await tx.findEmployee(employeeId);
  if (!employee) throw invalid('The selected head employee does not exist.');
  if (!employee.is_active) throw invalid('The selected head employee is inactive.');
}

// Checked only when a head is newly appointed, so existing records are never blocked by it.
async function requireUnappointedHead(tx, employeeId, buhId = null) {
  if (employeeId === null) return;
  if (await tx.findBuhHeadedBy(employeeId, buhId)) {
    throw conflict('DUPLICATE_BUH_HEAD', 'The selected employee is already the head of another BUH.');
  }
}

function normalizeDepartmentName(name, division) {
  const scope = /^Power Engineering \(([SL])\)$/iu.exec(division?.division_name ?? '')?.[1].toUpperCase();
  if (!scope) return name;
  const suffix = /\s*\(([SL])\)\s*$/iu;
  let base = name;
  for (let written = suffix.exec(base); written; written = suffix.exec(base)) {
    if (written[1].toUpperCase() !== scope) throw invalid('Department suffix must match the selected Power Engineering division.');
    base = base.slice(0, written.index).trimEnd();
  }
  const normalized = base + ' (' + scope + ')';
  if (!base || Array.from(normalized).length > 150) throw invalid('The department name and suffix must be at most 150 characters.');
  return normalized;
}

async function requireOpenOrganizationPeriod(history, employee, today) {
  let period = await history.findOpen(employee.id);
  if (!period) {
    await history.append({
      employeeId: employee.id, organization: await history.departmentSnapshot(employee.department_id),
      effectiveFrom: today, source: 'baseline',
    });
    period = await history.findOpen(employee.id);
  }
  if (period.department_id !== employee.department_id) {
    throw conflict('EMPLOYEE_ORGANIZATION_HISTORY_CONFLICT', 'The employee assignment and recorded history differ. Review the current organization before transferring.');
  }
  return period;
}

async function recordOrganizationChange(history, employee, organization, change) {
  const { today, effectiveDate, reason, actorUserId, source } = change;
  const current = await requireOpenOrganizationPeriod(history, employee, today);
  if (effectiveDate > today || effectiveDate < current.effectiveFrom) {
    throw invalid('Transfer date must be on or after the current organization period and no later than today.');
  }
  if (source === 'transfer' && await history.hasLockedAttribution(employee.id, effectiveDate, today)) {
    throw conflict('EMPLOYEE_TRANSFER_PERIOD_LOCKED', 'A financial period affected by this transfer is locked.');
  }
  if (await history.close(current.id, effectiveDate) !== 1) {
    throw conflict('ORGANIZATION_WRITE_CONFLICT', 'The employee organization changed. Refresh the page and try again.');
  }
  await history.append({
    employeeId: employee.id, organization, effectiveFrom: effectiveDate, source, reason, actorUserId,
  });
}

function requireCostCenter(item) {
  if (!item) throw notFound('Cost Center');
  return item;
}

function requireUnarchivedCostCenter(item) {
  const center = requireCostCenter(item);
  if (center.archived_at != null) throw conflict('COST_CENTER_ARCHIVED', 'Archived Cost Centers are read-only.');
  return center;
}

async function requireCostCenterParent(tx, { departmentId, divisionId, buhId }) {
  if (!divisionId || !buhId) throw invalid('The selected department has no complete BUH and division hierarchy.');
  const department = await tx.findDepartment(departmentId);
  const division = await tx.findDivision(divisionId);
  if (department?.division_id !== divisionId || division?.buh_id !== buhId) {
    throw invalid('The selected department, division and BUH do not match.');
  }
  if (department.status !== 'active' || department.archived_at != null) {
    throw invalid('Select an active department.');
  }
  if (division.status !== 'active' || division.archived_at != null) {
    throw invalid('Select an active division.');
  }
  const buh = await requireActiveBuh(tx, buhId);
  if (buh.archived_at != null) throw invalid('Select an active BUH.');
}

const employeeCodeInUse = () => conflict('DUPLICATE_EMPLOYEE_CODE', 'That employee ID is already in use.');
const employeeEmailInUse = () => conflict('DUPLICATE_EMPLOYEE_EMAIL', 'That official email is already in use.');

function employeeWriteError(error) {
  if (error.code === 'ER_DUP_ENTRY') {
    const message = error.sqlMessage ?? error.message;
    if (message.includes('uq_employees_employee_code')) return employeeCodeInUse();
    if (message.includes('uq_employees_work_email')) return employeeEmailInUse();
  }
  return error;
}

async function centralAudit(tx, event) {
  // Lightweight unit repositories used by validation tests predate the central
  // audit adapter. The production repository always supplies this method.
  if (typeof tx.addCentralAuditEvent === 'function') await tx.addCentralAuditEvent(event);
}

function employeeProfileValues(row) {
  return {
    fullName: row.fullName ?? row.full_name ?? null,
    workEmail: row.workEmail ?? row.work_email ?? null,
    designation: row.designation ?? null,
    reportingManagerId: row.reportingManagerId ?? row.reporting_manager_employee_id ?? null,
    departmentId: row.departmentId ?? row.department_id ?? null,
    isActive: row.isActive ?? (row.is_active == null ? null : Boolean(row.is_active)),
    exitDate: row.exitDate ?? row.exit_date ?? null,
  };
}

function buhAuditValues(headEmployeeId, status, buhName) {
  // BUH codes may double as employee sign-in codes. Keep them out of durable audit history.
  // The BUH Name is a public display label, so it is recorded.
  return { buhCode: '[REDACTED]', buhName: buhName ?? null, headEmployeeId: headEmployeeId ?? null, status: status ?? null };
}

function departmentAuditValues(departmentName, divisionId, status) {
  return { departmentName, divisionId: divisionId ?? null, status: status ?? null };
}

function costCenterAuditValues(item) {
  return {
    costCenterCode: item.costCenterCode ?? null,
    costCenterName: item.costCenterName ?? null,
    departmentId: item.department?.id ?? item.department_id ?? null,
    divisionId: item.division?.id ?? null,
    buhId: item.buh?.id ?? null,
    status: item.status ?? null,
  };
}

async function requireEmployeeDepartment(tx, departmentId, expected = {}) {
  const department = await tx.findDepartment(departmentId);
  if (!department) throw invalid('The selected department does not exist.');
  if (department.status !== 'active' || department.archived_at != null) throw invalid('Select an active department.');
  if (department.division_id == null) throw invalid('The selected department has no division yet.');
  const division = await tx.findDivision(department.division_id);
  if (!division) throw invalid('The selected division does not exist.');
  if (division.status === 'inactive' || division.archived_at != null) throw invalid('Select an active division.');
  if ((Object.hasOwn(expected, 'divisionId') && department.division_id !== expected.divisionId) ||
      (Object.hasOwn(expected, 'buhId') && (division.buh_id ?? null) !== expected.buhId)) {
    throw invalid('The selected department, division and BUH do not match.');
  }
  const buh = division.buh_id == null ? null : await requireActiveBuh(tx, division.buh_id);
  if (buh?.archived_at != null) throw invalid('Select an active BUH.');
  return { department, division, buh };
}

async function requireReportingManager(tx, managerId, employeeId) {
  if (managerId == null) return;
  if (managerId === employeeId) throw invalid('An employee cannot be their own reporting manager.');
  const seen = new Set(employeeId === undefined ? [] : [employeeId]);
  for (let id = managerId; id != null;) {
    if (seen.has(id)) throw invalid('The reporting manager would create a reporting cycle.');
    seen.add(id);
    const manager = await tx.findEmployeeProfile(id);
    if (!manager || (id === managerId && (!manager.is_active || manager.exit_date != null || manager.archived_at != null))) {
      throw invalid('Select an existing active reporting manager.');
    }
    id = manager.reporting_manager_employee_id;
  }
}

async function editEmployeeRecord(tx, id, data, actorUserId, audit = {}) {
  // Follow the authentication lock order when a login email may change.
  const linkedUser = Object.hasOwn(data, 'workEmail') ? await tx.lockLinkedAccount?.(id) : null;
  const current = await tx.findEmployeeProfile(id);
  if (!current) throw notFound('Employee');
  if (Object.hasOwn(data, 'workEmail') && await tx.findEmployeeEmail(data.workEmail, id)) throw employeeEmailInUse();
  if (Object.hasOwn(data, 'reportingManagerId') && data.reportingManagerId !== current.reporting_manager_employee_id) {
    await requireReportingManager(tx, data.reportingManagerId, id);
  }
  const previousValues = employeeProfileValues(current);
  const changedFields = Object.keys(data).filter(field => data[field] !== previousValues[field]);
  if (!changedFields.length) return null;
  if (linkedUser && changedFields.includes('workEmail') && audit.allowLinkedAccountEmail === false) {
    throw new AuthError(403, 'FORBIDDEN', 'Only an authorized IT Admin can change a linked account email.');
  }
  try {
    await tx.updateEmployeeProfile(id, data);
  } catch (error) {
    throw employeeWriteError(error);
  }
  if (linkedUser && changedFields.includes('workEmail')) {
    await tx.clearLinkedAccountRecovery(linkedUser.id);
  }
  await tx.addEmployeeAuditEvent(id, actorUserId, 'edited');
  const changes = {
    previousValues: Object.fromEntries(changedFields.map(field => [field, previousValues[field]])),
    newValues: Object.fromEntries(changedFields.map(field => [field, data[field]])),
  };
  const accountProfile = audit.userId != null;
  await centralAudit(tx, { actorUserId, module: accountProfile ? 'users' : 'employees',
    action: accountProfile ? 'user_profile_updated' : 'employee_modified', recordId: audit.userId ?? id,
    ...changes, ipAddress: audit.ipAddress, remarks: audit.reason });
  return changes;
}

async function validateEmployeeCreation(tx, data) {
  if (await tx.findEmployeeCode(data.employeeCode)) throw employeeCodeInUse();
  if (await tx.findEmployeeEmail(data.workEmail)) throw employeeEmailInUse();
  const organization = await requireEmployeeDepartment(tx, data.departmentId, data);
  await requireReportingManager(tx, data.reportingManagerId);
  return organization;
}

async function createEmployeeRecord(tx, data, actorUserId, { source = 'creation', ipAddress = null } = {}) {
  if (!['creation', 'import'].includes(source)) throw new TypeError('Employee creation requires a creation or import event.');
  const imported = source === 'import';
  await validateEmployeeCreation(tx, data);
  let employeeId;
  try {
    employeeId = await tx.insertEmployee(data);
  } catch (error) {
    throw employeeWriteError(error);
  }
  await tx.history.append({
    employeeId,
    organization: await tx.history.departmentSnapshot(data.departmentId),
    effectiveFrom: await tx.history.currentDate(),
    source,
    reason: imported ? 'Employee imported.' : 'Employee created.',
    actorUserId,
  });
  await tx.addEmployeeAuditEvent(employeeId, actorUserId, imported ? 'imported' : 'created');
  await centralAudit(tx, {
    actorUserId, module: 'employees', action: imported ? 'employee_imported' : 'employee_created',
    recordId: employeeId, previousValues: null,
    newValues: employeeProfileValues({ ...data, isActive: data.employmentStatus === 'active' }),
    remarks: imported ? 'Employee imported.' : 'Employee created.', ipAddress,
  });
  return employeeId;
}

async function assignEmployeeDepartment(tx, id, employee, data, actorUserId, audit) {
  const { departmentId } = data;
  if (employee.department_id === departmentId) return;
  if (employee.department_id != null) {
    throw conflict('EMPLOYEE_TRANSFER_REQUIRES_REVIEW', 'This employee already has a department. A transfer needs separate review.');
  }
  await requireEmployeeDepartment(tx, departmentId, data);
  const today = await tx.history.currentDate();
  const reason = 'Initial department assignment.';
  await recordOrganizationChange(tx.history, employee, await tx.history.departmentSnapshot(departmentId), {
    today, effectiveDate: today, source: 'assignment', reason, actorUserId,
  });
  if (await tx.assignEmployeeDepartment(id, departmentId) !== 1) {
    throw conflict('ORGANIZATION_WRITE_CONFLICT', 'The employee assignment changed. Refresh the page and try again.');
  }
  await centralAudit(tx, { actorUserId, module: 'employees', action: 'employee_department_assigned', recordId: id,
    previousValues: { departmentId: employee.department_id }, newValues: { departmentId }, remarks: reason, ipAddress: audit.ipAddress });
}

function staleTransfer() {
  return conflict('EMPLOYEE_TRANSFER_STALE', 'The employee department changed. Refresh the page and review the transfer.');
}

async function transferEmployeeRecord(tx, employee, data, actorUserId, audit) {
  const { departmentId, expectedDepartmentId, effectiveDate, reason } = data;
  if (!employee.is_active || employee.exit_date != null) throw invalid('An active employee is required for transfer.');
  if (employee.department_id !== expectedDepartmentId) throw staleTransfer();
  if (employee.department_id === departmentId) throw invalid('Choose a different destination department.');
  await requireEmployeeDepartment(tx, departmentId, data);
  const today = await tx.history.currentDate();
  await recordOrganizationChange(tx.history, employee, await tx.history.departmentSnapshot(departmentId), {
    effectiveDate, reason, today, source: 'transfer', actorUserId,
  });
  if (await tx.transferEmployeeDepartment(employee.id, employee.department_id, departmentId) !== 1) throw staleTransfer();
  await centralAudit(tx, { actorUserId, module: 'employees', action: 'employee_transferred', recordId: employee.id,
    previousValues: { departmentId: employee.department_id }, newValues: { departmentId, effectiveDate }, remarks: reason,
    ipAddress: audit.ipAddress });
}

async function editEmployeeOrganization(tx, id, data, actorUserId, audit) {
  const employee = await tx.findEmployeeForTransfer(id);
  if (!employee) throw notFound('Employee');
  if (employee.department_id !== data.expectedDepartmentId) throw staleTransfer();
  if (employee.department_id === data.departmentId) {
    await requireEmployeeDepartment(tx, data.departmentId, data);
  } else if (employee.department_id == null) {
    if (employee.exit_date != null) throw invalid('An exited employee cannot receive a department assignment.');
    await assignEmployeeDepartment(tx, id, employee, data, actorUserId, audit);
  } else {
    await transferEmployeeRecord(tx, employee, data, actorUserId, audit);
  }
}

function createOrganizationService(repository = createOrganizationRepository()) {
  function transaction(work, duplicateMessage) {
    return withDatabaseErrors(() => repository.transaction(work), duplicateMessage);
  }

  return {
    listBuh: (filters) => withDatabaseErrors(() => repository.listBuh(filters)),
    getBuh: (id, filters) => withDatabaseErrors(() => firstOrNotFound(repository.listBuh, id, 'BUH', filters)),
    listDivisions: (filters) => withDatabaseErrors(() => repository.listDivisions(filters)),
    getDivision: (id, filters) => withDatabaseErrors(() => firstOrNotFound(repository.listDivisions, id, 'Division', filters)),
    listDepartments: (filters) => withDatabaseErrors(() => repository.listDepartments(filters)),
    getDepartment: (id, filters) => withDatabaseErrors(() => firstOrNotFound(repository.listDepartments, id, 'Department', filters)),
    listEmployees: (filters) => withDatabaseErrors(() => repository.listEmployees(filters)),
    listEmployeeManagers: filters => withDatabaseErrors(() => repository.listEmployeeManagers(filters)),
    getEmployee: (id, options) => withDatabaseErrors(async () => {
      const item = await repository.getEmployee(id, options);
      if (!item) throw notFound('Employee');
      return item;
    }),
    listCostCenters: (filters) => withDatabaseErrors(() => repository.listCostCenters(filters)),
    getCostCenter: (id, readOptions) => withDatabaseErrors(async () => requireCostCenter(await repository.getCostCenter(id, readOptions))),
    listEmployeeOrganizationHistory: (id, filters) => withDatabaseErrors(async () => {
      const history = await repository.listEmployeeOrganizationHistory(id, filters);
      if (!history) throw notFound('Employee');
      return history;
    }),

    createBuh(data, readOptions, actorUserId, audit = {}) {
      return transaction(async (tx) => {
        await requireActiveHead(tx, data.headEmployeeId);
        await requireUnappointedHead(tx, data.headEmployeeId);
        const id = await tx.insertBuh(data);
        const item = await firstOrNotFound(tx.listBuh, id, 'BUH', readOptions);
        await centralAudit(tx, { actorUserId, module: 'organization', action: 'buh_created', recordId: id,
          newValues: buhAuditValues(item.headEmployee?.id, item.status, item.name), ipAddress: audit.ipAddress });
        return item;
      }, 'That BUH code or BUH name is already in use.');
    },

    updateBuh(id, data, readOptions, actorUserId, audit = {}) {
      return transaction(async (tx) => {
        const buh = await tx.findBuh(id);
        if (!buh) throw notFound('BUH');
        const codeChanged = data.buhCode !== buh.buh_code;
        const headChanged = data.headEmployeeId !== buh.head_employee_id;
        const statusChanged = data.status !== buh.status;
        const nameChanged = data.buhName !== undefined && data.buhName !== (buh.buh_name ?? null);
        if (!codeChanged && !headChanged && !statusChanged && !nameChanged) return firstOrNotFound(tx.listBuh, id, 'BUH', readOptions);
        if (statusChanged && data.status === 'Inactive' && await tx.buhHasDivisions(id)) {
          throw conflict('BUH_HAS_ACTIVE_DIVISIONS', 'Deactivate or reassign the active divisions before deactivating this BUH.');
        }
        if (headChanged) {
          await requireActiveHead(tx, data.headEmployeeId);
          await requireUnappointedHead(tx, data.headEmployeeId, id);
        }
        await tx.updateBuh(id, data);
        const item = await firstOrNotFound(tx.listBuh, id, 'BUH', readOptions);
        let action = 'buh_modified';
        if (statusChanged) action = item.status === 'Active' ? 'buh_activated' : 'buh_deactivated';
        await centralAudit(tx, { actorUserId, module: 'organization', action, recordId: id,
          previousValues: buhAuditValues(buh.head_employee_id, buh.status, buh.buh_name),
          newValues: buhAuditValues(item.headEmployee?.id, item.status, item.name),
          remarks: codeChanged ? 'BUH code changed.' : null, ipAddress: audit.ipAddress });
        return item;
      }, 'That BUH code or BUH name is already in use.');
    },

    createDivision(data, readOptions, actorUserId, audit = {}) {
      return transaction(async tx => {
        await requireActiveBuh(tx, data.buhId);
        const id = await tx.insertDivision(data);
        const item = await firstOrNotFound(tx.listDivisions, id, 'Division', readOptions);
        await centralAudit(tx, { actorUserId, module: 'organization', action: 'division_created', recordId: id,
          newValues: { divisionName: data.divisionName, buhId: data.buhId }, ipAddress: audit.ipAddress });
        return item;
      }, 'That division name is already in use.');
    },

    updateDivision(id, buhId, expectedImpact, readOptions, actorUserId, audit = {}) {
      return transaction(async (tx) => {
        const division = await tx.findDivision(id);
        if (!division) throw notFound('Division');
        if (buhId !== undefined && division.buh_id !== buhId) {
          if (division.buh_id != null) {
            throw conflict('DIVISION_OWNERSHIP_REQUIRES_REVIEW', 'This division already belongs to a BUH. Changing its ownership requires separate review.');
          }
          await requireActiveBuh(tx, buhId);
          if (expectedImpact) {
            const current = await firstOrNotFound(tx.listDivisions, id, 'Division');
            if (current.departmentCount !== expectedImpact.departmentCount || current.employeeCount !== expectedImpact.employeeCount) {
              throw conflict('DIVISION_IMPACT_CHANGED', 'Department or employee counts changed. Refresh the division and review the updated impact.');
            }
          }
          if (await tx.setDivisionBuh(id, buhId) !== 1) {
            throw conflict('ORGANIZATION_WRITE_CONFLICT', 'The division assignment changed. Refresh the page and try again.');
          }
          await centralAudit(tx, { actorUserId, module: 'organization', action: 'division_buh_assigned', recordId: id,
            previousValues: { divisionName: division.division_name, buhId: division.buh_id },
            newValues: { divisionName: division.division_name, buhId },
            remarks: 'Initial BUH assignment.', ipAddress: audit.ipAddress });
        }
        if (audit.divisionName && audit.divisionName !== division.division_name) {
          await tx.renameDivision(id, audit.divisionName);
          await centralAudit(tx, { actorUserId, module: 'organization', action: 'division_modified', recordId: id,
            previousValues: { divisionName: division.division_name }, newValues: { divisionName: audit.divisionName },
            ipAddress: audit.ipAddress });
        }
        return firstOrNotFound(tx.listDivisions, id, 'Division', readOptions);
      }, 'That division name is already in use.');
    },

    updateDivisionStatus(id, { status, reason }, readOptions, actorUserId, audit = {}) {
      return transaction(async tx => {
        const current = await tx.findDivision(id);
        if (!current) throw notFound('Division');
        if (current.status !== status) {
          if (status === 'active') {
            if (current.buh_id != null) await requireActiveBuh(tx, current.buh_id);
          } else if (await tx.divisionHasActiveDepartments(id)) {
            throw conflict('DIVISION_HAS_ACTIVE_DEPARTMENTS', 'Move or deactivate the active departments in this division first.');
          }
          await tx.setDivisionStatus(id, status);
          await centralAudit(tx, { actorUserId, module: 'organization',
            action: status === 'active' ? 'division_activated' : 'division_deactivated', recordId: id,
            previousValues: { status: current.status }, newValues: { status }, remarks: reason, ipAddress: audit.ipAddress });
        }
        return firstOrNotFound(tx.listDivisions, id, 'Division', readOptions);
      });
    },

    createDepartment(data, readOptions, actorUserId, audit = {}) {
      return transaction(async (tx) => {
        const division = await requireDivision(tx, data.divisionId);
        const departmentName = normalizeDepartmentName(data.departmentName, division);
        const id = await tx.insertDepartment({ ...data, departmentName });
        const item = await firstOrNotFound(tx.listDepartments, id, 'Department', readOptions);
        await centralAudit(tx, { actorUserId, module: 'organization', action: 'department_created', recordId: id,
          newValues: departmentAuditValues(item.departmentName, item.division?.id, item.status), ipAddress: audit.ipAddress });
        return item;
      }, 'That department name is already in use in this division.');
    },

    updateDepartment(id, data, readOptions, actorUserId, audit = {}) {
      return transaction(async (tx) => {
        const department = await tx.findDepartment(id);
        if (!department) throw notFound('Department');
        if (department.division_id != null && department.division_id !== data.divisionId) {
          throw conflict('DEPARTMENT_MOVE_REQUIRES_REVIEW', 'An already scoped department cannot move to another division here.');
        }
        const division = data.divisionId === null ? null : await requireDivision(tx, data.divisionId);
        const departmentName = normalizeDepartmentName(data.departmentName, division);
        if (department.department_name === departmentName && department.division_id === data.divisionId) {
          return firstOrNotFound(tx.listDepartments, id, 'Department', readOptions);
        }
        await tx.updateDepartment(id, { ...data, departmentName });
        const item = await firstOrNotFound(tx.listDepartments, id, 'Department', readOptions);
        await centralAudit(tx, { actorUserId, module: 'organization', action: 'department_modified', recordId: id,
          previousValues: departmentAuditValues(department.department_name, department.division_id, department.status),
          newValues: departmentAuditValues(item.departmentName, item.division?.id, item.status),
          remarks: department.division_id !== data.divisionId ? 'Initial division assignment.' : null,
          ipAddress: audit.ipAddress });
        return item;
      }, 'That department name is already in use in this division.');
    },

    updateDepartmentStatus(id, { status, reason }, readOptions, actorUserId, audit = {}) {
      return transaction(async tx => {
        const current = await tx.findDepartment(id);
        if (!current) throw notFound('Department');
        if (current.status !== status) {
          if (status === 'active') {
            await requireDivision(tx, current.division_id);
          } else if (await tx.departmentHasActiveDependents(id)) {
            throw conflict('DEPARTMENT_HAS_ACTIVE_DEPENDENTS', 'Move or deactivate active employees and Cost Centers first.');
          }
          await tx.setDepartmentStatus(id, status);
          await centralAudit(tx, { actorUserId, module: 'organization',
            action: status === 'active' ? 'department_activated' : 'department_deactivated', recordId: id,
            previousValues: { status: current.status }, newValues: { status }, remarks: reason, ipAddress: audit.ipAddress });
        }
        return firstOrNotFound(tx.listDepartments, id, 'Department', readOptions);
      });
    },

    createCostCenter(data, readOptions, actorUserId, audit = {}) {
      return transaction(async tx => {
        await requireCostCenterParent(tx, data);
        const id = await tx.insertCostCenter(data);
        const item = requireCostCenter(await tx.getCostCenter(id, readOptions));
        await centralAudit(tx, { actorUserId, module: 'cost_centers', action: 'cost_center_created',
          recordId: id, previousValues: null, newValues: costCenterAuditValues(item), ipAddress: audit.ipAddress });
        return item;
      }, 'This Cost Center code already exists, or that name is in use in the selected department.');
    },

    updateCostCenter(id, data, readOptions, actorUserId, audit = {}) {
      return transaction(async tx => {
        const existing = requireUnarchivedCostCenter(await tx.findCostCenter(id));
        const previous = requireCostCenter(await tx.getCostCenter(id, readOptions));
        if (existing.department_id !== data.departmentId && await tx.isCostCenterLinked(id)) {
          throw conflict('COST_CENTER_DEPARTMENT_LINKED', 'A Cost Center linked to subscriptions cannot move to another department.');
        }
        await requireCostCenterParent(tx, data);
        await tx.updateCostCenter(id, data);
        const item = requireCostCenter(await tx.getCostCenter(id, readOptions));
        await centralAudit(tx, { actorUserId, module: 'cost_centers', action: 'cost_center_modified',
          recordId: id, previousValues: costCenterAuditValues(previous), newValues: costCenterAuditValues(item),
          ipAddress: audit.ipAddress });
        return item;
      }, 'This Cost Center code already exists, or that name is in use in the selected department.');
    },

    updateCostCenterStatus(id, status, readOptions, actorUserId, audit = {}) {
      return transaction(async tx => {
        requireUnarchivedCostCenter(await tx.findCostCenter(id));
        const previous = requireCostCenter(await tx.getCostCenter(id, readOptions));
        if (status === 'active') {
          const center = requireCostCenter(await tx.getCostCenter(id, readOptions));
          await requireCostCenterParent(tx, {
            departmentId: center.department.id, divisionId: center.division?.id, buhId: center.buh?.id,
          });
        }
        await tx.updateCostCenterStatus(id, status);
        const item = requireCostCenter(await tx.getCostCenter(id, readOptions));
        if (previous.status !== item.status) {
          await centralAudit(tx, { actorUserId, module: 'cost_centers',
            action: item.status === 'active' ? 'cost_center_activated' : 'cost_center_deactivated',
            recordId: id, previousValues: { status: previous.status }, newValues: { status: item.status },
            ipAddress: audit.ipAddress });
        }
        return item;
      });
    },

    createEmployee(data, actorUserId, readOptions, audit = {}) {
      return transaction(async tx => {
        const id = await createEmployeeRecord(tx, data, actorUserId, audit);
        return firstOrNotFound(tx.listEmployees, id, 'Employee', readOptions);
      });
    },

    editEmployee(id, { organization, ...profile }, actorUserId, readOptions, audit = {}) {
      return transaction(async tx => {
        if (Object.keys(profile).length) await editEmployeeRecord(tx, id, profile, actorUserId, audit);
        if (organization) await editEmployeeOrganization(tx, id, organization, actorUserId, audit);
        return firstOrNotFound(tx.listEmployees, id, 'Employee', readOptions);
      }, 'The employee already has a current organization period. Refresh the page and try again.');
    },

    setEmployeeActiveStatus(id, isActive, reason, actorUserId, readOptions, audit = {}) {
      return transaction(async tx => {
        const account = await tx.lockEmployeeAccount?.(id, actorUserId);
        const current = await tx.findEmployeeProfile(id);
        if (!current) throw notFound('Employee');
        if (current.exit_date != null) {
          throw conflict('EMPLOYEE_ALREADY_EXITED', 'An exit has already been recorded for this employee.');
        }
        if (Boolean(current.is_active) !== isActive) {
          if (isActive) await requireEmployeeDepartment(tx, current.department_id);
          if (account && isActive) await tx.clearLinkedAccountRecovery(account.id);
          if (account && !isActive) await tx.suspendEmployeeAccount(account, { actorUserId, employeeWasActive: true, reason,
            ipAddress: audit.ipAddress });
          await tx.updateEmployeeActiveStatus(id, isActive);
          await tx.addEmployeeAuditEvent(id, actorUserId, isActive ? 'activated' : 'deactivated', reason);
          await centralAudit(tx, { actorUserId, module: 'employees',
            action: isActive ? 'employee_activated' : 'employee_deactivated', recordId: id,
            previousValues: { isActive: Boolean(current.is_active) }, newValues: { isActive }, remarks: reason,
            ipAddress: audit.ipAddress });
        }
        return firstOrNotFound(tx.listEmployees, id, 'Employee', readOptions);
      });
    },

    updateEmployee(id, departmentId, readOptions, actorUserId, audit = {}) {
      return transaction(async (tx) => {
        const employee = await tx.findEmployee(id);
        if (!employee) throw notFound('Employee');
        await assignEmployeeDepartment(tx, id, employee, { departmentId }, actorUserId, audit);
        return firstOrNotFound(tx.listEmployees, id, 'Employee', readOptions);
      });
    },

    transferEmployee(id, data, actorUserId, readOptions, audit = {}) {
      return transaction(async tx => {
        const employee = await tx.findEmployeeForTransfer(id);
        if (!employee) throw notFound('Employee');
        await transferEmployeeRecord(tx, employee, data, actorUserId, audit);
        return firstOrNotFound(tx.listEmployees, id, 'Employee', readOptions);
      }, 'The employee already has a current organization period. Refresh the page and try again.');
    },
  };
}

module.exports = { createOrganizationService, normalizeDepartmentName, createEmployeeRecord, editEmployeeRecord, validateEmployeeCreation };
