'use strict';

function link(id) {
  return id == null ? null : { id };
}

async function readLookups(db, kind, { buhId, divisionId, departmentId }) {
  switch (kind) {
    case 'buhs': {
      const rows = await db('buh_master as b').leftJoin('employees as head', 'head.id', 'b.head_employee_id').whereNull('b.archived_at')
        .select('b.id', 'b.status', 'head.full_name as headName').orderBy('headName').orderBy('b.id');
      return rows.map(({ id, status, headName }) => ({ id, status, headEmployee: headName ? { fullName: headName } : null }));
    }
    case 'divisions': {
      // A missing parent selects only legacy rows without a BUH so old drafts remain editable.
      const rows = await db('divisions').where('buh_id', buhId ?? null).whereNull('archived_at')
        .select('id', 'division_name as divisionName', 'buh_id as parentBuhId').orderBy('division_name').orderBy('id');
      return rows.map(({ id, divisionName, parentBuhId }) => ({ id, divisionName, buh: link(parentBuhId) }));
    }
    case 'departments': {
      const rows = await db('departments as d').leftJoin('divisions as v', 'v.id', 'd.division_id')
        .where('d.division_id', divisionId ?? null).where('v.buh_id', buhId ?? null).whereNull('d.archived_at')
        .select('d.id', 'd.department_name as departmentName', 'd.status', 'd.division_id as parentDivisionId', 'v.buh_id as parentBuhId')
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
