'use strict';

const { AuthError } = require('../auth/auth.service.js');

const MAX_ID = 4294967295;
const idPattern = /^[1-9][0-9]*$/;

function invalid(message) {
  return new AuthError(400, 'INVALID_ORGANIZATION_INPUT', message);
}

function readId(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'number' && (typeof value !== 'string' || !idPattern.test(value))) {
    throw invalid(label + ' must be a positive ID.');
  }
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1 || id > MAX_ID) {
    throw invalid(label + ' must be a positive ID.');
  }
  return id;
}

function readText(value, label, limit) {
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > limit) {
    throw invalid(label + ' is required and must be at most ' + limit + ' characters.');
  }
  return value.trim();
}

function expectFields(body, permitted) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Expected a JSON object.');
  if (Object.keys(body).some((key) => !permitted.includes(key))) {
    throw invalid('The request includes an unsupported field.');
  }
}

// An empty or null BUH Name clears it. An omitted name leaves a saved name unchanged.
function readBuhName(value) {
  if (value === null || (typeof value === 'string' && !value.trim())) return null;
  return readText(value, 'BUH name', 150).replace(/\s+/gu, ' ');
}

function readBuh(body, existing = false) {
  expectFields(body, ['buhCode', 'buhName', 'headEmployeeId', 'status']);
  if (existing && (!Object.hasOwn(body, 'headEmployeeId') || !Object.hasOwn(body, 'status'))) {
    throw invalid('Provide both the head employee and status when updating a BUH.');
  }
  const status = Object.hasOwn(body, 'status') ? body.status : 'Active';
  if (status !== 'Active' && status !== 'Inactive') throw invalid('Status must be Active or Inactive.');
  return {
    buhCode: readText(body.buhCode, 'BUH code', 50),
    ...(Object.hasOwn(body, 'buhName') ? { buhName: readBuhName(body.buhName) } : existing ? {} : { buhName: null }),
    headEmployeeId: readId(Object.hasOwn(body, 'headEmployeeId') ? body.headEmployeeId : null, 'Head employee', true),
    status,
  };
}

function readDivisionCreate(body) {
  expectFields(body, ['divisionName', 'buhId']);
  return {
    divisionName: readText(body.divisionName, 'Division name', 150),
    buhId: readId(body.buhId, 'BUH'),
  };
}

function readDivisionBuh(body) {
  expectFields(body, ['buhId', 'expectedImpact', 'divisionName']);
  if (!Object.hasOwn(body, 'divisionName') && !Object.hasOwn(body, 'buhId')) {
    throw invalid('Provide a division name or BUH assignment.');
  }
  const update = {
    ...(Object.hasOwn(body, 'divisionName') && { divisionName: readText(body.divisionName, 'Division name', 150) }),
    ...(Object.hasOwn(body, 'buhId') && { buhId: readId(body.buhId, 'BUH', true) }),
  };
  if (!Object.hasOwn(body, 'expectedImpact')) return update;
  const { expectedImpact } = body;
  expectFields(expectedImpact, ['departmentCount', 'employeeCount']);
  const { departmentCount, employeeCount } = expectedImpact;
  if (!update.buhId || ![departmentCount, employeeCount].every(count =>
    Number.isInteger(count) && count >= 0 && count <= MAX_ID)) {
    throw invalid('A confirmed assignment requires valid department and employee counts.');
  }
  return { ...update, expectedImpact: { departmentCount, employeeCount } };
}

function readDepartment(body, existing = false) {
  expectFields(body, ['divisionId', 'departmentName']);
  return {
    divisionId: readId(body.divisionId, 'Division', existing),
    departmentName: readText(body.departmentName, 'Department name', 150),
  };
}

// Departments and Divisions share one status-change shape: a status plus a reason when deactivating.
function readOrganizationStatusChange(body) {
  expectFields(body, ['status', 'reason']);
  const status = readCostCenterStatus(body.status);
  const reason = status === 'inactive' || Object.hasOwn(body, 'reason')
    ? readText(body.reason, 'Status change reason', 255) : null;
  return { status, reason };
}

function readEmployeeDepartment(body) {
  expectFields(body, ['departmentId']);
  return readId(body.departmentId, 'Department');
}

