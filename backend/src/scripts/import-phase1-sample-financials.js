'use strict';

// Phase 1 SAMPLE financial import: copies the 14 fictional scenarios of the demo database into the existing financial
// tables of the target, attached to the verified existing subscriptions and organization, with data_class = 'sample'.
//  - Requires migration 20261208000001 (data_class columns and class-aware posting triggers).
//  - Sample terms use status 'sample' (never 'current'); sample months/lines are separate from official postings.
//  - Approval requests and allocation rules are NOT imported: they would become actionable or drive official postings.
//  - One transaction; refuses to run twice; files are copied and checksum-verified before the rows are written.
//  - The main database requires --production-authorized (separate owner authorization).
// Usage: node src/scripts/import-phase1-sample-financials.js [--apply] [--verify] --target-db=<db> [--target-documents=<dir>]
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadEnvironment } = require('../config/env.js');
const { mapping, buildDataset, connect } = require('./import-phase1-demo-preview.js');
const { readDepartments } = require('../modules/finance/cost-allocation-preview.repository.js');
const { FINANCIAL_TABLES, SAMPLE } = require('../modules/finance/financial-data-class.js');
const { SAMPLE_CLEANUP_ANCHORS } = require('../../database/migrations/20261208000001_add_financial_sample_data_class.cjs');
const { readDocumentSettings } = require('../modules/subscription-documents/subscription-document.service.js');
const { withSampleLock, sampleCounts, completeImport, createAnchors, cleanup } = require('./phase1-sample-cleanup.js');

const MAIN_DATABASE = 'it_asset_management';
const SAMPLE_REASON = 'SAMPLE DATA — fictional Phase 1 scenario, not company expenditure';
const SAMPLE_POLICY = 'SAMPLE DATA — NOT AN APPROVED ACCOUNTING POLICY';
const SAMPLE_ACTORS = new Set([22, 23, 24]); // fictional SMP test accounts that recorded the scenarios

const option = (name, fallback) => {
  const found = process.argv.find(arg => arg.startsWith('--' + name + '='));
  return found ? found.slice(name.length + 3) : fallback;
};
const flag = name => process.argv.includes('--' + name);
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const hex = value => Buffer.isBuffer(value) ? value.toString('hex') : String(value).toLowerCase();
const truncate = (text, length) => text.length > length ? text.slice(0, length - 1) + '…' : text;

async function requireMigration(target) {
  const [rows] = await target.raw("SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE()"
    + " AND column_name = 'data_class' AND table_name IN (" + FINANCIAL_TABLES.map(() => '?').join(', ') + ')', FINANCIAL_TABLES);
  if (Number(rows[0].n) !== FINANCIAL_TABLES.length) throw new Error('Run migration 20261208000001 on the target first.');
}

async function sourceRows(source, sid) {
  const terms = await source('subscription_terms').where('subscription_id', sid).orderBy('id');
  const termIds = terms.map(term => term.id);
  return {
    terms,
    history: termIds.length ? await source('subscription_financial_history').whereIn('subscription_term_id', termIds).orderBy('id') : [],
    invoices: await source('subscription_invoices').where('subscription_id', sid).orderBy('id'),
    documents: await source('subscription_documents').where('subscription_id', sid).orderBy('id'),
    months: await source('subscription_cost_allocation_months').where('subscription_id', sid).orderBy('period_month'),
    lines: await source('subscription_cost_allocations').where('subscription_id', sid).orderBy('id'),
    adjustments: await source('subscription_financial_adjustments').where('subscription_id', sid).orderBy('id'),
  };
}

