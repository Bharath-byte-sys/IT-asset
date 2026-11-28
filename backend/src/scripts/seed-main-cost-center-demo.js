'use strict';

const { closeDatabase, getDatabase, readDatabaseConfig } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { readCostCenter } = require('../modules/organization/organization.validation.js');

const databaseName = 'it_asset_management';
const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);

const demoCostCenters = [
  ['001', 'Engineering Software', 'active', 9, 'PV Design (S)', 2, 'Power Engineering (S)', 3],
  ['002', 'EV Design Tools', 'active', 3, 'EV Design (S)', 2, 'Power Engineering (S)', 3],
  ['003', 'Commercial Engineering Software', 'active', 5, 'C&I Design (L)', 3, 'Power Engineering (L)', 5],
  ['004', 'Development Tools', 'active', 21, 'Automation (S)', 2, 'Power Engineering (S)', 3],
  ['005', 'IT Infrastructure', 'active', 16, 'IT Infrastructure & Security', 7, 'IT Infrastructure & Security', 1],
  ['006', 'Cloud Services', 'inactive', 16, 'IT Infrastructure & Security', 7, 'IT Infrastructure & Security', 1],
  ['007', 'HR Software', 'active', 12, 'Human Capital', 5, 'Geek Resources', 4],
  ['008', 'Website and Domain Services', 'active', 25, 'Marketing & Branding', 8, 'Marketing & Branding', 6],
  ['009', 'Project Collaboration Tools', 'active', 15, 'Project Management', 6, 'Project Management Office', 4],
  ['010', 'Finance Applications', 'inactive', 27, 'Finance', 11, 'Finance', 7],
].map(([suffix, costCenterName, status, departmentId, departmentName, divisionId, divisionName, buhId]) => Object.freeze({
  ...readCostCenter({ costCenterCode: 'DEMO-CC-' + suffix, costCenterName, status, departmentId, divisionId, buhId }),
  departmentName, divisionName,
}));
Object.freeze(demoCostCenters);

async function verifyHierarchy(db, apply) {
  const departments = db('departments as d')
    .join('divisions as v', 'v.id', 'd.division_id')
    .join('buh_master as b', 'b.id', 'v.buh_id')
    .whereIn('d.id', [...new Set(demoCostCenters.map(center => center.departmentId))])
    .select('d.id as departmentId', 'd.department_name as departmentName',
      'v.id as divisionId', 'v.division_name as divisionName', 'b.id as buhId', 'b.status as buhStatus');
  const rows = await (apply ? departments.forShare() : departments);
  const byDepartment = new Map(rows.map(row => [Number(row.departmentId), row]));
  for (const center of demoCostCenters) {
    const row = byDepartment.get(center.departmentId);
    if (row?.departmentName !== center.departmentName || row.divisionName !== center.divisionName
        || Number(row.divisionId) !== center.divisionId || Number(row.buhId) !== center.buhId || row.buhStatus !== 'Active') {
      throw new Error('The active organization hierarchy changed for ' + center.costCenterCode + '. Review the saved IDs and names.');
    }
  }
}

async function readSummary(db) {
  const row = await db('cost_centers').first(
    db.raw('COUNT(*) AS total'),
    db.raw("COALESCE(SUM(status = 'active'), 0) AS active"),
    db.raw("COALESCE(SUM(status = 'inactive'), 0) AS inactive"),
  );
  return { total: Number(row.total), active: Number(row.active), inactive: Number(row.inactive) };
}

async function savedDemo(db) {
  const rows = await db('cost_centers')
    .whereIn(db.raw('TRIM(??)', ['cost_center_code']), demoCostCenters.map(center => center.costCenterCode))
    .select('id', 'cost_center_code', 'cost_center_name', 'department_id', 'status');
  const saved = new Map(rows.map(row => [row.cost_center_code, row]));
  return demoCostCenters.map(center => {
    const row = saved.get(center.costCenterCode);
    if (row?.cost_center_name !== center.costCenterName || Number(row.department_id) !== center.departmentId
        || row.status !== center.status) {
      throw new Error('The table already contains Cost Centers and differs from the complete demo set. No seed changes were made.');
    }
    return { id: row.id, ...center };
  });
}

async function planOrApplyCostCenterDemo(database, { apply = false } = {}) {
  const run = async db => {
    // In repeatable read this locking read reserves the range when the table is empty.
    // A concurrent application insert must finish first or wait for the seed transaction.
    const nonempty = apply && await db('cost_centers').orderBy('id').first('id').forUpdate();
    await verifyHierarchy(db, apply);
    const before = await readSummary(db);
    if (nonempty || before.total > 0) {
      return { outcome: 'already_seeded', before, after: before, rows: await savedDemo(db) };
    }
    if (!apply) return { outcome: 'ready', before, after: before, rows: demoCostCenters };

    await db('cost_centers').insert(demoCostCenters.map(center => ({
      cost_center_code: center.costCenterCode, cost_center_name: center.costCenterName,
      department_id: center.departmentId, status: center.status,
    })));
    const after = await readSummary(db);
    const rows = await savedDemo(db);
    if (after.total !== demoCostCenters.length) throw new Error('Unexpected Cost Center count during seed.');
    return { outcome: 'created', before, after, rows };
  };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const options = apply ? { isolationLevel: 'repeatable read' } : { readOnly: true };
      return await database.transaction(run, options);
    } catch (error) {
      if (!apply || error.code !== 'ER_LOCK_DEADLOCK' || attempt === 2) throw error;
    }
  }
}

async function confirmDemoDatabase(database, environment) {
  const connection = readDatabaseConfig(environment).connection;
  if (environment.NODE_ENV !== 'development' || connection.database !== databaseName || !localHosts.has(connection.host)) {
    throw new Error('This seed requires the main loopback development database it_asset_management.');
  }
  const [[identity]] = await database.raw('SELECT DATABASE() AS name, VERSION() AS version');
  if (identity.name !== databaseName || !/^8\.0\./u.test(identity.version)) {
    throw new Error('The selected MySQL 8.0 development schema is required.');
  }
  return identity;
}

async function main(args) {
  const [mode = '--plan'] = args;
  if (args.length > 1 || !['--plan', '--apply'].includes(mode)) throw new Error('Choose --plan or --apply.');
  const environment = loadEnvironment();
  const database = getDatabase();
  const identity = await confirmDemoDatabase(database, environment);
  const result = await planOrApplyCostCenterDemo(database, { apply: mode === '--apply' });
  console.log(JSON.stringify({ database: identity.name, version: identity.version, ...result }, null, 2));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  }).finally(closeDatabase);
}

module.exports = { confirmDemoDatabase, demoCostCenters, planOrApplyCostCenterDemo };
