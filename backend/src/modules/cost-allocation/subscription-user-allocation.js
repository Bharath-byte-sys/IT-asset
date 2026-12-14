'use strict';

// A subscription's own recorded users. Each saved source entry (the person or account shown under
// "Source entries" on the subscription) names its division and department. When no saved allocation rule
// covers a day, the cost is split across departments by these users, so a subscription that is already
// allocated does not need a second, manual allocation. Entries without a known department stay visible
// as unattributed cost. Saved rules still take precedence.
const { readDraftNotes } = require('../subscriptions/subscription-draft.validation.js');
const { readSourceEntries } = require('../subscriptions/subscription-source-entries.js');

const METHOD = 'source_users';
const key = value => String(value ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();

// Same rule as the catalog importer: the master department is the source base name plus the division suffix,
// for example "R&D (PS)" in "Power Engineering (S)" is "Research & Development (S)".
function createDepartmentMatcher(divisions, departments) {
  const divisionByName = new Map(divisions.map(division => [key(division.divisionName), division]));
  const departmentById = new Map(departments.map(department => [Number(department.id), department]));
  return entry => {
    if (entry.departmentId != null) {
      const corrected = departmentById.get(Number(entry.departmentId));
      return corrected ? { department: corrected } : { reason: 'department_not_found' };
    }
    const divisionText = String(entry.division ?? '').trim();
    const departmentText = String(entry.department ?? '').trim();
    if (!divisionText && !departmentText) return { reason: 'blank' };
    if (key(divisionText) === 'org' && key(departmentText) === 'org') return { reason: 'organization' };
    const division = divisionByName.get(key(divisionText));
    if (!division) return { reason: 'division_not_found' };
    const inDivision = departments.filter(department => Number(department.divisionId) === Number(division.id));
    const exact = inDivision.find(department => key(department.departmentName) === key(departmentText));
    if (exact) return { department: exact };
    const suffix = (division.divisionName.match(/\((S|L)\)\s*$/u) || [])[1];
    const base = departmentText.replace(/\s*\((?:PS|PL|S|L)\)\s*$/u, '').replace(/^R&D$/iu, 'Research & Development').trim();
    const names = [base + (suffix ? ' (' + suffix + ')' : ''), base].map(key);
    const alias = inDivision.find(department => names.includes(key(department.departmentName)));
    return alias ? { department: alias } : { reason: 'department_not_found' };
  };
}

function entriesOf(internalNotes) {
  try {
    return readSourceEntries(readDraftNotes(internalNotes).metadata.provenance);
  } catch {
    return [];
  }
}

// Returns null when the subscription records no user with a known department (for example "Org / Org").
function summarizeUserAllocation(internalNotes, match) {
  const entries = entriesOf(internalNotes);
  if (!entries.length) return null;
  const byDepartment = new Map();
  const unattributed = [];
  for (const entry of entries) {
    const { department, reason } = match(entry);
    if (!department) {
      unattributed.push({ sourceKey: entry.sourceKey, division: entry.division ?? null, department: entry.department ?? null, reason });
      continue;
    }
    const id = Number(department.id);
    const row = byDepartment.get(id) ?? {
      departmentId: id, departmentName: department.departmentName, divisionId: department.divisionId ?? null,
      divisionName: department.divisionName ?? null, buhId: department.buhId ?? null, buhName: department.buhName ?? null, users: 0,
    };
    row.users += 1;
    byDepartment.set(id, row);
  }
  if (!byDepartment.size) return null;
  return {
    method: METHOD, totalUsers: entries.length, unattributedUsers: unattributed.length, unattributed,
    departments: [...byDepartment.values()].sort((a, b) => b.users - a.users || a.departmentId - b.departmentId),
  };
}

async function loadOrganization(db) {
  const [divisions, departments] = await Promise.all([
    db('divisions').select('id', 'division_name as divisionName'),
    db('departments as d').leftJoin('divisions as v', 'v.id', 'd.division_id').leftJoin('buh_master as b', 'b.id', 'v.buh_id')
      .where('d.status', 'active')
      .select('d.id', 'd.department_name as departmentName', 'v.id as divisionId', 'v.division_name as divisionName',
        'b.id as buhId', 'b.buh_name as buhName'),
  ]);
  return createDepartmentMatcher(divisions, departments);
}

// rows: [{ id, internalNotes }]. Returns Map(subscriptionId -> allocation).
async function loadUserAllocations(db, rows) {
  const withEntries = rows.filter(row => entriesOf(row.internalNotes).length > 0);
  if (!withEntries.length) return new Map();
  const match = await loadOrganization(db);
  return new Map(withEntries.flatMap(row => {
    const allocation = summarizeUserAllocation(row.internalNotes, match);
    return allocation ? [[Number(row.id), allocation]] : [];
  }));
}

async function loadUserAllocation(db, subscriptionId) {
  const row = await db('subscriptions').where('id', subscriptionId).first('id', 'internal_notes as internalNotes');
  return row ? (await loadUserAllocations(db, [row])).get(Number(subscriptionId)) ?? null : null;
}

// Display copy without per-entry details.
function publicUserAllocation(allocation) {
  if (!allocation) return null;
  const { unattributed, ...summary } = allocation;
  return summary;
}

module.exports = {
  METHOD, createDepartmentMatcher, entriesOf, loadOrganization, loadUserAllocation, loadUserAllocations, publicUserAllocation, summarizeUserAllocation,
};
