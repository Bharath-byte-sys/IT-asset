'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { ROLES } = require('../auth/auth.types.js');
const { readEmployeeEdit } = require('../organization/organization.validation.js');

const statuses = ['active', 'disabled'];
const sorts = ['name', 'email', 'role', 'status', 'lastLoginAt', 'id'];

function invalid(message) {
  return new AuthError(400, 'INVALID_USER_ACCOUNT_INPUT', message);
}

function fields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.includes(key))) {
    throw invalid('Use the supported user account fields.');
  }
}

function positiveId(value, label, maximum = 4294967295) {
  if (!['string', 'number'].includes(typeof value) || !/^[1-9]\d*$/u.test(String(value)) || Number(value) > maximum) {
    throw invalid('Enter a valid ' + label + '.');
  }
  return Number(value);
}

function choice(value, allowed, label) {
  if (!allowed.includes(value)) throw invalid('Select a valid ' + label + '.');
  return value;
}

function optionalText(value, size, label) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || [...value].length > size || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw invalid('Enter up to ' + size + ' characters for ' + label + '.');
  }
  return value.trim();
}

function revision(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
    throw invalid('Reload the user before saving changes.');
  }
  return value;
}

function readList(query) {
  fields(query, ['q', 'role', 'status', 'sort', 'direction', 'page', 'pageSize']);
  return {
    q: optionalText(query.q, 254, 'search'),
    role: query.role === undefined ? undefined : choice(query.role, ROLES, 'role'),
    status: query.status === undefined ? undefined : choice(query.status, statuses, 'status'),
    sort: choice(query.sort ?? 'name', sorts, 'sort option'),
    direction: choice(query.direction ?? 'asc', ['asc', 'desc'], 'sort direction'),
    page: positiveId(query.page ?? 1, 'page'),
    pageSize: positiveId(query.pageSize ?? 15, 'page size', 100),
  };
}

function readLookup(query) {
  fields(query, ['q', 'page']);
  const page = query.page === undefined ? 1 : positiveId(query.page, 'page number', 10000);
  return { q: optionalText(query.q, 254, 'employee search'), page };
}

function readCreate(body) {
  fields(body, ['employeeId', 'role', 'status', 'initialScope', 'reason']);
  const role = choice(body.role, ROLES, 'role');
  if (role === 'business_user' && !body.initialScope) throw invalid('A Business User must have at least one organization scope.');
  if (role !== 'business_user' && Object.hasOwn(body, 'initialScope')) throw invalid('Only Business Users receive organization scopes.');
  return { employeeId: positiveId(body.employeeId, 'employee ID'), role,
    status: choice(body.status ?? 'disabled', statuses, 'account status'), initialScope: body.initialScope,
    reason: optionalText(body.reason, 255, 'reason') };
}

function readEdit(body) {
  fields(body, ['name', 'email', 'role', 'initialScope', 'reason', 'expectedRevision']);
  const profile = {
    ...(Object.hasOwn(body, 'name') && { fullName: body.name }),
    ...(Object.hasOwn(body, 'email') && { workEmail: body.email }),
  };
  const role = Object.hasOwn(body, 'role') ? choice(body.role, ROLES, 'role') : undefined;
  if (!Object.keys(profile).length && role === undefined) throw invalid('Provide a profile or role change.');
  if (Object.hasOwn(body, 'initialScope') && (role !== 'business_user' || !body.initialScope)) {
    throw invalid('Select a Business User role and an organization scope.');
  }
  return { profile: Object.keys(profile).length ? readEmployeeEdit(profile) : {}, role, initialScope: body.initialScope,
    reason: optionalText(body.reason, 255, 'reason'), expectedRevision: revision(body.expectedRevision) };
}

function readStatus(body) {
  fields(body, ['status', 'reason', 'expectedRevision']);
  return { status: choice(body.status, statuses, 'account status'), reason: optionalText(body.reason, 255, 'reason'),
    expectedRevision: revision(body.expectedRevision) };
}

function readReset(body = {}) {
  fields(body, ['reason']);
  return optionalText(body.reason, 255, 'reason');
}

module.exports = { statuses, positiveId, readList, readLookup, readCreate, readEdit, readStatus, readReset };