async function importScenario(trx, scenario, raw, names, inserted) {
  const subscriptionId = scenario.subscriptionId;
  const actor = id => {
    if (!SAMPLE_ACTORS.has(Number(id))) throw new Error(scenario.scenarioRef + ': unexpected source actor ' + id);
    return Number(id);
  };
  const termIds = new Map();
  for (const term of raw.terms) {
    const [id] = await trx('subscription_terms').insert({
      subscription_id: subscriptionId, plan_name: term.plan_name, billing_cycle: term.billing_cycle,
      billing_start_date: term.billing_start_date, start_date: term.start_date, end_date: term.end_date,
      renewal_date: term.renewal_date, auto_renewal: term.auto_renewal, renewal_notice_days: term.renewal_notice_days,
      maximum_allowed_users: term.maximum_allowed_users, purchase_order_number: term.purchase_order_number,
      status: SAMPLE, data_class: SAMPLE,
    });
    termIds.set(Number(term.id), id); inserted.terms++;
  }
  const historyIds = new Map();
  for (const row of raw.history) {
    const { id: sourceId, subscription_term_id: termId, change_reason: reason, changed_by: changedBy, data_class: _class, ...values } = row;
    const [id] = await trx('subscription_financial_history').insert({
      ...values, subscription_term_id: termIds.get(Number(termId)), changed_by: changedBy == null ? null : actor(changedBy),
      change_reason: truncate(SAMPLE_REASON + (reason ? ' | ' + reason : ''), 255), data_class: SAMPLE,
    });
    historyIds.set(Number(sourceId), id); inserted.financialHistory++;
  }
  const invoiceIds = new Map();
  for (const row of raw.invoices) {
    const { id: sourceId, subscription_id: _sid, data_class: _class, ...values } = row;
    const [id] = await trx('subscription_invoices').insert({ ...values, subscription_id: subscriptionId, data_class: SAMPLE });
    invoiceIds.set(Number(sourceId), id); inserted.invoices++;
  }
  const documentIds = new Map();
  for (const row of raw.documents) {
    if (row.renewal_id != null) throw new Error(scenario.scenarioRef + ': sample documents cannot link to renewals.');
    const map = (ids, value, what) => {
      if (value == null) return null;
      if (!ids.has(Number(value))) throw new Error(scenario.scenarioRef + ': document ' + row.id + ' links a missing ' + what);
      return ids.get(Number(value));
    };
    const [id] = await trx('subscription_documents').insert({
      subscription_id: subscriptionId, subscription_term_id: map(termIds, row.subscription_term_id, 'term'),
      invoice_id: map(invoiceIds, row.invoice_id, 'invoice'), financial_history_id: map(historyIds, row.financial_history_id, 'period'),
      renewal_id: null, document_type: row.document_type, original_filename: row.original_filename, storage_key: row.storage_key,
      mime_type: row.mime_type, file_size_bytes: row.file_size_bytes, sha256: row.sha256, uploaded_by: actor(row.uploaded_by),
      uploaded_at: row.uploaded_at, data_class: SAMPLE,
    });
    documentIds.set(Number(row.id), id); inserted.documents++;
  }
  // Postings follow the ledger triggers: open month -> lines -> posted -> lines locked -> closed.
  const datasetLines = new Map(scenario.postedMonths.flatMap(month => month.lines).map(line => [line.key, line]));
  for (const month of raw.months) {
    const [postingId] = await trx('subscription_cost_allocation_months').insert({
      subscription_id: subscriptionId, period_month: month.period_month,
      approval_reference: truncate(SAMPLE_POLICY + ' | source ' + month.approval_reference, 255),
      posted_by: actor(month.posted_by), data_class: SAMPLE,
    });
    inserted.months++;
    const lines = raw.lines.filter(line => Number(line.posting_id) === Number(month.id));
    for (const line of lines) {
      const mapped = datasetLines.get('L' + line.id);
      if (!mapped) throw new Error(scenario.scenarioRef + ': line ' + line.id + ' was not validated.');
      const org = names.get(mapped.departmentId);
      if (!org) throw new Error(scenario.scenarioRef + ': department ' + mapped.departmentId + ' has no organization.');
      await trx('subscription_cost_allocations').insert({
        subscription_id: subscriptionId, period_month: line.period_month, posting_id: postingId,
        financial_period_id: line.financial_period_id == null ? null : historyIds.get(Number(line.financial_period_id)),
        department_id: mapped.departmentId, division_id: mapped.divisionId, buh_id: mapped.buhId, cost_center_id: null,
        department_name: org.departmentName, division_name: org.divisionName, buh_name: org.buhName,
        finance_classification: line.finance_classification, allocation_basis: line.allocation_basis, bucket: line.bucket,
        amount: line.amount, currency: line.currency, is_locked: false, calculated_at: line.calculated_at, data_class: SAMPLE,
      });
      inserted.allocationLines++;
    }
    await trx('subscription_cost_allocation_months').where({ id: postingId }).update({ posted_at: month.posted_at });
    if (month.closed_at) {
      await trx('subscription_cost_allocations').where({ posting_id: postingId }).update({ is_locked: true });
      await trx('subscription_cost_allocation_months').where({ id: postingId })
        .update({ closed_at: month.closed_at, closed_by: actor(month.closed_by) });
      inserted.closedMonths++;
    }
  }
  for (const row of raw.adjustments) {
    await trx('subscription_financial_adjustments').insert({
      subscription_id: subscriptionId, original_period_id: historyIds.get(Number(row.original_period_id)),
      document_id: documentIds.get(Number(row.document_id)), effective_date: row.effective_date,
      reason: truncate('SAMPLE DATA | ' + row.reason, 255), original_values: row.original_values, corrected_values: row.corrected_values,
      request_fingerprint: row.request_fingerprint, status: row.status, created_by: actor(row.created_by), created_at: row.created_at,
      data_class: SAMPLE,
    });
    inserted.adjustments++;
  }
}

