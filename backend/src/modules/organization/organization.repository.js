'use strict';

const { getDatabase } = require('../../config/database.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { lockEmployeeAccount, invalidateAccountAccess, suspendEmployeeAccount } = require('../user-access/access-write-guard.js');
const { readEmployeeLicenseAllocations } = require('../licenses/license-allocation.repository.js');
const { organizationHistoryRepository } = require('./employee-organization-history.repository.js');
const { buhDisplayLabelSql } = require('./buh-display-label.js');

function selectBuhFields(query, db, hideEmployeeBuhCodes) {
  query.leftJoin('employees as buh_reference', 'buh_reference.employee_code', 'b.buh_code')
    .select('b.id as buh_id', 'b.status as buh_status', db.raw("NULLIF(TRIM(b.buh_name), '') AS buh_name"),
      db.raw(buhDisplayLabelSql(db, { hideEmployeeCodes: hideEmployeeBuhCodes }) + ' AS buh_display_label'));
  if (!hideEmployeeBuhCodes) {
    query.select('b.buh_code', db.raw("NULLIF(TRIM(buh_reference.full_name), '') AS buh_reference_name"));
    return;
  }
  // Keep Employee Codes private in preview even after the account rotates its password.
  query.select(
    db.raw('CASE WHEN buh_reference.id IS NULL THEN b.buh_code ELSE NULL END AS buh_code'),
    db.raw(`CASE WHEN LOCATE(b.buh_code, buh_reference.full_name) = 0
      THEN NULLIF(TRIM(buh_reference.full_name), '') END AS buh_reference_name`),
  );
}
const divisionFields = ['v.id as division_id', 'v.division_name'];
const departmentFields = ['d.id as department_id', 'd.department_name'];
const headFields = ['h.id as head_id', 'h.employee_code as head_code', 'h.full_name as head_name'];

function parentBuh(row) {
  if (row.buh_id == null) return null;
  // `name` is the configured BUH Name; `buhName` remains the code owner's name for existing callers.
  const name = row.buh_name ?? null;
  return {
    id: row.buh_id, name, buhCode: row.buh_code, buhName: row.buh_reference_name, status: row.buh_status,
    displayLabel: row.buh_display_label ?? 'BUH ' + row.buh_id,
  };
}

function parentDivision(row) {
  return row.division_id == null ? null : { id: row.division_id, divisionName: row.division_name };
}

function divisionSummary(row) {
  return {
    ...parentDivision(row),
    status: row.division_status,
    departmentCount: Number(row.department_count),
    employeeCount: Number(row.employee_count),
  };
}

function divisionImpactFields(db) {
  return [
    db('departments as impact_department')
      .whereColumn('impact_department.division_id', 'v.id')
      .count('*').as('department_count'),
    db('employees as impact_employee')
      .innerJoin('departments as impact_department', 'impact_department.id', 'impact_employee.department_id')
      .whereColumn('impact_department.division_id', 'v.id')
      .count('*').as('employee_count'),
  ];
}

function parentDepartment(row) {
  return row.department_id == null ? null : { id: row.department_id, departmentName: row.department_name };
}

function costCenterView(row) {
  const buh = parentBuh(row);
  return {
    id: row.id, costCenterCode: row.cost_center_code, costCenterName: row.cost_center_name, status: row.status,
    department: parentDepartment(row), division: parentDivision(row),
    buh,
  };
}

function headEmployee(row) {
  return row.head_id == null ? null : { id: row.head_id, employeeCode: row.head_code, fullName: row.head_name };
}

function createOrganizationRepository(database = getDatabase) {
  function repository(db, { lock = true } = {}) {
    const locked = query => lock ? query.forUpdate() : query;
    async function listBuh({ id, hideEmployeeBuhCodes = false } = {}) {
      const buhs = db('buh_master as b')
        .leftJoin('employees as h', 'h.id', 'b.head_employee_id')
        .leftJoin('departments as head_department', 'head_department.id', 'h.department_id')
        .leftJoin('divisions as head_division', 'head_division.id', 'head_department.division_id')
        .modify(selectBuhFields, db, hideEmployeeBuhCodes)
        .select(...headFields, 'head_division.id as division_id', 'head_division.division_name')
        .orderBy('buh_code')
        .orderBy('b.id');
      // Archived sample units stay readable by ID but leave the organization lists.
      if (id !== undefined) buhs.where('b.id', id); else buhs.whereNull('b.archived_at');
      const rows = await buhs;
      if (!rows.length) return [];
      const divisions = await db('divisions as v')
        .whereIn('v.buh_id', rows.map((row) => row.buh_id))
        .select(...divisionFields, 'v.status as division_status', 'v.buh_id', ...divisionImpactFields(db))
        .orderBy('v.division_name')
        .orderBy('v.id');
      const byBuh = new Map();
      for (const division of divisions) {
        if (!byBuh.has(division.buh_id)) byBuh.set(division.buh_id, []);
        byBuh.get(division.buh_id).push(divisionSummary(division));
      }
      return rows.map((row) => ({
        ...parentBuh(row),
        headEmployee: headEmployee(row),
        headDivision: parentDivision(row),
        divisions: byBuh.get(row.buh_id) ?? [],
      }));
    }

    async function listDivisions({ id, buhId, hideEmployeeBuhCodes = false } = {}) {
      const divisions = db('divisions as v')
        .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
        .leftJoin('employees as h', 'h.id', 'b.head_employee_id')
        .modify(selectBuhFields, db, hideEmployeeBuhCodes)
        .select(...divisionFields, 'v.status as division_status', ...headFields, ...divisionImpactFields(db))
        .orderBy('v.division_name')
        .orderBy('v.id');
      if (id !== undefined) divisions.where('v.id', id); else divisions.whereNull('v.archived_at');
      if (buhId !== undefined) divisions.where('v.buh_id', buhId);
      return (await divisions).map((row) => ({
        ...divisionSummary(row),
        buh: parentBuh(row),
        headEmployee: headEmployee(row),
      }));
    }

    async function listDepartments({ id, buhId, divisionId, hideEmployeeBuhCodes = false } = {}) {
      const departments = db('departments as d')
        .leftJoin('divisions as v', 'v.id', 'd.division_id')
        .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
        .leftJoin('employees as h', 'h.id', 'b.head_employee_id')
        .modify(selectBuhFields, db, hideEmployeeBuhCodes)
        .select(...departmentFields, ...divisionFields, 'd.status as department_status', 'v.status as division_status', ...headFields)
        .orderBy('d.department_name')
        .orderBy('d.id');
      if (id !== undefined) departments.where('d.id', id); else departments.whereNull('d.archived_at');
      if (buhId !== undefined) departments.where('v.buh_id', buhId);
      if (divisionId !== undefined) departments.where('d.division_id', divisionId);
      return (await departments).map((row) => ({
        ...parentDepartment(row),
        status: row.department_status,
        employeeEligible: row.department_status === 'active' && row.division_id != null &&
          row.division_status === 'active' && (row.buh_id == null || row.buh_status === 'Active'),
        division: parentDivision(row),
        buh: parentBuh(row),
        headEmployee: headEmployee(row),
      }));
    }


    function costCenterRows() {
      return db('cost_centers as c')
        .innerJoin('departments as d', 'd.id', 'c.department_id')
        .leftJoin('divisions as v', 'v.id', 'd.division_id')
        .leftJoin('buh_master as b', 'b.id', 'v.buh_id');
    }

    function costCenterFields(query, hideEmployeeBuhCodes) {
      return query.modify(selectBuhFields, db, hideEmployeeBuhCodes)
        .select('c.id', 'c.cost_center_code', 'c.cost_center_name', 'c.status', ...departmentFields, ...divisionFields);
    }

    async function listCostCenters({ q, status, buhId, divisionId, departmentId, page = 1, pageSize = 15,
      hideEmployeeBuhCodes = false } = {}) {
      const query = costCenterRows().whereNull('c.archived_at');
      if (buhId !== undefined) query.where('b.id', buhId);
      if (divisionId !== undefined) query.where('v.id', divisionId);
      if (departmentId !== undefined) query.where('d.id', departmentId);
      if (status !== undefined) query.where('c.status', status);
      if (q) {
        const pattern = '%' + q.replace(/[!%_]/gu, '!$&') + '%';
        query.where(function () {
          this.whereRaw("c.cost_center_code LIKE ? ESCAPE '!'", [pattern])
            .orWhereRaw("c.cost_center_name LIKE ? ESCAPE '!'", [pattern]);
        });
      }
      const { count } = await query.clone().count('c.id as count').first();
      const total = Number(count);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const resultPage = Math.min(page, totalPages);
      const rows = await costCenterFields(query, hideEmployeeBuhCodes).orderBy('c.cost_center_code').orderBy('c.id')
        .limit(pageSize).offset((resultPage - 1) * pageSize);
      const totals = await db('cost_centers').whereNull('archived_at').first(
        db.raw('COUNT(*) AS total'), db.raw("SUM(status = 'active') AS active"), db.raw("SUM(status = 'inactive') AS inactive"),
      );
      return {
        items: rows.map(costCenterView),
        summary: { total: Number(totals.total), active: Number(totals.active), inactive: Number(totals.inactive) },
        pagination: { page: resultPage, pageSize, total, totalPages },
      };
    }

    async function getCostCenter(id, { hideEmployeeBuhCodes = false } = {}) {
      const row = await costCenterFields(costCenterRows().where('c.id', id), hideEmployeeBuhCodes).first();
      if (!row) return null;
      const subscriptions = await db('subscriptions').where('cost_center_id', id)
        .select('id', 'subscription_name as subscriptionName', 'status').orderBy('subscription_name').orderBy('id');
      return { ...costCenterView(row), departmentLocked: subscriptions.length > 0, subscriptions };
    }

    function findCostCenter(id) {
      return db('cost_centers').where({ id }).first('id', 'department_id', 'status', 'archived_at').forUpdate();
    }

    function isCostCenterLinked(id) {
      return db('subscriptions').where('cost_center_id', id).first('id');
    }

    function costCenterValues({ costCenterCode, costCenterName, departmentId, status }) {
      return { cost_center_code: costCenterCode, cost_center_name: costCenterName, department_id: departmentId, status };
    }

    async function insertCostCenter(data) {
      const [id] = await db('cost_centers').insert(costCenterValues(data));
      return id;
    }

    function updateCostCenter(id, data) {
      return db('cost_centers').where({ id }).update(costCenterValues(data));
    }

    function updateCostCenterStatus(id, status) {
      return db('cost_centers').where({ id }).update({ status });
    }

    function employeeRows() {
      return db('employees as e')
        .leftJoin('departments as d', 'd.id', 'e.department_id')
        .leftJoin('divisions as v', 'v.id', 'd.division_id')
        .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
        .leftJoin('employees as manager', 'manager.id', 'e.reporting_manager_employee_id');
    }

    function employmentStatus(alias) {
      return db.raw("CASE WHEN ??.exit_date IS NOT NULL THEN 'exited' WHEN ??.is_active THEN 'active' ELSE 'inactive' END", [alias, alias]);
    }

    function employeeFields(query, hideEmployeeCode, hideEmployeeBuhCodes, includeManagedAccountStatus) {
      query.modify(selectBuhFields, db, hideEmployeeBuhCodes)
        .select('e.id', 'e.full_name', 'e.work_email', 'e.is_active', 'e.designation', 'e.exit_remarks as exitRemarks',
          'manager.id as manager_id', 'manager.full_name as manager_name', ...departmentFields, ...divisionFields,
          db.raw("DATE_FORMAT(e.exit_date, '%Y-%m-%d') AS exitDate"),
          db.raw('?? AS employmentStatus', [employmentStatus('e')]));
      if (!hideEmployeeCode) query.select('e.employee_code', 'manager.employee_code as manager_code');
      if (includeManagedAccountStatus) {
        query.select(db.raw('EXISTS (SELECT 1 FROM users AS linked WHERE linked.employee_id = e.id) AS has_linked_account'));
      }
      return query;
    }

    function employeeView(row, hideEmployeeCode) {
      return {
        id: row.id,
        employeeCode: hideEmployeeCode ? null : row.employee_code,
        fullName: row.full_name,
        workEmail: row.work_email,
        isActive: Boolean(row.is_active),
        employmentStatus: row.employmentStatus,
        designation: row.designation,
        reportingManager: row.manager_id == null ? null : {
          id: row.manager_id, fullName: row.manager_name,
          ...(hideEmployeeCode ? {} : { employeeCode: row.manager_code }),
        },
        ...(row.has_linked_account !== undefined && { hasLinkedAccount: Boolean(row.has_linked_account) }),
        exitDate: row.exitDate,
        exitRemarks: row.exitRemarks,
        department: parentDepartment(row),
        division: parentDivision(row),
        buh: parentBuh(row),
      };
    }

    function matchEmployeeRows(query, { id, buhId, divisionId, departmentId, status, q, hideEmployeeCode }) {
      if (id !== undefined) query.where('e.id', id);
      if (buhId !== undefined) query.where('v.buh_id', buhId);
      if (divisionId !== undefined) query.where('d.division_id', divisionId);
      if (departmentId !== undefined) query.where('e.department_id', departmentId);
      if (status !== undefined) query.where(employmentStatus('e'), status);
      if (q) {
        const pattern = '%' + q.replace(/[!%_]/gu, '!$&') + '%';
        const fields = ['e.full_name', 'e.work_email', 'e.designation', 'manager.full_name', 'v.division_name', 'd.department_name'];
        if (!hideEmployeeCode) fields.push('e.employee_code');
        query.where(match => {
          for (const field of fields) match.orWhereRaw("?? LIKE ? ESCAPE '!'", [field, pattern]);
        });
      }
      return query;
    }

    function orderEmployeeRows(query, sort, direction, hideEmployeeCode) {
      const sortFields = {
        employeeCode: hideEmployeeCode ? 'e.full_name' : 'e.employee_code', fullName: 'e.full_name', workEmail: 'e.work_email',
        designation: 'e.designation', reportingManager: 'manager.full_name', department: 'd.department_name',
        division: 'v.division_name', buh: 'buh_display_label',
        employmentStatus: 'employmentStatus',
      };
      return query.orderBy(sortFields[sort], direction).orderBy('e.id');
    }

    async function listEmployees({ sort = 'fullName', direction = 'asc', hideEmployeeCode = false, hideEmployeeBuhCodes = false,
      includeManagedAccountStatus = false, ...filters } = {}) {
      const query = matchEmployeeRows(employeeRows(), { ...filters, hideEmployeeCode });
      const rows = await orderEmployeeRows(employeeFields(query, hideEmployeeCode, hideEmployeeBuhCodes, includeManagedAccountStatus), sort, direction, hideEmployeeCode);
      return rows.map(row => employeeView(row, hideEmployeeCode));
    }

    async function listEmployeeDirectory({ page, pageSize, sort = 'fullName', direction = 'asc', hideEmployeeCode = false,
      hideEmployeeBuhCodes = false, includeManagedAccountStatus = false, ...filters } = {}) {
      // Archived sample employees keep their immutable history but leave the directory.
      const query = matchEmployeeRows(employeeRows().whereNull('e.archived_at'), { ...filters, hideEmployeeCode });
      const { count } = await query.clone().count('e.id as count').first();
      const total = Number(count);
      const size = pageSize ?? Math.max(total, 1);
      const totalPages = Math.max(1, Math.ceil(total / size));
      const resultPage = Math.min(page ?? 1, totalPages);
      const rows = await orderEmployeeRows(employeeFields(query, hideEmployeeCode, hideEmployeeBuhCodes, includeManagedAccountStatus), sort, direction, hideEmployeeCode)
        .limit(size).offset((resultPage - 1) * size);
      const totals = await db('employees as e').whereNull('e.archived_at').first(
        db.raw('COUNT(*) AS total'),
        db.raw('SUM(e.is_active AND e.exit_date IS NULL) AS active'),
        db.raw('SUM(NOT e.is_active AND e.exit_date IS NULL) AS inactive'),
        db.raw('SUM(e.exit_date IS NOT NULL) AS exited'),
      );
      return {
        items: rows.map(row => employeeView(row, hideEmployeeCode)),
        summary: Object.fromEntries(Object.entries(totals).map(([key, count]) => [key, Number(count)])),
        pagination: { page: resultPage, pageSize: size, total, totalPages },
      };
    }

    async function getEmployee(id, { includeAllocations, ...options } = {}) {
      const [item] = await listEmployees({ id, ...options });
      if (!item) return null;
      const history = await organizationHistoryRepository(db).list(id, options);
      const allocations = includeAllocations ? await readEmployeeLicenseAllocations(db, id) : null;
      return { ...item, organizationHistory: history, allocations };
    }

    async function listEmployeeManagers({ q, excludeId, page, hideEmployeeCode = false } = {}) {
      const query = db('employees').where('is_active', true).whereNull('exit_date').whereNull('archived_at')
        .select('id', 'full_name as fullName');
      if (excludeId !== undefined) query.whereNot('id', excludeId);
      if (!hideEmployeeCode) query.select('employee_code as employeeCode');
      if (q) {
        const pattern = '%' + q.replace(/[!%_]/gu, '!$&') + '%';
        const recordId = /^[1-9]\d{0,9}$/u.test(q) && Number(q) <= 4294967295 ? Number(q) : null;
        const fields = ['full_name', 'work_email'];
        if (!hideEmployeeCode) fields.push('employee_code');
        query.where(match => {
          for (const field of fields) match.orWhereRaw("?? LIKE ? ESCAPE '!'", [field, pattern]);
          if (recordId != null) match.orWhere('id', recordId);
        });
        // Exact ID and email results must appear before partial matches on a paginated list.
        if (recordId != null) query.orderByRaw('?? = ? DESC', ['id', recordId]);
        for (const field of fields.toReversed()) query.orderByRaw('?? = ? DESC', [field, q]);
      }
      query.orderBy('full_name').orderBy('id');
      if (page === undefined) return query;
      const size = 25;
      const items = await query.limit(size + 1).offset((page - 1) * size);
      return { items: items.slice(0, size), pagination: { page, hasNext: items.length > size } };
    }

    function findBuh(id) {
      return locked(db('buh_master').where({ id }).first('id', 'buh_code', 'buh_name', 'head_employee_id', 'status', 'archived_at'));
    }

    // Another BUH (any status) already headed by this employee, excluding the BUH being edited.
    function findBuhHeadedBy(employeeId, excludeBuhId = null) {
      const query = db('buh_master').where({ head_employee_id: employeeId });
      if (excludeBuhId != null) query.whereNot({ id: excludeBuhId });
      return locked(query.first('id'));
    }

    async function buhHasDivisions(id) {
      // Inactive divisions keep their BUH link for history and do not block BUH deactivation.
      return Boolean(await db('divisions').where({ buh_id: id, status: 'active' }).first('id'));
    }

    function findDivision(id) {
      return locked(db('divisions').where({ id }).first('id', 'division_name', 'buh_id', 'status', 'archived_at'));
    }

    async function divisionHasActiveDepartments(id) {
      return Boolean(await db('departments').where({ division_id: id, status: 'active' }).first('id'));
    }

    function setDivisionStatus(id, status) {
      return db('divisions').where({ id }).update({ status });
    }

    function findDepartment(id) {
      return locked(db('departments').where({ id }).first('id', 'department_name', 'division_id', 'status', 'archived_at'));
    }

    function findEmployee(id) {
      return db('employees').where({ id }).first('id', 'department_id', 'is_active').forUpdate();
    }

    function findEmployeeProfile(id) {
      return locked(db('employees').where({ id }).first(
        'id', 'department_id', 'is_active', 'exit_date', 'archived_at', 'reporting_manager_employee_id', 'full_name', 'work_email', 'designation',
      ));
    }

    function findEmployeeCode(employeeCode) {
      return db('employees').where('employee_code', employeeCode).first('id');
    }

    function findEmployeeEmail(workEmail, excludeId) {
      const query = db('employees').where('work_email', workEmail);
      if (excludeId !== undefined) query.whereNot('id', excludeId);
      return query.first('id');
    }

    function profileValues(data) {
      const columns = {
        fullName: 'full_name', workEmail: 'work_email', designation: 'designation',
        reportingManagerId: 'reporting_manager_employee_id',
      };
      return Object.fromEntries(Object.entries(columns).filter(([field]) => Object.hasOwn(data, field))
        .map(([field, column]) => [column, data[field]]));
    }

    async function insertEmployee(data) {
      const [id] = await db('employees').insert({
        ...profileValues(data), employee_code: data.employeeCode, department_id: data.departmentId,
        is_active: data.employmentStatus === 'active',
      });
      return id;
    }

    function updateEmployeeProfile(id, data) {
      return db('employees').where({ id }).update(profileValues(data));
    }

    function lockLinkedAccount(employeeId) {
      return db('users').where('employee_id', employeeId).first('id').forUpdate();
    }

    function updateEmployeeActiveStatus(id, isActive) {
      return db('employees').where({ id }).whereNull('exit_date').update({ is_active: isActive });
    }

    function addEmployeeAuditEvent(employeeId, actorUserId, eventType, reason = null) {
      return db('employee_master_audit_events').insert({
        employee_id: employeeId, actor_user_id: actorUserId, event_type: eventType, reason,
      });
    }

    function addCentralAuditEvent(event) {
      return writeAuditEvent(db, event);
    }

    function findEmployeeForTransfer(id) {
      return db('employees').where({ id }).first('id', 'department_id', 'is_active', 'exit_date').forUpdate();
    }

    async function insertBuh({ buhCode, buhName = null, headEmployeeId, status }) {
      const [id] = await db('buh_master').insert({ buh_code: buhCode, buh_name: buhName, head_employee_id: headEmployeeId, status });
      return id;
    }

    function updateBuh(id, { buhCode, buhName, headEmployeeId, status }) {
      return db('buh_master').where({ id }).update({
        buh_code: buhCode, ...(buhName !== undefined && { buh_name: buhName }), head_employee_id: headEmployeeId, status,
      });
    }

    async function insertDivision({ divisionName, buhId }) {
      const [id] = await db('divisions').insert({ division_name: divisionName, buh_id: buhId });
      return id;
    }

    function setDivisionBuh(id, buhId) {
      return db('divisions').where({ id }).whereNull('buh_id').update({ buh_id: buhId });
    }

    function renameDivision(id, divisionName) {
      return db('divisions').where({ id }).update({ division_name: divisionName });
    }

    async function insertDepartment({ divisionId, departmentName }) {
      const [id] = await db('departments').insert({ division_id: divisionId, department_name: departmentName });
      return id;
    }

    function updateDepartment(id, { divisionId, departmentName }) {
      return db('departments').where({ id }).update({ division_id: divisionId, department_name: departmentName });
    }

    async function departmentHasActiveDependents(id) {
      const employee = await db('employees').where({ department_id: id, is_active: true }).whereNull('exit_date').first('id');
      return Boolean(employee || await db('cost_centers').where({ department_id: id, status: 'active' }).first('id'));
    }

    function setDepartmentStatus(id, status) {
      return db('departments').where({ id }).update({ status });
    }

    function assignEmployeeDepartment(id, departmentId) {
      return db('employees').where({ id }).whereNull('department_id').update({ department_id: departmentId });
    }

    function transferEmployeeDepartment(id, currentDepartmentId, departmentId) {
      return db('employees').where({ id, department_id: currentDepartmentId }).update({ department_id: departmentId });
    }

    return {
      history: organizationHistoryRepository(db),
      listBuh, listDivisions, listDepartments, listEmployees, findBuh, findBuhHeadedBy, buhHasDivisions, findDivision, findDepartment, findEmployee,
      findEmployeeForTransfer, transferEmployeeDepartment, listEmployeeDirectory, getEmployee, listEmployeeManagers,
      findEmployeeProfile, findEmployeeCode, findEmployeeEmail, insertEmployee, updateEmployeeProfile,
      updateEmployeeActiveStatus, addEmployeeAuditEvent, addCentralAuditEvent, lockLinkedAccount,
      lockEmployeeAccount: (id, actorUserId) => lockEmployeeAccount(db, id, actorUserId),
      clearLinkedAccountRecovery: id => invalidateAccountAccess(db, id),
      suspendEmployeeAccount: (account, audit) => suspendEmployeeAccount(db, account, audit),
      insertBuh, updateBuh, insertDivision, setDivisionBuh, renameDivision, divisionHasActiveDepartments, setDivisionStatus,
      insertDepartment, updateDepartment,
      setDepartmentStatus, departmentHasActiveDependents, assignEmployeeDepartment,
      listCostCenters, getCostCenter, findCostCenter, isCostCenterLinked, insertCostCenter, updateCostCenter, updateCostCenterStatus,
    };
  }

  return {
    listBuh: (filters) => repository(database()).listBuh(filters),
    listDivisions: (filters) => repository(database()).listDivisions(filters),
    listDepartments: (filters) => repository(database()).listDepartments(filters),
    listEmployees: (filters) => database().transaction(trx => repository(trx).listEmployeeDirectory(filters), { readOnly: true }),
    getEmployee: (id, options) => database().transaction(trx => repository(trx).getEmployee(id, options), { readOnly: true }),
    listEmployeeManagers: filters => repository(database()).listEmployeeManagers(filters),
    withConnection: (connection, options) => repository(connection, options),
    listCostCenters: (filters) => database().transaction(trx => repository(trx).listCostCenters(filters), { readOnly: true }),
    getCostCenter: (id, options) => database().transaction(trx => repository(trx).getCostCenter(id, options), { readOnly: true }),
    listEmployeeOrganizationHistory: (id, filters) => database().transaction(
      trx => organizationHistoryRepository(trx).list(id, filters), { readOnly: true },
    ),
    transaction: (work) => database().transaction((trx) => work(repository(trx))),
  };
}

module.exports = { createOrganizationRepository };
