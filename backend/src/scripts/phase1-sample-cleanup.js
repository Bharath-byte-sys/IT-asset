'use strict';

const { createHash } = require('node:crypto');
const { FINANCIAL_TABLES, SAMPLE } = require('../modules/finance/financial-data-class.js');

const purpose = 'phase1_sample_financial_cleanup';
const expectedCounts = {
  subscription_terms: 14,
  subscription_financial_history: 11,
  subscription_invoices: 11,
  subscription_documents: 25,
  subscription_financial_adjustments: 1,
  subscription_cost_allocation_months: 10,
  subscription_cost_allocations: 15,
};

async function sampleCounts(db) {
  const entries = await Promise.all(FINANCIAL_TABLES.map(async table => {
    const row = await db(table).where('data_class', SAMPLE).count('* as count').first();
    return [table, Number(row.count)];
  }));
  return Object.fromEntries(entries);
}

function completeImport(counts) {
  return Object.entries(expectedCounts).every(([table, expected]) => counts[table] === expected);
}

async function withSampleLock(db, database, work) {
  const suffix = createHash('sha256').update(database).digest('hex').slice(0, 32);
  const name = 'phase1_sample_finance:' + suffix;
  const connection = await db.client.acquireConnection();
  try {
    const [[{ granted }]] = await db.raw('SELECT GET_LOCK(?, 5) AS granted', [name]).connection(connection);
    if (Number(granted) !== 1) throw new Error('Another SAMPLE import or cleanup is in progress.');
    try {
      return await work();
    } finally {
      await db.raw('SELECT RELEASE_LOCK(?)', [name]).connection(connection);
    }
  } finally {
    await db.client.releaseConnection(connection);
  }
}

async function createAnchors(trx, anchors) {
  await trx('app_settings').insert(anchors.map(([table, key]) => ({
    setting_key: key,
    setting_value: JSON.stringify({ purpose, table }),
    revision: 1,
    updated_by: 22,
    updated_at: trx.fn.now(3),
  })));
}

async function cleanup(trx, anchors, { apply, reason }) {
  const counts = await sampleCounts(trx);
  const settings = await trx('app_settings').whereIn('setting_key', anchors.map(([, key]) => key))
    .forUpdate().select('setting_key', 'setting_value');
  if (!settings.length && !Object.values(counts).some(Boolean)) return { status: 'empty', counts };

  const rows = new Map(settings.map(row => [row.setting_key, typeof row.setting_value === 'string'
    ? JSON.parse(row.setting_value) : row.setting_value]));
  for (const [table, key] of anchors) {
    if (rows.get(key)?.purpose !== purpose || rows.get(key)?.table !== table) {
      throw new Error('Invalid SAMPLE cleanup anchor for ' + table + '.');
    }
  }
  if (!apply) return { status: 'dry-run', counts };

  for (const [, key] of anchors) {
    const removed = await trx('app_settings').where('setting_key', key).delete();
    if (removed !== 1) throw new Error('A SAMPLE cleanup anchor changed during cleanup.');
  }
  if (Object.values(await sampleCounts(trx)).some(Boolean)) throw new Error('SAMPLE cleanup was incomplete.');
  await trx('audit_logs').insert({
    actor_user_id: null, module: 'sample_financials', action: 'sample_financials_removed',
    record_id: null, occurred_at: trx.fn.now(3), new_values: JSON.stringify({ dataClass: SAMPLE, counts, reason }),
    remarks: 'Removed classified Phase 1 SAMPLE rows. Retained verified private document copies.',
  });
  return { status: 'cleaned', counts };
}

module.exports = { withSampleLock, sampleCounts, completeImport, createAnchors, cleanup };
