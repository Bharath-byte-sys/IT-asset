'use strict';

// The configured BUH Name (buh_master.buh_name) is the preferred public label for a BUH everywhere.
// When a BUH has no name yet, each caller keeps its existing privacy-safe fallback (head name,
// non-employee BUH code, or "BUH <id>"). Historical snapshots keep their BUH id, so the label is
// read from the current master record and cost attribution is unaffected.

const identifier = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/u;

function quoteColumn(column) {
  if (!identifier.test(column)) throw new Error('Invalid BUH id column: ' + column);
  return column.split('.').map(part => '`' + part + '`').join('.');
}

// SQL text for the configured name of the BUH whose id is in `idColumn`, or NULL.
function configuredBuhNameSql(idColumn) {
  return '(SELECT NULLIF(TRIM(configured_buh.buh_name), \'\') FROM buh_master AS configured_buh ' +
    'WHERE configured_buh.id = ' + quoteColumn(idColumn) + ')';
}

// Snapshot labels use exact-byte (utf8mb4_bin) columns while the master name uses the schema collation.
// MySQL cannot merge two column collations, so both operands are given the schema's display collation.
const labelCollation = 'utf8mb4_0900_as_ci';

// SQL text preferring the configured name, then the caller's existing label expression.
function preferBuhNameSql(idColumn, fallbackSql) {
  return 'COALESCE(' + configuredBuhNameSql(idColumn) + ' COLLATE ' + labelCollation + ', ' +
    'CONVERT(' + fallbackSql + ' USING utf8mb4) COLLATE ' + labelCollation + ')';
}

module.exports = { configuredBuhNameSql, preferBuhNameSql, labelCollation };
