'use strict';

const { createHash } = require('node:crypto');
const { ROLES } = require('../auth/auth.types.js');
const { readScopesForUsers } = require('./access-grants.service.js');

const sortColumns = Object.freeze({
  id: 'u.id', name: 'e.full_name', email: 'e.work_email', role: 'r.code', status: 'u.status',
  lastLoginAt: 'lastLoginAt',
});

function accountQuery(db) {
  return db('users as u').join('employees as e', 'e.id', 'u.employee_id').join('roles as r', 'r.id', 'u.role_id');
}

function accountFields(db, query) {
  const lastLogin = db('sessions').whereColumn('user_id', 'u.id').max('created_at');
  return query.select('u.id', 'u.employee_id as employeeId', 'r.code as role', 'r.name as roleName', 'u.status',
    'e.full_name as name', 'e.work_email as email', 'e.is_active as isActive', 'e.exit_date as exitDate',
    'u.password_change_required as mustSetPassword', 'u.temporary_password_expires_at as temporaryExpiry',
    lastLogin.as('lastLoginAt'));
}

function accountRevision(row) {
  return createHash('sha256').update(JSON.stringify([
    row.id, row.employeeId, row.name, row.email, row.role, row.status, row.employeeActive,
  ])).digest('hex');
}

function userAccountView(row) {
  const account = {
    id: row.id, employeeId: row.employeeId, name: row.name, employeeName: row.name, email: row.email,
    role: row.role, roleName: row.roleName, status: row.status,
    employeeActive: Boolean(row.isActive) && row.exitDate == null,
    credentialSetupPending: Boolean(row.mustSetPassword) && row.temporaryExpiry == null,
    lastLoginAt: row.lastLoginAt ? new Date(row.lastLoginAt).toISOString() : null,
  };
  return { ...account, revision: accountRevision(account) };
}

async function withScopes(db, rows) {
  if (!rows.length) return [];
  const grouped = await readScopesForUsers(db, rows.map(row => row.id));
  return rows.map(row => ({ ...userAccountView(row), scopes: grouped.get(Number(row.id)) ?? [] }));
}

async function readAccount(db, id) {
  const row = await accountFields(db, accountQuery(db).where('u.id', id)).first();
  return row ? (await withScopes(db, [row]))[0] : null;
}

function filterSearch(query, term) {
  if (!term) return;
  const pattern = '%' + term.replace(/[!%_]/gu, '!$&') + '%';
  query.where(group => group.whereRaw("e.full_name LIKE ? ESCAPE '!'", [pattern])
    .orWhereRaw("e.work_email LIKE ? ESCAPE '!'", [pattern]));
}

function roleOptions(db) {
  return db('roles').whereIn('code', ROLES).select('id', 'code', 'name').orderBy('id');
}

async function listAccounts(db, filters) {
  const matching = accountQuery(db);
  filterSearch(matching, filters.q);
  if (filters.role) matching.where('r.code', filters.role);
  if (filters.status) matching.where('u.status', filters.status);
  const { count } = await matching.clone().count({ count: 'u.id' }).first();
  const total = Number(count);
  const totalPages = Math.max(1, Math.ceil(total / filters.pageSize));
  const page = Math.min(filters.page, totalPages);
  const rows = await accountFields(db, matching).orderBy(sortColumns[filters.sort], filters.direction).orderBy('u.id')
    .limit(filters.pageSize).offset((page - 1) * filters.pageSize);
  return { items: await withScopes(db, rows), pagination: { total, totalPages, page, pageSize: filters.pageSize } };
}

function availableEmployees(db, q) {
  const query = db('employees as e').leftJoin('users as u', 'u.employee_id', 'e.id')
    .whereNull('u.id').where('e.is_active', true).whereNull('e.exit_date');
  filterSearch(query, q);
  return query.select('e.id', 'e.full_name as name', 'e.work_email as email')
    .orderBy('e.full_name').orderBy('e.id').limit(50);
}

module.exports = { readAccount, listAccounts, availableEmployees, roleOptions };
