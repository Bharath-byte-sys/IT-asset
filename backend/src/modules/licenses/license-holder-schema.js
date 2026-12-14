'use strict';

// Recorded license holders (migration 20261214000001): an allocation can name a person, mailbox or SIM number that
// the subscription already records, instead of an employee. Startup detects the migrated column so the same code
// still runs against a database that has not been migrated.
const state = { enabled: false };

async function detectRecordedHolders(db) {
  const [rows] = await db.raw("SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() " +
    "AND table_name = 'license_allocations' AND column_name = 'holder_label'");
  state.enabled = Number(rows[0].n) === 1;
  return state.enabled;
}

const recordedHoldersEnabled = () => state.enabled;
const setRecordedHolders = enabled => { state.enabled = Boolean(enabled); };

// Employee name, or the recorded holder when the seat has no employee.
function holderNameSql(alias = 'a', employeeAlias = 'e') {
  return state.enabled ? 'COALESCE(' + employeeAlias + '.full_name, ' + alias + '.holder_label)' : employeeAlias + '.full_name';
}

module.exports = { detectRecordedHolders, holderNameSql, recordedHoldersEnabled, setRecordedHolders };