function verifyFile(directory, row) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(row.storage_key)) throw new Error('Invalid SAMPLE storage key.');
  const filename = path.join(directory, row.storage_key);
  if (!fs.lstatSync(filename).isFile()) throw new Error('Expected a regular private SAMPLE document.');
  const bytes = fs.readFileSync(filename);
  if (sha(bytes) !== hex(row.sha256) || bytes.length !== Number(row.file_size_bytes)) {
    throw new Error('SAMPLE document checksum or byte length differs from the saved metadata.');
  }
  return bytes;
}

async function verify(target, storage) {
  const counts = await sampleCounts(target);
  const documents = await target('subscription_documents').where('data_class', SAMPLE).select('storage_key', 'sha256', 'file_size_bytes');
  let filesOk = 0;
  for (const row of documents) {
    verifyFile(storage, row);
    filesOk++;
  }
  const totals = await target('subscription_cost_allocations').where('data_class', SAMPLE)
    .groupBy('currency').select('currency').sum('amount as amount');
  return { counts, files: filesOk + '/' + documents.length, postedTotals: totals };
}

async function main() {
  const environment = loadEnvironment();
  const targetDb = option('target-db', null);
  const sourceDb = option('source-db', 'it_asset_management_demo_20261205');
  const sourceDocuments = option('source-documents', 'C:\\Users\\ILINT151\\AppData\\LocalITAssetManagementdemo-20261205-documents');
  const storage = readDocumentSettings({ ...environment,
    SUBSCRIPTION_DOCUMENT_STORAGE: option('target-documents', environment.SUBSCRIPTION_DOCUMENT_STORAGE),
  }).storageDirectory;
  if (!targetDb) throw new Error('Name the target with --target-db=<database>.');
  if (targetDb === sourceDb) throw new Error('Source and target must differ.');
  if (targetDb === MAIN_DATABASE && flag('apply') && !flag('production-authorized')) {
    throw new Error('Importing into the main database needs the owner\'s separate authorization (--production-authorized).');
  }
  const remove = flag('cleanup');
  const apply = flag('apply');
  const reason = option('reason', '').trim();
  if (flag('verify') && (remove || apply)) throw new Error('Use --verify on its own.');
  if (remove && apply && (!flag('cleanup-authorized') || !reason || reason.length > 255)) {
    throw new Error('SAMPLE cleanup requires --cleanup-authorized and a recorded --reason of 1 to 255 characters.');
  }
  const source = remove || flag('verify') ? null : connect(environment, sourceDb);
  const target = connect(environment, targetDb);
  try {
    const [[{ name }]] = await target.raw('SELECT DATABASE() AS name');
    if (name !== targetDb) throw new Error('Connected to ' + name + ', expected ' + targetDb);
    await requireMigration(target);
    if (flag('verify')) { console.log(JSON.stringify(await verify(target, storage), null, 1)); return; }

    await withSampleLock(target, targetDb, async () => {
      if (remove) {
        const result = await target.transaction(trx => cleanup(trx, SAMPLE_CLEANUP_ANCHORS, { apply, reason }));
        console.log(JSON.stringify(result));
        return;
      }
      await importSamples({ source, target, targetDb, sourceDb, sourceDocuments, storage, apply });
    });
  } finally {
    await Promise.all([source?.destroy(), target.destroy()]);
  }
}