function readEmployeeTransfer(body) {
  expectFields(body, ['buhId', 'divisionId', 'departmentId', 'effectiveDate', 'reason', 'expectedDepartmentId']);
  const { effectiveDate } = body;
  if (typeof effectiveDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(effectiveDate)) {
    throw invalid('Enter a valid transfer date.');
  }
  const parsedDate = new Date(effectiveDate + 'T00:00:00.000Z');
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== effectiveDate) {
    throw invalid('Enter a valid transfer date.');
  }
  return {
    buhId: readId(body.buhId, 'BUH'), divisionId: readId(body.divisionId, 'Division'),
    departmentId: readId(body.departmentId, 'Department'),
    expectedDepartmentId: readId(body.expectedDepartmentId, 'Current department', true),
    effectiveDate, reason: readText(body.reason, 'Transfer reason', 400),
  };
}

function readFilters(query, permitted, maxSearchLength = 200) {
  const filters = {};
  for (const key of permitted) {
    if (key !== 'q' && Object.hasOwn(query, key)) filters[key] = readId(query[key], key);
  }
  if (permitted.includes('q') && Object.hasOwn(query, 'q')) {
    if (typeof query.q !== 'string' || Array.from(query.q.trim()).length > maxSearchLength) {
      throw invalid('Search must be at most ' + maxSearchLength + ' characters.');
    }
    filters.q = query.q.trim();
  }
  return filters;
}

function readCostCenterStatus(value) {
  if (value !== 'active' && value !== 'inactive') throw invalid('Status must be Active or Inactive.');
  return value;
}

function readCostCenterStatusChange(body) {
  expectFields(body, ['status']);
  return readCostCenterStatus(body.status);
}

function readCostCenter(body) {
  expectFields(body, ['costCenterCode', 'costCenterName', 'buhId', 'divisionId', 'departmentId', 'status']);
  const normalize = (value, label, limit) => readText(
    typeof value === 'string' ? value.replace(/\s+/gu, ' ') : value, label, limit,
  );
  return {
    costCenterCode: normalize(body.costCenterCode, 'Cost Center code', 50),
    costCenterName: normalize(body.costCenterName, 'Cost Center name', 150),
    buhId: readId(body.buhId, 'BUH'),
    divisionId: readId(body.divisionId, 'Division'),
    departmentId: readId(body.departmentId, 'Department'),
    status: readCostCenterStatus(body.status),
  };
}

function readCostCenterFilters(query) {
  expectFields(query, ['q', 'buhId', 'divisionId', 'departmentId', 'status', 'page', 'pageSize']);
  const page = readId(query.page ?? 1, 'Page');
  const pageSize = readId(query.pageSize ?? 15, 'Page size');
  if (pageSize > 100) throw invalid('Select a page size of 100 or fewer.');
  return {
    ...readFilters(query, ['q', 'buhId', 'divisionId', 'departmentId']),
    ...(Object.hasOwn(query, 'status') ? { status: readCostCenterStatus(query.status) } : {}),
    page,
    pageSize,
  };
}

const employeeSorts = ['employeeCode', 'fullName', 'workEmail', 'buh', 'division', 'department', 'designation',
  'reportingManager', 'employmentStatus'];
const employeeStatuses = ['active', 'inactive', 'exited'];

function readEmployeeDirectoryFilters(query) {
  expectFields(query, ['q', 'buhId', 'divisionId', 'departmentId', 'status', 'sort', 'direction', 'page', 'pageSize']);
  const filters = readFilters(query, ['q', 'buhId', 'divisionId', 'departmentId']);
  if (query.status !== undefined) {
    if (!employeeStatuses.includes(query.status)) throw invalid('Choose Active, Inactive, or Exited.');
    filters.status = query.status;
  }
  if (query.sort !== undefined) {
    if (!employeeSorts.includes(query.sort)) throw invalid('Choose a supported employee sort field.');
    filters.sort = query.sort;
  }
  if (query.direction !== undefined) {
    if (!['asc', 'desc'].includes(query.direction)) throw invalid('Choose ascending or descending order.');
    filters.direction = query.direction;
  }
  if (query.page !== undefined || query.pageSize !== undefined) {
    filters.page = readId(query.page ?? 1, 'Page');
    filters.pageSize = readId(query.pageSize ?? 15, 'Page size');
    if (filters.pageSize > 100) throw invalid('Select a page size of 100 or fewer.');
  }
  return filters;
}

function readEmployeeManagerFilters(query) {
  const names = ['q', 'excludeId', 'page'];
  expectFields(query, names);
  const filters = readFilters(query, names, 254);
  if (filters.page > 10000) throw invalid('Choose a reporting manager page of 10,000 or fewer.');
  return filters;
}

