'use strict';

const { getDatabase } = require('../../config/database.js');

const scopeColumn = new Map([
  ['buh', 'buh_id'],
  ['division', 'division_id'],
  ['department', 'department_id'],
]);

const buhFields = ['b.id as buhId', 'b.status as buhStatus', 'b.head_employee_id as buhHeadEmployeeId'];

function createOrganizationAccessRepository(database = getDatabase) {
  function forConnection(db, lock) {
    const current = query => lock ? query.forShare() : query;

    return {
      async findEligibleAccount(userId, role, permission) {
        return current(db('users as u')
          .innerJoin('employees as e', 'e.id', 'u.employee_id')
          .innerJoin('roles as r', 'r.id', 'u.role_id')
          .innerJoin('role_permissions as rp', 'rp.role_id', 'r.id')
          .innerJoin('permissions as p', 'p.id', 'rp.permission_id')
          .where({
            'u.id': userId,
            'u.status': 'active',
            'u.password_change_required': false,
            'e.is_active': true,
            'r.code': role,
            'p.code': permission,
          })
          .whereNull('u.temporary_password_expires_at')
          .first('u.employee_id as employeeId'));
      },

      findBusinessDashboardGrants(userId) {
        return db('user_organization_scopes as s')
          .leftJoin('departments as d', 'd.id', 's.department_id')
          .leftJoin('divisions as v', 'v.id', db.raw('COALESCE(s.division_id, d.division_id)'))
          .leftJoin('buh_master as b', 'b.id', db.raw('COALESCE(s.buh_id, v.buh_id)'))
          .leftJoin('employees as code_owner', 'code_owner.employee_code', 'b.buh_code')
          .where('s.user_id', userId)
          .where(builder => builder.whereNull('b.id').orWhere('b.status', 'Active'))
          .select('s.buh_id as buhId', 's.division_id as divisionId', 's.department_id as departmentId',
            db.raw(`CASE
              WHEN s.department_id IS NOT NULL THEN d.department_name
              WHEN s.division_id IS NOT NULL THEN v.division_name
              ELSE COALESCE(NULLIF(TRIM(b.buh_name), ''), CASE WHEN code_owner.id IS NULL THEN NULLIF(TRIM(b.buh_code), '') END,
                CONCAT('BUH ', b.id))
            END AS name`))
          .orderBy('s.id');
      },

      async findTarget(kind, id) {
        if (kind === 'buh') {
          return current(db('buh_master as b').where('b.id', id).first(buhFields));
        }
        if (kind === 'division') {
          return current(db('divisions as v')
            .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
            .where('v.id', id)
            .first(['v.id as divisionId', ...buhFields]));
        }
        if (kind === 'department') {
          return current(db('departments as d')
            .innerJoin('divisions as v', 'v.id', 'd.division_id')
            .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
            .where('d.id', id)
            .first(['d.id as departmentId', 'v.id as divisionId', ...buhFields]));
        }
        return undefined;
      },

      async hasScope(userId, kind, id) {
        const key = scopeColumn.get(kind);
        if (!key) return false;
        return Boolean(await current(db('user_organization_scopes')
          .where({ user_id: userId, [key]: id })
          .first('id')));
      },
    };
  }

  return {
    findEligibleAccount: (...args) => forConnection(database(), false).findEligibleAccount(...args),
    transaction(work, { readOnly = false } = {}) {
      return database().transaction(
        transaction => work(forConnection(transaction, !readOnly), transaction),
        readOnly ? { readOnly: true } : {},
      );
    },
  };
}

module.exports = { createOrganizationAccessRepository };