async function importSamples({ source, target, targetDb, sourceDb, sourceDocuments, storage, apply }) {
  const { scenarios, issues } = await buildDataset(source, target, { sourceDocuments });
  if (issues.length) throw new Error('Mapping issues: ' + issues.join('; '));
  const existing = await sampleCounts(target);
  if (Object.values(existing).some(Boolean)) {
    if (!completeImport(existing)) throw new Error('Target has a partial or different SAMPLE import. Review its counts before retrying.');
    console.log('Already imported. ' + JSON.stringify(await verify(target, storage)));
    return;
  }

  const raws = new Map();
  for (const scenario of scenarios) raws.set(scenario.scenarioRef, await sourceRows(source, scenario.sourceSubscriptionId));
  const departmentIds = [...new Set(scenarios.flatMap(s => s.postedMonths.flatMap(m => m.lines.map(l => l.departmentId))))];
  const names = new Map([...(await readDepartments(target, departmentIds)).values()].map(row => [Number(row.departmentId), row]));
  const documents = [...raws.values()].flatMap(raw => raw.documents);
  const keys = documents.map(row => row.storage_key);
  if (await target('subscription_documents').whereIn('storage_key', keys).first('id')) throw new Error('A storage key is already used.');
  const plan = { target: targetDb, mapping: scenarios.map(s => ({ scenario: s.scenarioRef, subscriptionId: s.subscriptionId,
    organization: s.organizationSource })), documents: documents.length, apply };
  console.log(JSON.stringify(plan, null, 1));
  if (!apply) { console.log('DRY RUN: nothing written.'); return; }
  fs.mkdirSync(storage, { recursive: true });

  // Files first (checksum-verified, never overwriting a different file); rows reference them afterwards.
  for (const row of documents) {
    const bytes = verifyFile(sourceDocuments, row);
    const destination = path.join(storage, row.storage_key);
    if (fs.existsSync(destination)) {
      verifyFile(storage, row);
    } else {
      fs.writeFileSync(destination, bytes, { flag: 'wx' });
    }
  }
  const inserted = { terms: 0, financialHistory: 0, invoices: 0, documents: 0, months: 0, closedMonths: 0, allocationLines: 0, adjustments: 0 };
  await target.transaction(async trx => {
    await createAnchors(trx, SAMPLE_CLEANUP_ANCHORS);
    for (const scenario of scenarios) await importScenario(trx, scenario, raws.get(scenario.scenarioRef), names, inserted);
    if (!completeImport(await sampleCounts(trx))) throw new Error('Imported counts differ from the approved 14 SAMPLE scenarios.');
    await trx('audit_logs').insert({
      actor_user_id: null, module: 'sample_financials', action: 'sample_financials_imported', record_id: null, occurred_at: trx.fn.now(3),
      new_values: JSON.stringify({ dataClass: SAMPLE, source: sourceDb, inserted, mapping: mapping.map(([ref, id]) => ref + '->' + id) }),
      remarks: 'Phase 1 SAMPLE (fictional) financial records imported; excluded from official expenditure and approvals.',
    });
  });
  console.log('IMPORTED ' + JSON.stringify(inserted));
  console.log(JSON.stringify(await verify(target, storage), null, 1));
}

if (require.main === module) {
  main().catch(error => { console.error('FAILED: ' + error.message); process.exitCode = 1; });
}
