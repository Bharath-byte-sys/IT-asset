'use strict';

const { createHash } = require('node:crypto');
const { readFile, realpath, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { closeDatabase, getDatabase, readDatabaseConfig } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { permissions } = require('../modules/organization-access/organization-access.policy.js');

const databaseName = 'it_asset_management';
const projectRoot = path.resolve(__dirname, '../../..');
const privateImports = path.resolve(__dirname, '../../private-imports');
const hashPattern = /^[a-f0-9]{64}$/iu;
const approvedTables = ['buh_master', 'divisions', 'departments', 'employees', 'users', 'roles', 'permissions',
  'role_permissions', 'sessions', 'knex_migrations', 'knex_migrations_lock', 'user_organization_scopes'];

class BuhConfigurationError extends Error {}

function requireRule(condition, message) {
  if (!condition) throw new BuhConfigurationError(message);
}

function requireKeys(value, required, optional = []) {
  requireRule(value && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key)),
  'A configuration object has missing or unsupported fields.');
}

function readId(value, label) {
  requireRule(Number.isInteger(value) && value > 0 && value <= 4294967295, label + ' must be a numeric database ID.');
  return value;
}

function readText(value, label, maxLength) {
  requireRule(typeof value === 'string' && value && value === value.trim() && Array.from(value).length <= maxLength &&
    !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value), label + ' must be valid text with no outer whitespace.');
  return value;
}

function validateManifest(document) {
  requireKeys(document, ['buhs']);
  requireRule(Array.isArray(document.buhs), 'buhs must be an array of confirmed units.');
  const divisionIds = new Set();
  const units = document.buhs.map(unit => {
    requireKeys(unit, ['buhCode', 'status', 'head', 'divisions'], ['grantUserId']);
    const buhCode = readText(unit.buhCode, 'Official BUH code', 50);
    requireRule(unit.status === 'Active' || unit.status === 'Inactive', 'Status must be Active or Inactive.');
    let head = null;
    if (unit.head !== null) {
      requireKeys(unit.head, ['employeeId', 'employeeCode']);
      head = {
        employeeId: readId(unit.head.employeeId, 'Head employee'),
        employeeCode: readText(unit.head.employeeCode, 'Head employee code', 40),
      };
    }
    requireRule(Array.isArray(unit.divisions), 'Every unit needs an explicit divisions array.');
    const divisions = unit.divisions.map(division => {
      requireKeys(division, ['id', 'name']);
      const id = readId(division.id, 'Division');
      requireRule(!divisionIds.has(id), 'A division appears more than once in the configuration.');
      divisionIds.add(id);
      return { id, name: readText(division.name, 'Division name', 150) };
    }).sort((first, second) => first.id - second.id);
    const grantUserId = Object.hasOwn(unit, 'grantUserId') ? readId(unit.grantUserId, 'Grant user') : null;
    requireRule(grantUserId === null || head !== null, 'A scope requires a confirmed head employee.');
    requireRule(grantUserId === null || unit.status === 'Active', 'A scope cannot be granted for an inactive BUH.');
    return { buhCode, status: unit.status, head, divisions, grantUserId };
  });
  return units.sort((first, second) => first.buhCode < second.buhCode ? -1 : first.buhCode > second.buhCode ? 1 : 0);
}