function readWorkEmail(value) {
  const email = readText(value, 'Official email', 254);
  const emailPattern = /^[A-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+$/iu;
  const [local, domain] = email.split('@');
  if (!emailPattern.test(email) || local.length > 64 || local.startsWith('.') || local.endsWith('.') ||
      local.includes('..') || domain.split('.').some(label => label.length > 63)) {
    throw invalid('Enter a valid official email.');
  }
  return email;
}

const employeeProfileFields = ['fullName', 'workEmail', 'designation', 'reportingManagerId'];

function readEmployeeProfile(body) {
  const profile = {};
  if (Object.hasOwn(body, 'fullName')) profile.fullName = readText(body.fullName, 'Employee name', 200);
  if (Object.hasOwn(body, 'workEmail')) profile.workEmail = readWorkEmail(body.workEmail);
  if (Object.hasOwn(body, 'designation')) {
    profile.designation = body.designation === null || (typeof body.designation === 'string' && !body.designation.trim())
      ? null : readText(body.designation, 'Designation', 150);
  }
  if (Object.hasOwn(body, 'reportingManagerId')) {
    profile.reportingManagerId = readId(body.reportingManagerId, 'Reporting manager', true);
  }
  return profile;
}

function readEmployeeCreate(body) {
  expectFields(body, [...employeeProfileFields, 'employeeCode', 'departmentId', 'buhId', 'divisionId', 'employmentStatus']);
  const employmentStatus = body.employmentStatus ?? 'active';
  if (!['active', 'inactive'].includes(employmentStatus)) throw invalid('New employees must be Active or Inactive.');
  const profile = readEmployeeProfile(body);
  if (!profile.fullName) throw invalid('Employee name is required.');
  if (!profile.workEmail) throw invalid('Official email is required.');
  return {
    employeeCode: readText(body.employeeCode, 'Employee ID', 40),
    departmentId: readId(body.departmentId, 'Department'),
    designation: null,
    reportingManagerId: null,
    ...profile,
    employmentStatus,
    ...(Object.hasOwn(body, 'buhId') && { buhId: readId(body.buhId, 'BUH', true) }),
    ...(Object.hasOwn(body, 'divisionId') && { divisionId: readId(body.divisionId, 'Division') }),
  };
}

function readEmployeeEdit(body) {
  const organizationFields = ['buhId', 'divisionId', 'departmentId', 'expectedDepartmentId', 'effectiveDate', 'reason'];
  expectFields(body, [...employeeProfileFields, ...organizationFields]);
  if (!Object.keys(body).length) throw invalid('Provide at least one employee field.');
  const profile = readEmployeeProfile(body);
  if (!organizationFields.some(field => Object.hasOwn(body, field))) return profile;

  const destination = {
    buhId: readId(body.buhId, 'BUH', true),
    divisionId: readId(body.divisionId, 'Division'),
    departmentId: readId(body.departmentId, 'Department'),
    expectedDepartmentId: readId(body.expectedDepartmentId, 'Current department', true),
  };
  if (destination.expectedDepartmentId != null && destination.expectedDepartmentId !== destination.departmentId) {
    return { ...profile, organization: readEmployeeTransfer({
      ...destination, effectiveDate: body.effectiveDate, reason: body.reason,
    }) };
  }
  if (Object.hasOwn(body, 'effectiveDate') || Object.hasOwn(body, 'reason')) {
    throw invalid('Provide a transfer date and reason only when moving an employee from an existing department.');
  }
  return { ...profile, organization: destination };
}

function readEmployeeDeactivation(body) {
  expectFields(body, ['reason']);
  return readText(body.reason, 'Deactivation reason', 400);
}

function readEmployeeActivation(body) {
  expectFields(body, []);
}

module.exports = {
  invalid, readId, readBuh, readDivisionCreate, readDivisionBuh, readDepartment, readEmployeeDepartment, readEmployeeTransfer, readFilters,
  readCostCenter, readCostCenterFilters, readCostCenterStatusChange,
  readDepartmentStatusChange: readOrganizationStatusChange, readDivisionStatusChange: readOrganizationStatusChange,
  readEmployeeDirectoryFilters, readEmployeeManagerFilters, readEmployeeCreate, readEmployeeEdit,
  readEmployeeDeactivation, readEmployeeActivation,
};
