'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');

const { preferBuhNameSql } = require('./buh-name.js');

const table = 'employee_organization_history';

function organizationHistoryRepository(db) {
  async function currentDate() {
    const row = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today")).first();
    return row.today;
  }

  async function list(id, { hideEmployeeBuhCodes = false } = {}) {
    if (!await db('employees').where({ id }).first('id')) return null;
    // The recorded label stays in history; a configured BUH Name for the same BUH id is shown first.
    const buhLabel = db.raw(preferBuhNameSql('h.buh_id', hideEmployeeBuhCodes
      ? `CASE WHEN EXISTS (SELECT 1 FROM employees code_owner
          WHERE LOCATE(code_owner.employee_code, h.buh_label) > 0)
        THEN CONCAT('BUH ', h.buh_id) ELSE h.buh_label END`
      : 'h.buh_label') + ' AS buhLabel');
    const periods = await db(table + ' as h').where('h.employee_id', id)
      .leftJoin('users as actor', 'actor.id', 'h.actor_user_id')
      .leftJoin('employees as actor_employee', 'actor_employee.id', 'actor.employee_id').select(
      'h.id', 'h.buh_id as buhId', 'h.division_id as divisionId', 'h.department_id as departmentId',
      buhLabel, 'h.division_name as divisionName', 'h.department_name as departmentName', 'h.source', 'h.reason',
      'actor_employee.full_name as actorName',
      db.raw("DATE_FORMAT(h.recorded_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS recordedAt"),
      db.raw("DATE_FORMAT(h.effective_from, '%Y-%m-%d') AS effectiveFrom"),
      db.raw("DATE_FORMAT(h.effective_to, '%Y-%m-%d') AS effectiveTo"),
    ).orderBy('h.effective_from', 'desc').orderBy('h.id', 'desc');
    const today = await currentDate();
    const items = periods.map(row => ({
      id: row.id,
      buh: row.buhId === null ? null : { id: row.buhId, buhName: row.buhLabel, displayLabel: row.buhLabel },
      division: row.divisionId === null ? null : { id: row.divisionId, divisionName: row.divisionName },
      department: row.departmentId === null ? null : { id: row.departmentId, departmentName: row.departmentName },
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      status: row.effectiveTo === null ? 'current' : 'closed',
      source: row.source,
      reason: row.reason,
      actorName: row.actorName,
      recordedAt: row.recordedAt,
    }));
    return { items, currentDate: today, earliestEffectiveDate: items.find(item => item.status === 'current')?.effectiveFrom ?? today };
  }

  async function departmentSnapshot(id) {
    if (id === null) return { department_id: null, division_id: null, buh_id: null };
    return db('departments as d').where('d.id', id)
      .leftJoin('divisions as v', 'v.id', 'd.division_id')
      .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
      .leftJoin('employees as code_owner', 'code_owner.employee_code', 'b.buh_code')
      .first('d.id as department_id', 'v.id as division_id', 'b.id as buh_id', 'd.department_name', 'v.division_name',
        db.raw(`CASE WHEN code_owner.id IS NULL THEN b.buh_code
          WHEN LOCATE(b.buh_code, code_owner.full_name) = 0 AND CHAR_LENGTH(TRIM(code_owner.full_name)) > 0
            THEN TRIM(code_owner.full_name)
          ELSE CONCAT('BUH ', b.id) END AS buh_label`));
  }

  function findOpen(employeeId) {
    return db(table).where('open_employee_id', employeeId)
      .first('id', 'department_id', db.raw("DATE_FORMAT(effective_from, '%Y-%m-%d') AS effectiveFrom"))
      .forUpdate();
  }

  function close(id, effectiveTo) {
    return db(table).where({ id }).whereNull('effective_to').update({ effective_to: effectiveTo });
  }

  function append({ employeeId, organization, effectiveFrom, source, reason = null, actorUserId = null }) {
    return db(table).insert({
      ...organization, employee_id: employeeId, effective_from: effectiveFrom, source, reason, actor_user_id: actorUserId,
    });
  }

  async function hasLockedAttribution(employeeId, effectiveDate, today) {
    const subscriptions = db('license_allocations').where('employee_id', employeeId).select('subscription_id');
    return Boolean(await officialOnly(db('subscription_cost_allocations'), 'subscription_cost_allocations').where('is_locked', true)
      .whereIn('subscription_id', subscriptions).whereBetween('period_month', [
        effectiveDate.slice(0, 7) + '-01', today.slice(0, 7) + '-01',
      ]).first('id').forShare());
  }

  return { list, currentDate, departmentSnapshot, findOpen, close, append, hasLockedAttribution };
}

module.exports = { organizationHistoryRepository };
