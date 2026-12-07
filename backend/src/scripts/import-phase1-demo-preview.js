'use strict';

// Imports the 14 Phase 1 DEMO scenarios as ONE labelled Demo Preview record (app_settings key phase1_demo_preview),
// attached to the EXISTING main subscriptions and the main organization (department -> division -> BUH).
// Nothing is written to the official subscription, approval, invoice, document, term or ledger tables, so official
// expenditure, reports, approval queues and license assignment cannot see these figures.
//
//   node src/scripts/import-phase1-demo-preview.js                 dry run against DB_NAME (default)
//   node src/scripts/import-phase1-demo-preview.js --apply         write (idempotent; identical content is a no-op)
//   node src/scripts/import-phase1-demo-preview.js --verify        compare the stored record with the source
//   node src/scripts/import-phase1-demo-preview.js --remove --apply  delete the record and its copied files
// Options: --target-db=<name> --source-db=<name> --source-documents=<dir> --target-documents=<dir>

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const knex = require('knex');
const { loadEnvironment } = require('../config/env.js');

const settingKey = 'phase1_demo_preview';
const demoActorUserId = 22; // SMP0001, the disabled fictional TEST admin that recorded the scenarios
const documentFolder = 'demo-preview-phase1';
const label = 'DEMO \u2014 Simulated workflow. Not actual company procurement, approval or expenditure.';

// Source scenario -> existing main subscription. Every pair is verified on vendor and product before import;
// Wix has five main candidates and was attached to #36 Evolve by the owner's decision of 2026-12-06.
const mapping = Object.freeze([
  ['DEMO-SUB-001', 45], ['DEMO-SUB-002', 40], ['DEMO-SUB-003', 47], ['DEMO-SUB-004', 39], ['DEMO-SUB-005', 33],
  ['DEMO-SUB-006', 42], ['DEMO-SUB-007', 44], ['DEMO-SUB-008', 46], ['DEMO-SUB-009', 43], ['DEMO-SUB-010', 50],
  ['DEMO-SUB-011', 41], ['DEMO-SUB-012', 49], ['DEMO-SUB-013', 48], ['DEMO-SUB-014', 36],
]);
const ownerSelected = new Set(['DEMO-SUB-014']);

function option(name, fallback) {
  const found = process.argv.find(arg => arg.startsWith('--' + name + '='));
  return found ? found.slice(name.length + 3) : fallback;
}
const flag = name => process.argv.includes('--' + name);

function connect(environment, database) {
  return knex({
    client: 'mysql2',
    connection: { host: environment.DB_HOST, port: Number(environment.DB_PORT || 3306), user: environment.DB_USER,
      password: environment.DB_PASSWORD, database, timezone: 'Z', dateStrings: true, supportBigNumbers: true,
      bigNumberStrings: true, decimalNumbers: false },
    pool: { min: 0, max: 2 },
  });
}

const day = value => value == null ? null : String(value).slice(0, 10);
const stamp = value => value == null ? null : String(value).replace(' ', 'T').replace(/(\.\d+)?$/u, m => m || '') + 'Z';
const json = value => value == null ? null : typeof value === 'string' ? JSON.parse(value) : value;
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const hex = value => value == null ? null : Buffer.isBuffer(value) ? value.toString('hex') : String(value).toLowerCase();

function stableHash(value) {
  const sort = item => Array.isArray(item) ? item.map(sort)
    : item && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sort(item[key])])) : item;
  return sha(Buffer.from(JSON.stringify(sort(value))));
}

async function actorNames(source) {
  const rows = await source('users as u').join('employees as e', 'e.id', 'u.employee_id').join('roles as r', 'r.id', 'u.role_id')
    .select('u.id', 'e.full_name as name', 'e.employee_code as code', 'r.code as role');
  return new Map(rows.map(row => [Number(row.id), row.code.startsWith('SMP')
    ? row.name + ' (TEST ' + (row.role === 'admin' ? 'IT Admin' : row.role === 'it_manager' ? 'IT Manager' : 'user') + ')'
    : row.name]));
}

