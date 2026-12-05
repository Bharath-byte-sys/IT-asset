'use strict';

const { eligibleBuh, eligibleDivision, eligibleDepartment } = require('../organization/organization-eligibility.js');
const { buhDisplayLabelSql } = require('../organization/buh-display-label.js');

function link(id) {
  return id == null ? null : { id };
}

async function readLookups(db, kind, { buhId, divisionId, departmentId }, { hideEmployeeCodes = false } = {}) {
  switch (kind) {
    case 'buhs': {
      const rows = await db('buh_master as b').modify(eligibleBuh, 'b')
        .leftJoin('employees as head', 'head.id', 'b.head_employee_id')
        .select('b.id', 'b.status', 'head.full_name as headName',
          db.raw(buhDisplayLabelSql(db, { hideEmployeeCodes }) + ' AS name')).orderBy('name').orderBy('b.id');
      return rows.map(({ id, status, headName, name }) => ({ id, status, name, headEmployee: headName ? { fullName: headName } : null }));
    }
    case 'divisions': {
      const rows = await db('divisions as v').modify(eligibleDivision, 'v').where('v.buh_id', buhId ?? null)
        .select('v.id', 'v.division_name as divisionName', 'v.status', 'v.buh_id as parentBuhId')
        .orderBy('v.division_name').orderBy('v.id');
      return rows.map(({ id, divisionName, status, parentBuhId }) => ({ id, divisionName, status, buh: link(parentBuhId) }));
    }
    case 'departments': {
      const rows = await db('departments as d').modify(eligibleDepartment, 'd')
        .where('d.division_id', divisionId ?? null).where('eligible_division.buh_id', buhId ?? null)
        .select('d.id', 'd.department_name as departmentName', 'd.status', 'd.division_id as parentDivisionId',
          'eligible_division.buh_id as parentBuhId')
        .orderBy('d.department_name').orderBy('d.id');
      return rows.map(({ id, departmentName, status, parentDivisionId, parentBuhId }) =>
        ({ id, departmentName, status, division: link(parentDivisionId), buh: link(parentBuhId) }));
    }
    case 'employees':
      return db('employees').where({ department_id: departmentId, is_active: true })
        .select('id', 'full_name as fullName').orderBy('full_name').orderBy('id');
  }
}

module.exports = { readLookups };
