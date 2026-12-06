'use strict';

// Phase 1 SAMPLE financial rows: fictional records carry data_class = 'sample' in the seven financial tables
// (migration 20261208000001). Official reads, postings, reports, notifications and BUH official totals always
// exclude them; only the labelled SAMPLE displays read them. Filtering switches on when startup detects the
// migrated columns, so the same code still runs against a database that has not been migrated.
const FINANCIAL_TABLES = Object.freeze([
  'subscription_terms', 'subscription_financial_history', 'subscription_invoices', 'subscription_documents',
  'subscription_financial_adjustments', 'subscription_cost_allocation_months', 'subscription_cost_allocations',
]);
const OFFICIAL = 'official';
const SAMPLE = 'sample';
const state = { enabled: false };

async function detectFinancialDataClass(db) {
  const [rows] = await db.raw(
    "SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name = 'data_class'" +
    ' AND table_name IN (' + FINANCIAL_TABLES.map(() => '?').join(', ') + ')', FINANCIAL_TABLES);
  state.enabled = Number(rows[0].n) === FINANCIAL_TABLES.length;
  return state.enabled;
}

const sampleDataEnabled = () => state.enabled;
const setFinancialDataClass = enabled => { state.enabled = Boolean(enabled); };

// Query builder: keep only official rows of the table or alias.
function officialOnly(builder, alias) {
  return state.enabled ? builder.where(alias + '.data_class', OFFICIAL) : builder;
}
// Join callback: add the official condition to an ON clause.
function officialOn(join, alias) {
  if (state.enabled) join.andOnVal(alias + '.data_class', '=', OFFICIAL);
  return join;
}
// Raw SQL fragment for hand-written conditions.
function officialSql(alias) {
  return state.enabled ? alias + ".data_class = 'official'" : 'TRUE';
}
// Column projection for displays that show both classes (false when the schema has no classification).
function sampleColumn(db, alias, as = 'isSample') {
  return state.enabled ? db.raw(alias + ".data_class = 'sample' AS ??", [as]) : db.raw('FALSE AS ??', [as]);
}

module.exports = {
  FINANCIAL_TABLES, OFFICIAL, SAMPLE, detectFinancialDataClass, officialOn, officialOnly, officialSql,
  sampleColumn, sampleDataEnabled, setFinancialDataClass,
};