async function buildDataset(source, target, { sourceDocuments }) {
  const actors = await actorNames(source);
  const actor = id => id == null ? null : actors.get(Number(id)) ?? 'User #' + id;
  const references = mapping.map(([reference]) => reference);
  const sourceSubs = await source('subscriptions').whereIn('subscription_reference_id', references);
  if (sourceSubs.length !== mapping.length) throw new Error('Expected ' + mapping.length + ' source scenarios, found ' + sourceSubs.length);
  const departments = new Map((await target('departments as d').leftJoin('divisions as v', 'v.id', 'd.division_id')
    .select('d.id', 'd.department_name as name', 'v.id as divisionId', 'v.buh_id as buhId')).map(row => [Number(row.id), row]));
  const organization = departmentId => {
    const department = departments.get(Number(departmentId));
    if (!department) throw new Error('Department ' + departmentId + ' does not exist in the target organization.');
    return { departmentId: Number(departmentId), divisionId: department.divisionId == null ? null : Number(department.divisionId),
      buhId: department.buhId == null ? null : Number(department.buhId) };
  };

  const scenarios = [];
  const issues = [];
  for (const [reference, targetId] of mapping) {
    const demo = sourceSubs.find(row => row.subscription_reference_id === reference);
    const main = await target('subscriptions').where('id', targetId).first();
    if (!main) throw new Error(reference + ': main subscription #' + targetId + ' does not exist.');
    if (Number(main.vendor_id) !== Number(demo.vendor_id) || Number(main.product_id) !== Number(demo.product_id)) {
      throw new Error(reference + ': vendor/product differ from main #' + targetId);
    }
    if (main.status === 'archived') throw new Error(reference + ': main #' + targetId + ' is archived.');
    const candidates = await target('subscriptions').where({ vendor_id: demo.vendor_id, product_id: demo.product_id })
      .whereNot('status', 'archived').pluck('id');
    if (candidates.length !== 1 && !ownerSelected.has(reference)) {
      throw new Error(reference + ': ' + candidates.length + ' main candidates; an explicit owner decision is required.');
    }

    const sid = demo.id;
    const terms = await source('subscription_terms').where('subscription_id', sid).orderBy('id');
    const termIds = terms.map(term => term.id);
    const history = termIds.length ? await source('subscription_financial_history').whereIn('subscription_term_id', termIds).orderBy('id') : [];
    const invoices = await source('subscription_invoices').where('subscription_id', sid).orderBy('id');
    const documents = await source('subscription_documents').where('subscription_id', sid).orderBy('id');
    const requests = await source('approval_requests').where('subscription_id', sid).orderBy('id');
    const approvalHistory = requests.length
      ? await source('approval_history').whereIn('approval_request_id', requests.map(row => row.id)).orderBy('id') : [];
    const rules = await source('subscription_cost_allocation_rules').where('subscription_id', sid).orderBy('id');
    const months = await source('subscription_cost_allocation_months').where('subscription_id', sid).orderBy('period_month');
    const lines = await source('subscription_cost_allocations').where('subscription_id', sid).orderBy('id');
    const adjustments = await source('subscription_financial_adjustments').where('subscription_id', sid).orderBy('id');
    const pools = await source('subscription_license_pools as p').join('license_types as lt', 'lt.id', 'p.license_type_id')
      .where('p.subscription_id', sid).select('p.purchased_quantity as quantity', 'lt.code', 'lt.name');

    // Organization: main's existing ownership wins; a scenario department is used only where main has none.
    const mainDepartment = main.department_id == null ? null : Number(main.department_id);
    const dedicatedDepartment = mainDepartment ?? (demo.department_id == null ? null : Number(demo.department_id));
    const historyKey = id => 'F' + id;
    const documentKey = id => 'D' + id;

    const files = [];
    for (const document of documents) {
      const file = path.join(sourceDocuments, document.storage_key);
      const bytes = fs.readFileSync(file);
      if (sha(bytes) !== hex(document.sha256) || bytes.length !== Number(document.file_size_bytes)) {
        throw new Error(reference + ': document ' + document.id + ' failed its checksum.');
      }
      files.push({ storageKey: document.storage_key, sha256: hex(document.sha256) });
    }

    const mappedRules = rules.reduce((sets, rule) => {
      const set = sets.find(item => item.ruleSetId === rule.rule_set_id) ?? (sets.push({ ruleSetId: rule.rule_set_id,
        method: rule.allocation_method, effectiveFrom: day(rule.effective_from), effectiveTo: day(rule.effective_to), targets: [] }), sets.at(-1));
      if (rule.allocation_method === 'dedicated') {
        if (dedicatedDepartment == null) issues.push(reference + ': dedicated rule has no department in main or the scenario.');
        else set.targets = [{ ...organization(dedicatedDepartment), percentage: '100.0000',
          source: mainDepartment == null ? 'scenario_department' : 'main_subscription' }];
      } else if (rule.department_id != null) {
        set.targets.push({ ...organization(rule.department_id), percentage: rule.allocation_percentage, source: 'scenario_rule' });
      }
      return sets;
    }, []);

    const mappedMonths = months.map(month => ({
      key: 'M' + month.id, periodMonth: day(month.period_month).slice(0, 7), status: month.closed_at ? 'closed' : 'posted',
      approvalReference: month.approval_reference, postedAt: stamp(month.posted_at), postedBy: actor(month.posted_by),
      closedAt: stamp(month.closed_at), closedBy: actor(month.closed_by),
      lines: lines.filter(line => Number(line.posting_id) === Number(month.id)).map(line => {
        const departmentId = line.allocation_basis === 'dedicated' ? dedicatedDepartment : Number(line.department_id);
        return { key: 'L' + line.id, ...organization(departmentId), basis: line.allocation_basis, bucket: line.bucket,
          amount: line.amount, currency: line.currency, isLocked: Boolean(Number(line.is_locked)),
          financialHistoryKey: line.financial_period_id == null ? null : historyKey(line.financial_period_id),
          sourceDepartmentId: line.department_id == null ? null : Number(line.department_id),
          remapped: departmentId !== (line.department_id == null ? null : Number(line.department_id)) };
      }),
    }));
    if (mappedMonths.reduce((sum, month) => sum + month.lines.length, 0) !== lines.length) {
      issues.push(reference + ': some allocation lines are not linked to a posted month.');
    }

    scenarios.push({
      scenarioRef: reference, scenarioName: demo.subscription_name, sourceSubscriptionId: Number(sid),
      subscriptionId: targetId, scenarioStatus: demo.status, ownerSelectedMatch: ownerSelected.has(reference),
      organizationSource: mainDepartment != null ? 'main_subscription' : dedicatedDepartment != null ? 'scenario_department'
        : 'organization_wide',
      allocationDepartmentId: dedicatedDepartment,
      terms: terms.map(term => ({ planName: term.plan_name, billingCycle: term.billing_cycle, startDate: day(term.start_date),
        endDate: day(term.end_date), renewalDate: day(term.renewal_date), billingStartDate: day(term.billing_start_date),
        autoRenewal: term.auto_renewal == null ? null : Boolean(Number(term.auto_renewal)), purchaseOrderNumber: term.purchase_order_number,
        status: String(term.status).trim() })),
      licensePools: pools.map(pool => ({ licenseType: pool.code, licenseTypeName: pool.name, purchasedQuantity: Number(pool.quantity),
        assignable: false })),
      financialHistory: history.map(row => ({ key: historyKey(row.id), currency: row.currency, pricingModel: row.pricing_model,
        unitPrice: row.unit_price, quantity: row.quantity == null ? null : Number(row.quantity), discountAmount: row.discount_amount,
        taxPercentage: row.tax_percentage, taxAmount: row.tax_amount, totalAmount: row.total_amount,
        monthlyEquivalent: row.monthly_equivalent, billingMonths: row.billing_months, effectiveFrom: day(row.effective_from),
        effectiveTo: day(row.effective_to), changeReason: row.change_reason, recordedBy: actor(row.changed_by),
        recordedAt: stamp(row.created_at) })),
      invoices: invoices.map(row => ({ key: 'I' + row.id, invoiceNumber: row.invoice_number, invoiceDate: day(row.invoice_date),
        currency: row.currency, amount: row.invoice_amount, paymentStatus: row.payment_status, paymentDueDate: day(row.payment_due_date),
        paidAt: stamp(row.paid_at) })),
      approvals: requests.map(row => ({ key: 'A' + row.id, requestType: row.request_type, status: row.status,
        requestedAmount: row.requested_amount, currency: row.currency, submittedAt: stamp(row.submitted_at),
        requestedBy: actor(row.requester_user_id), decidedBy: actor(row.decision_actor_user_id), decidedAt: stamp(row.decision_at),
        remarks: row.remarks, purchase: json(row.snapshot)?.purchase ?? null, readOnly: true,
        history: approvalHistory.filter(item => Number(item.approval_request_id) === Number(row.id)).map(item => ({
          action: item.action, actor: actor(item.actor_user_id), at: stamp(item.occurred_at), remarks: item.remarks,
          previousStatus: item.previous_status, newStatus: item.new_status })) })),
      documents: documents.map(row => ({ key: documentKey(row.id), documentType: row.document_type,
        originalFilename: row.original_filename, mimeType: row.mime_type, fileSizeBytes: Number(row.file_size_bytes),
        sha256: hex(row.sha256), storageKey: row.storage_key, uploadedBy: actor(row.uploaded_by), uploadedAt: stamp(row.uploaded_at),
        invoiceKey: row.invoice_id == null ? null : 'I' + row.invoice_id,
        financialHistoryKey: row.financial_history_id == null ? null : historyKey(row.financial_history_id) })),
      allocationRules: mappedRules,
      postedMonths: mappedMonths,
      adjustments: adjustments.map(row => ({ key: 'J' + row.id, status: row.status, effectiveDate: day(row.effective_date),
        reason: row.reason, originalValues: json(row.original_values), correctedValues: json(row.corrected_values),
        financialHistoryKey: row.original_period_id == null ? null : historyKey(row.original_period_id),
        documentKey: row.document_id == null ? null : documentKey(row.document_id), createdBy: actor(row.created_by),
        createdAt: stamp(row.created_at) })),
      files,
    });
  }

  // Every in-record link must resolve inside its own scenario.
  for (const scenario of scenarios) {
    const historyKeys = new Set(scenario.financialHistory.map(row => row.key));
    const documentKeys = new Set(scenario.documents.map(row => row.key));
    const invoiceKeys = new Set(scenario.invoices.map(row => row.key));
    for (const line of scenario.postedMonths.flatMap(month => month.lines)) {
      if (line.financialHistoryKey && !historyKeys.has(line.financialHistoryKey)) issues.push(scenario.scenarioRef + ': line ' + line.key + ' period missing');
    }
    for (const document of scenario.documents) {
      if (document.invoiceKey && !invoiceKeys.has(document.invoiceKey)) issues.push(scenario.scenarioRef + ': document invoice missing');
      if (document.financialHistoryKey && !historyKeys.has(document.financialHistoryKey)) issues.push(scenario.scenarioRef + ': document period missing');
    }
    for (const adjustment of scenario.adjustments) {
      if (adjustment.financialHistoryKey && !historyKeys.has(adjustment.financialHistoryKey)) issues.push(scenario.scenarioRef + ': adjustment period missing');
      if (adjustment.documentKey && !documentKeys.has(adjustment.documentKey)) issues.push(scenario.scenarioRef + ': adjustment document missing');
    }
  }
  return { scenarios, issues };
}

