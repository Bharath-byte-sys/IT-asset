'use strict';

// AssetCentral business-data import (vendors -> categories -> license types -> products ->
// cost centers -> subscriptions -> purchases -> invoices -> allocations -> cost rules).
//
//   npm.cmd run import:business-data -- --template [--out <file.xlsx>]
//   npm.cmd run import:business-data -- --dry-run --source <file.xlsx> [--report <file.json>]
//   npm.cmd run import:business-data -- --apply --source <file.xlsx> --email <IT Admin email>
//
// --template and --dry-run only read the database. --apply writes exclusively through the
// running API (http://127.0.0.1:5000) as the signed-in user; the password is typed at a hidden
// prompt and never printed or stored.

const path = require('node:path');
const { mkdirSync, writeFileSync } = require('node:fs');
const { Writable } = require('node:stream');
const readline = require('node:readline/promises');
const { parseArgs } = require('node:util');
const { closeDatabase, getDatabase } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { buildWorkbook, readWorkbook } = require('./business-import/workbook.js');
const { buildPlan, readSnapshot } = require('./business-import/plan.js');
const { applyPlan, createApiClient } = require('./business-import/apply.js');

const privateDir = path.resolve(__dirname, '../../private-imports');
const stamp = () => new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19);

async function readReference(db) {
  const organization = await db('departments as d').join('divisions as v', 'v.id', 'd.division_id')
    .join('buh_master as b', 'b.id', 'v.buh_id')
    .leftJoin('cost_centers as c', function () {
      this.on('c.department_id', 'd.id').andOnVal('c.status', 'active').andOnNull('c.archived_at');
    })
    .where({ 'd.status': 'active', 'v.status': 'active', 'b.status': 'Active' })
    .whereNull('d.archived_at').whereNull('v.archived_at').whereNull('b.archived_at')
    .orderBy(['b.buh_code', 'v.division_name', 'd.department_name', 'c.cost_center_code'])
    .select('b.buh_code as buhCode', 'v.division_name as divisionName', 'd.department_name as departmentName', 'c.cost_center_code as costCenterCode');
  const itManagers = (await db('users as u').join('roles as r', 'r.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
    .where({ 'r.code': 'it_manager', 'u.status': 'active', 'e.is_active': true }).orderBy('e.work_email').select('e.work_email')).map(row => row.work_email);
  return { organization, itManagers };
}

async function askHidden(prompt) {
  const output = new Writable({ write(chunk, encoding, done) { if (!this.muted) process.stdout.write(chunk, encoding); done(); } });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
  process.stdout.write(prompt);
  output.muted = true;
  const value = await rl.question('');
  rl.close();
  process.stdout.write('\n');
  return value;
}

function printPlan(result) {
  console.log('Validation date (UTC): ' + result.today);
  console.table(result.summary);
  for (const issue of result.issues.slice(0, 200)) {
    console.log((issue.level === 'error' ? 'ERROR   ' : 'WARNING ') + issue.sheet + ' row ' + issue.row + ' [' + issue.field + ']: ' + issue.message);
  }
  if (result.issues.length > 200) console.log('... ' + (result.issues.length - 200) + ' more in the report file.');
  console.log(result.ready ? 'READY: no blocking errors (' + result.warnings + ' warnings).' : 'NOT READY: ' + result.errors + ' errors must be fixed in the workbook.');
}

async function main() {
  const { values } = parseArgs({ options: {
    template: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' },
    source: { type: 'string' }, out: { type: 'string' }, report: { type: 'string' }, email: { type: 'string' },
    api: { type: 'string', default: 'http://127.0.0.1:5000/api/v1' }, origin: { type: 'string', default: 'http://localhost:5173' },
  } });
  const modes = ['template', 'dry-run', 'apply'].filter(mode => values[mode]);
  if (modes.length !== 1) throw new Error('Choose one of --template, --dry-run or --apply.');
  const environment = loadEnvironment();
  if (!['127.0.0.1', 'localhost', '::1'].includes(environment.DB_HOST)) throw new Error('Use the local MySQL server.');
  const db = getDatabase();
  mkdirSync(privateDir, { recursive: true });

  if (values.template) {
    const out = values.out ?? path.join(privateDir, 'AssetCentral-Business-Data-Import-Template.xlsx');
    const reference = await db.transaction(readReference, { readOnly: true });
    await buildWorkbook(out, { reference });
    console.log('Template written: ' + out);
    return;
  }

  if (!values.source) throw new Error('Give the filled workbook with --source <file.xlsx>.');
  const source = await readWorkbook(values.source);
  const result = await db.transaction(async trx => buildPlan(source, await readSnapshot(trx)), { readOnly: true });
  const report = values.report ?? path.join(privateDir, 'business-import-' + (values.apply ? 'apply' : 'dry-run') + '-' + stamp() + '.json');
  const save = extra => writeFileSync(report, JSON.stringify({ source: { file: path.basename(values.source), sha256: source.sha256 },
    database: environment.DB_NAME, ...result, ...extra }, null, 2) + '\n', { mode: 0o600 });
  printPlan(result);

  if (values['dry-run']) {
    save({ mode: 'dry-run' });
    console.log('Report: ' + report + '\nNothing was changed.');
    return;
  }

  if (!result.ready) {
    save({ mode: 'apply-refused' });
    throw new Error('Import refused: fix the errors above, then run --dry-run again. Nothing was changed.');
  }
  if (!values.email) throw new Error('Give the IT Admin sign-in email with --email.');
  const api = new URL(values.api);
  if (!['127.0.0.1', 'localhost'].includes(api.hostname)) throw new Error('The import only talks to a local AssetCentral API.');
  const health = await fetch(values.api + '/health', { headers: { Origin: values.origin } }).catch(() => null);
  if (!health?.ok) throw new Error('The AssetCentral API is not running at ' + values.api + '. Start the backend first.');
  const client = createApiClient({ api: values.api, origin: values.origin });
  const password = await askHidden('Password for ' + values.email + ' (hidden): ');
  const user = await client.login(values.email, password);
  if (user.role && user.role !== 'admin') console.log('Note: signed in as ' + user.role + '; steps that need IT Admin rights will report failures.');
  try {
    const outcome = await applyPlan({ plan: result.plan, client, db, log: line => console.log(line) });
    save({ mode: 'apply', outcome });
    console.table(outcome.tally);
    console.log('Report: ' + report);
  } finally {
    await client.logout();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  }).finally(() => closeDatabase());
}

module.exports = { readReference };