async function buildPlan(document, repository) {
  const units = validateManifest(document);
  const selected = [];
  await repository.verifyDatabase();
  for (const unit of units) {
    for (const earlier of selected) {
      requireRule(!await repository.equivalentCodes(earlier.buhCode, unit.buhCode), 'The configuration repeats a BUH code.');
    }
    const { head, buhCode, status, grantUserId } = unit;
    if (head) {
      const employee = await repository.findHead(head.employeeId);
      requireRule(employee?.employeeCode === head.employeeCode && Boolean(employee?.active),
        'A confirmed head employee ID and code must match an active employee.');
    }
    const headEmployeeId = head?.employeeId ?? null;
    const current = await repository.findBuh(buhCode);
    requireRule(!current || (current.buhCode === buhCode && current.status === status &&
      (current.headEmployeeId === null || current.headEmployeeId === headEmployeeId)),
    'An existing BUH differs from the confirmed record. Review the change separately.');
    const appointHead = Boolean(current && current.headEmployeeId === null && headEmployeeId !== null);
    const divisions = [];
    for (const division of unit.divisions) {
      const actual = await repository.findDivision(division.id);
      requireRule(actual && actual.name === division.name, 'A confirmed division ID and name do not match.');
      requireRule(actual.buhId === null || actual.buhId === current?.id, 'A division already has a different owner. Review the transfer separately.');
      requireRule(actual.buhId !== null || status === 'Active', 'A division can only receive an active BUH as its first owner.');
      divisions.push({ ...division, beforeBuhId: actual.buhId, afterBuhCode: buhCode, action: actual.buhId === null ? 'assign' : 'unchanged' });
    }
    let scope = null;
    if (grantUserId !== null) {
      const account = await repository.findEligibleAccount(grantUserId, permissions.decideRequest);
      requireRule(account?.employeeId === head.employeeId,
        'A scope requires the confirmed head’s active Business User account, a permanent password and the existing decision permission.');
      const existing = current && await repository.hasBuhScope(grantUserId, current.id);
      scope = { userId: grantUserId, employeeId: head.employeeId, buhCode,
        decisionPermission: permissions.decideRequest, action: existing ? 'unchanged' : 'grant' };
    }
    selected.push({
      buhCode,
      before: current ?? null,
      after: { buhCode, headEmployeeId, status },
      headEmployeeCode: head?.employeeCode ?? null,
      action: !current ? 'create' : appointHead ? 'appoint_head' : 'unchanged',
      divisions,
      scope,
    });
  }
  const plan = {
    database: databaseName,
    ready: selected.length > 0,
    blockers: selected.length ? [] : ['Official BUH codes and any requested head or division assignments need confirmation.'],
    counts: {
      buhsToCreate: selected.filter(unit => unit.action === 'create').length,
      vacantHeadsToAppoint: selected.filter(unit => unit.action === 'appoint_head').length,
      divisionsToAssign: selected.flatMap(unit => unit.divisions).filter(division => division.action === 'assign').length,
      scopesToGrant: selected.filter(unit => unit.scope?.action === 'grant').length,
    },
    units: selected,
  };
  return { planSha256: sha256(JSON.stringify(plan)), ...plan };
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hasChanges(plan) {
  return Object.values(plan.counts).some(Boolean);
}

// The caller supplies a locked transaction repository for every read and write.
async function applyReviewedPlan(document, approvedSha256, repository) {
  const reviewed = await buildPlan(document, repository);
  requireRule(reviewed.ready, 'No confirmed BUH records were supplied. Nothing can be applied.');
  if (!hasChanges(reviewed)) return { changed: false, reviewed };
  requireRule(reviewed.planSha256 === approvedSha256, 'The reviewed plan no longer matches. Run a new dry run and request approval.');
  for (const unit of reviewed.units) {
    const id = unit.before?.id ?? await repository.createBuh(unit.after);
    readId(id, 'BUH');
    if (unit.action === 'appoint_head') {
      requireRule(await repository.appointNullHead(id, unit.after.headEmployeeId) === 1,
        'The BUH head assignment changed after it was verified.');
    }
    for (const division of unit.divisions) {
      if (division.action === 'assign') {
        requireRule(await repository.assignNullDivision(division.id, id) === 1, 'A division changed after it was verified.');
      }
    }
    if (unit.scope?.action === 'grant') await repository.createScope(unit.scope.userId, id);
  }
  const verified = await buildPlan(document, repository);
  requireRule(verified.ready && !hasChanges(verified), 'The exact readback failed. This transaction must roll back.');
  return { changed: true, reviewed, verified };
}

function createRepository(db, lock) {
  const current = query => lock ? query.forUpdate() : query;
  const share = query => lock ? query.forShare() : query;
  return {
    async verifyDatabase() {
      const [[row]] = await db.raw('SELECT DATABASE() AS selectedDatabase');
      requireRule(row.selectedDatabase === databaseName, 'The selected database does not match it_asset_management.');
      const tables = await db.withSchema('information_schema').from('TABLES')
        .where('TABLE_SCHEMA', databaseName).whereIn('TABLE_NAME', approvedTables).pluck('ENGINE');
      requireRule(tables.length === approvedTables.length && tables.every(engine => engine === 'InnoDB'),
        'The expected organization and authentication tables must all exist and use InnoDB.');
      const collation = await db.withSchema('information_schema').from('COLUMNS')
        .where({ TABLE_SCHEMA: databaseName, TABLE_NAME: 'buh_master', COLUMN_NAME: 'buh_code' })
        .first('COLLATION_NAME AS name');
      requireRule(collation?.name === 'utf8mb4_0900_as_ci', 'The BUH code collation changed and must be reviewed.');
      const trigger = await db.withSchema('information_schema').from('TRIGGERS')
        .where('TRIGGER_SCHEMA', databaseName)
        .whereIn('EVENT_OBJECT_TABLE', ['buh_master', 'divisions', 'user_organization_scopes']).first('TRIGGER_NAME');
      requireRule(!trigger, 'An organization write trigger needs separate review.');
    },
    async equivalentCodes(first, second) {
      const [[row]] = await db.raw('SELECT CONVERT(? USING utf8mb4) COLLATE utf8mb4_0900_as_ci = CONVERT(? USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS equalCodes', [first, second]);
      requireRule([0, 1, '0', '1'].includes(row.equalCodes), 'The BUH comparison returned an unexpected result.');
      return Number(row.equalCodes) === 1;
    },
    findHead(id) {
      return share(db('employees').where('id', id)).first('employee_code AS employeeCode', 'is_active AS active');
    },
    findBuh(code) {
      return current(db('buh_master').where('buh_code', code)).first('id', 'buh_code AS buhCode', 'status', 'head_employee_id AS headEmployeeId');
    },
    findDivision(id) {
      return current(db('divisions').where('id', id)).first('division_name AS name', 'buh_id AS buhId');
    },
    findEligibleAccount(userId, permission) {
      return share(db('users AS u').join('employees AS e', 'e.id', 'u.employee_id')
        .join('roles AS r', 'r.id', 'u.role_id')
        .join('role_permissions AS rp', 'rp.role_id', 'r.id')
        .join('permissions AS p', 'p.id', 'rp.permission_id')
        .where({
          'u.id': userId, 'u.status': 'active', 'u.password_change_required': false,
          'e.is_active': true, 'r.code': 'business_user', 'p.code': permission,
        }).whereNull('u.temporary_password_expires_at')).first('u.employee_id AS employeeId');
    },
    async hasBuhScope(userId, buhId) {
      return Boolean(await current(db('user_organization_scopes').where({ user_id: userId, buh_id: buhId })).first('id'));
    },
    async createBuh(unit) {
      const [id] = await db('buh_master').insert({ buh_code: unit.buhCode, head_employee_id: unit.headEmployeeId, status: unit.status });
      return id;
    },
    appointNullHead(id, employeeId) {
      return db('buh_master').where({ id }).whereNull('head_employee_id').update({ head_employee_id: employeeId });
    },
    assignNullDivision(id, buhId) {
      return db('divisions').where({ id }).whereNull('buh_id').update({ buh_id: buhId });
    },
    createScope(userId, buhId) {
      return db('user_organization_scopes').insert({ user_id: userId, buh_id: buhId, division_id: null, department_id: null });
    },
  };
}

function inDirectory(directory, file) {
  const relative = path.relative(directory, file);
  return Boolean(relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

async function readPrivateManifest(filename) {
  const folder = await realpath(privateImports);
  const file = await realpath(path.resolve(folder, filename));
  requireRule(inDirectory(folder, file) && /\.json$/iu.test(file), 'Use a JSON manifest under backend/private-imports.');
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new BuhConfigurationError('The private manifest could not be read as JSON.');
  }
}

async function verifyBackup(filename, expectedSha256) {
  const file = await realpath(filename);
  const root = await realpath(projectRoot);
  requireRule(!inDirectory(root, file) && /\.sql$/iu.test(file), 'Use the reviewed private SQL backup stored outside the project.');
  const bytes = await readFile(file);
  requireRule(sha256(bytes) === expectedSha256, 'The private backup checksum differs from the reviewed backup.');
  const sql = bytes.toString('utf8').replace(/\r\n/g, '\n');
  const quote = String.fromCharCode(96);
  requireRule(sql.includes('USE ' + quote + databaseName + quote + ';') &&
    /(?:^|\n)-- Dump completed on [^\n]+\s*$/u.test(sql) &&
    approvedTables.every(table => sql.includes('\nCREATE TABLE ' + quote + table + quote + ' (\n')) &&
    sql.includes('20261119000003_create_user_organization_scopes.cjs'),
  'The private backup is incomplete or predates the organization scopes migration.');
}

function parseArguments(args) {
  const positional = [...args];
  const mode = positional[0] === '--execute' || positional[0] === '--dry-run' ? positional.shift() : '--dry-run';
  const values = new Map();
  for (let index = 0; index < positional.length; index += 2) {
    const key = positional[index];
    const value = positional[index + 1];
    requireRule(value && !value.startsWith('--') && !values.has(key), 'Every command option requires exactly one value.');
    values.set(key, value);
  }
  const manifest = values.get('--manifest');
  requireRule(Boolean(manifest), 'Use --manifest <private JSON file>. The default mode is --dry-run.');
  if (mode === '--dry-run') {
    requireRule([...values.keys()].every(key => key === '--manifest' || key === '--report'), 'Unsupported dry-run option.');
    const report = values.get('--report');
    requireRule(!report || /^buh-[a-z0-9-]+\.json$/iu.test(report), 'Use a new private report basename such as buh-configuration-review.json.');
    return { mode, manifest, report };
  }
  const plan = values.get('--approved-plan');
  const backup = values.get('--backup');
  const backupHash = values.get('--backup-sha256');
  requireRule(values.size === 4 && plan && hashPattern.test(plan) && backup && path.isAbsolute(backup) &&
    backupHash && hashPattern.test(backupHash), 'Execute requires --approved-plan <SHA256> --backup <absolute SQL path> --backup-sha256 <SHA256>.');
  return { mode, manifest, plan: plan.toLowerCase(), backup, backupHash: backupHash.toLowerCase() };
}

async function main() {
  try {
    const args = parseArguments(process.argv.slice(2));
    const document = await readPrivateManifest(args.manifest);
    validateManifest(document);
    const { connection } = readDatabaseConfig(loadEnvironment());
    requireRule(connection.database === databaseName && connection.host === '127.0.0.1' && connection.port === 3306,
      'This script only operates on the configured local it_asset_management schema.');
    if (args.mode === '--execute') {
      await verifyBackup(args.backup, args.backupHash);
      const result = await getDatabase().transaction(
        tx => applyReviewedPlan(document, args.plan, createRepository(tx, true)), { isolationLevel: 'repeatable read' },
      );
      console.info(JSON.stringify({ mode: 'execute', changed: result.changed, planSha256: result.reviewed.planSha256, changes: result.reviewed.counts }, null, 2));
    } else {
      const result = await getDatabase().transaction(tx => buildPlan(document, createRepository(tx, false)), { readOnly: true });
      if (args.report) {
        await writeFile(path.join(privateImports, args.report), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      }
      console.info(JSON.stringify({ mode: 'dry-run', ready: result.ready, blockers: result.blockers,
        planSha256: result.planSha256, changes: result.counts, privateReport: args.report ?? null }, null, 2));
    }
  } catch (error) {
    process.exitCode = 1;
    if (error instanceof BuhConfigurationError) console.error(error.message);
    else if (error?.code === 'EEXIST') console.error('The private review report already exists. Choose a new filename.');
    else console.error('BUH configuration stopped (' + (/^[A-Z0-9_]+$/u.test(error?.code ?? '') ? error.code : 'CONFIGURATION_FAILED') + ').');
  } finally {
    await closeDatabase();
  }
}

if (require.main === module) void main();
module.exports = { validateManifest, buildPlan, applyReviewedPlan, parseArguments };