function counts(scenarios) {
  const sum = pick => scenarios.reduce((total, scenario) => total + pick(scenario), 0);
  return {
    scenarios: scenarios.length, terms: sum(s => s.terms.length), financialHistory: sum(s => s.financialHistory.length),
    invoices: sum(s => s.invoices.length), approvalRequests: sum(s => s.approvals.length),
    approvalHistory: sum(s => s.approvals.reduce((n, a) => n + a.history.length, 0)), documents: sum(s => s.documents.length),
    allocationRuleSets: sum(s => s.allocationRules.length),
    allocationRuleTargets: sum(s => s.allocationRules.reduce((n, r) => n + r.targets.length, 0)),
    postedMonths: sum(s => s.postedMonths.length), closedMonths: sum(s => s.postedMonths.filter(m => m.status === 'closed').length),
    allocationLines: sum(s => s.postedMonths.reduce((n, m) => n + m.lines.length, 0)),
    adjustments: sum(s => s.adjustments.length), licensePools: sum(s => s.licensePools.length),
  };
}

function totals(scenarios) {
  const add = (bucket, currency, amount) => {
    const [whole, fraction = ''] = String(amount).split('.');
    bucket[currency] = (bucket[currency] ?? 0n) + BigInt(whole + fraction.padEnd(2, '0').slice(0, 2));
  };
  const posted = {}, invoiced = {};
  for (const scenario of scenarios) {
    for (const line of scenario.postedMonths.flatMap(month => month.lines)) add(posted, line.currency, line.amount);
    for (const invoice of scenario.invoices) add(invoiced, invoice.currency, invoice.amount);
  }
  const text = bucket => Object.fromEntries(Object.entries(bucket).sort().map(([currency, cents]) =>
    [currency, (cents / 100n) + '.' + String(cents % 100n).padStart(2, '0')]));
  return { posted: text(posted), invoiced: text(invoiced) };
}

