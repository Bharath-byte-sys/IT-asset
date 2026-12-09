'use strict';

function openCustody(db, assetId) {
  return db('asset_assignments').where('open_asset_id', assetId).first('id', 'employee_id');
}

function sameCustody(left, right) {
  const id = row => row?.id == null ? null : String(row.id);
  return id(left) === id(right) && (left?.employee_id ?? null) === (right?.employee_id ?? null);
}

// Clearance and exit use the same employee row lock. Take custody locks
// afterwards and recheck the initial assignment read before making changes.
async function lockCustodyEmployees(trx, ...values) {
  const ids = [...new Set(values.filter(value => value != null).map(Number))].sort((left, right) => left - right);
  for (const id of ids) await trx('employees').where({ id }).forUpdate().first('id');
}

module.exports = { openCustody, sameCustody, lockCustodyEmployees };