async function main() {
  const environment = loadEnvironment();
  const targetDb = option('target-db', environment.DB_NAME);
  const sourceDb = option('source-db', 'it_asset_management_demo_20261205');
  const sourceDocuments = option('source-documents', 'C:\\Users\\ILINT151\\AppData\\LocalITAssetManagementdemo-20261205-documents');
  const targetDocuments = path.join(option('target-documents', environment.SUBSCRIPTION_DOCUMENT_STORAGE), documentFolder);
  if (targetDb === sourceDb) throw new Error('Source and target must differ.');
  const source = connect(environment, sourceDb);
  const target = connect(environment, targetDb);
  try {
    const [[{ name }]] = await target.raw('SELECT DATABASE() AS name');
    if (name !== targetDb) throw new Error('Connected to ' + name + ', expected ' + targetDb);
    const existing = await target('app_settings').where('setting_key', settingKey).first();

    if (flag('remove')) {
      const stored = existing ? json(existing.setting_value) : null;
      console.log(JSON.stringify({ target: targetDb, remove: Boolean(existing), apply: flag('apply') }));
      if (flag('apply') && existing) {
        await target.transaction(async trx => {
          await trx('app_settings').where('setting_key', settingKey).delete();
          await trx('audit_logs').insert({ actor_user_id: null, module: 'demo_preview', action: 'removed', record_id: null,
            previous_values: JSON.stringify({ contentHash: stored?.source?.contentHash ?? null }), new_values: null,
            occurred_at: trx.raw('UTC_TIMESTAMP(3)'), remarks: 'Phase 1 Demo Preview record removed.' });
        });
        for (const file of stored?.scenarios?.flatMap(s => s.files) ?? []) fs.rmSync(path.join(targetDocuments, file.storageKey), { force: true });
      }
      return;
    }

    const { scenarios, issues } = await buildDataset(source, target, { sourceDocuments });
    const content = { scenarios: scenarios.map(({ files, ...scenario }) => scenario) };
    const contentHash = stableHash(content);
    const record = {
      dataClass: 'DEMO', version: 1, label, officialReporting: 'excluded',
      source: { database: sourceDb, contentHash, mappingRule: 'main subscription organization wins; scenario department only where main has none' },
      counts: counts(scenarios), totals: totals(scenarios), ...content,
    };
    const unchanged = existing && json(existing.setting_value)?.source?.contentHash === contentHash;
    console.log(JSON.stringify({ target: targetDb, apply: flag('apply'), unchanged: Boolean(unchanged), issues,
      counts: record.counts, totals: record.totals,
      mapping: scenarios.map(s => ({ scenario: s.scenarioRef, from: s.sourceSubscriptionId, to: s.subscriptionId, org: s.organizationSource })) }, null, 1));
    if (issues.length) throw new Error('Import refused: ' + issues.length + ' relationship issue(s).');

    if (flag('verify')) {
      if (!unchanged) throw new Error('Stored Demo Preview differs from the source (or is missing).');
      for (const file of scenarios.flatMap(s => s.files)) {
        if (sha(fs.readFileSync(path.join(targetDocuments, file.storageKey))) !== file.sha256) throw new Error('Copied file mismatch ' + file.storageKey);
      }
      console.log('VERIFIED: record and ' + scenarios.flatMap(s => s.files).length + ' files match the source.');
      return;
    }
    if (!flag('apply') || unchanged) return;

    // Copy files first (verified), then write the record and its audit entry in one transaction.
    fs.mkdirSync(targetDocuments, { recursive: true });
    for (const file of scenarios.flatMap(s => s.files)) {
      const destination = path.join(targetDocuments, file.storageKey);
      fs.copyFileSync(path.join(sourceDocuments, file.storageKey), destination);
      if (sha(fs.readFileSync(destination)) !== file.sha256) throw new Error('Copy verification failed for ' + file.storageKey);
    }
    await target.transaction(async trx => {
      const locked = await trx('app_settings').where('setting_key', settingKey).forUpdate().first();
      const value = JSON.stringify({ ...record, importedAt: new Date().toISOString() });
      if (locked) {
        await trx('app_settings').where('setting_key', settingKey).update({ setting_value: value, revision: Number(locked.revision) + 1,
          updated_by: demoActorUserId, updated_at: trx.raw('UTC_TIMESTAMP(3)') });
      } else {
        await trx('app_settings').insert({ setting_key: settingKey, setting_value: value, revision: 1, updated_by: demoActorUserId,
          updated_at: trx.raw('UTC_TIMESTAMP(3)') });
      }
      await trx('audit_logs').insert({ actor_user_id: null, module: 'demo_preview', action: locked ? 'reimported' : 'imported',
        record_id: null, previous_values: locked ? JSON.stringify({ contentHash: json(locked.setting_value)?.source?.contentHash }) : null,
        new_values: JSON.stringify({ contentHash, counts: record.counts, totals: record.totals }),
        occurred_at: trx.raw('UTC_TIMESTAMP(3)'), remarks: 'Phase 1 Demo Preview imported (DEMO, excluded from official reporting).' });
    });
    console.log('IMPORTED into ' + targetDb + ' (' + settingKey + ').');
  } finally {
    await source.destroy();
    await target.destroy();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('FAILED:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { mapping, settingKey, documentFolder, buildDataset, connect };
