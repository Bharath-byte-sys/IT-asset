'use strict';

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const knex = require('knex');
const { readDatabaseConfig } = require('../config/database.js');
const {
  assertDashboardFinanceFixtureDatabase, dashboardFinanceFixtureConfig, fixtureDatabaseName, fixtureFrontendOrigin,
} = require('../config/dashboard-finance-fixture.js');
const { loadEnvironment } = require('../config/env.js');
const { revokeUserSessions } = require('../modules/auth/auth.repository.js');
const { ROLES } = require('../modules/auth/auth.types.js');

const sourceDatabaseName = 'it_asset_management';
const credentialFields = ['role_id', 'password_hash', 'status', 'password_change_required', 'temporary_password_expires_at'];
const credentialColumns = credentialFields.map(field => 'u.' + field);
class AccountSyncError extends Error {}

function fixtureAccountEnvironment(environment) {
  if (environment.DB_NAME !== sourceDatabaseName || environment.DASHBOARD_FINANCE_FIXTURE === '1'
      || (environment.FRONTEND_ORIGIN && environment.FRONTEND_ORIGIN !== 'http://localhost:5173')) {
    throw new AccountSyncError('Account sync requires the original local development profile as its read-only source.');
  }
  const fixture = { ...environment, DB_NAME: fixtureDatabaseName, FRONTEND_ORIGIN: fixtureFrontendOrigin,
    DASHBOARD_FINANCE_FIXTURE: '1' };
  dashboardFinanceFixtureConfig(fixture);
  return fixture;
}

function readAccounts(db) {
  return db('users as u')
    .join('employees as e', 'e.id', 'u.employee_id')
    .join('roles as r', 'r.id', 'u.role_id')
    .whereIn('r.code', ROLES)
    .select('u.id', 'u.employee_id', ...credentialColumns, 'e.employee_code', 'e.is_active', 'e.work_email')
    .orderBy('u.id');
}

async function readAuthorization(db) {
  const [roles, grants, scopes, buhs, divisions, departments] = await Promise.all([
    db('roles').select('id', 'code').orderBy('id'),
    db('role_permissions as rp').join('permissions as p', 'p.id', 'rp.permission_id')
      .select('rp.role_id', 'p.code').orderBy(['rp.role_id', 'p.code']),
    db('user_organization_scopes').select('id', 'user_id', 'buh_id', 'division_id', 'department_id').orderBy('id'),
    db('buh_master').select('id', 'buh_code', 'status', 'head_employee_id').orderBy('id'),
    db('divisions').select('id', 'buh_id').orderBy('id'),
    db('departments').select('id', 'division_id').orderBy('id'),
  ]);
  return { roles, grants, scopes, buhs, divisions, departments };
}

function planAccountUpdates(original, fixture) {
  const targetById = new Map(fixture.map(account => [account.id, account]));
  if (original.length !== targetById.size) {
    throw new AccountSyncError('The fixture and original account inventories differ. No accounts were changed.');
  }
  return original.flatMap(source => {
    const target = targetById.get(source.id);
    if (!target || target.employee_id !== source.employee_id || target.employee_code !== source.employee_code
        || target.is_active !== source.is_active) {
      throw new AccountSyncError('A fixture account has a different employee identity or status. No accounts were changed.');
    }
    const credentials = Object.fromEntries(credentialFields.map(field => [field, source[field]]));
    const emailChanged = target.work_email !== source.work_email;
    return emailChanged || credentialFields.some(field => target[field] !== source[field])
      ? [{ id: source.id, employeeId: source.employee_id, credentials, email: source.work_email, emailChanged }]
      : [];
  });
}

async function syncDashboardFixtureAccounts(environment = loadEnvironment()) {
  const fixtureEnvironment = fixtureAccountEnvironment(environment);
  const config = profile => {
    const databaseConfig = readDatabaseConfig(profile);
    databaseConfig.connection.dateStrings = true;
    return databaseConfig;
  };
  const original = knex(config(environment));
  const fixture = knex(config(fixtureEnvironment));
  try {
    const snapshot = await original.transaction(async trx => {
      const [[row]] = await trx.raw('SELECT DATABASE() AS databaseName');
      assert.equal(row.databaseName, sourceDatabaseName, 'The account source must be the original schema.');
      return { accounts: await readAccounts(trx), authorization: await readAuthorization(trx) };
    }, { readOnly: true });
    return await fixture.transaction(async trx => {
      await assertDashboardFinanceFixtureDatabase(trx, fixtureEnvironment);
      await trx('users').whereIn('id', snapshot.accounts.map(account => account.id)).select('id').forUpdate();
      if (!isDeepStrictEqual(await readAuthorization(trx), snapshot.authorization)) {
        throw new AccountSyncError('Roles, permission grants, organization scopes or their hierarchy differ from the source. No accounts were changed.');
      }
      const updates = planAccountUpdates(snapshot.accounts, await readAccounts(trx));
      for (const update of updates) {
        if (update.emailChanged) {
          await trx('employees').where('id', update.employeeId)
            .update({ work_email: update.email, updated_at: trx.ref('updated_at') });
        }
        await trx('users').where('id', update.id).update({
          ...update.credentials, password_reset_token_hash: null, password_reset_expires_at: null,
        });
        await revokeUserSessions(trx, update.id);
      }
      assert.equal(planAccountUpdates(snapshot.accounts, await readAccounts(trx)).length, 0,
        'The saved fixture accounts must match the original account snapshot.');
      return { source: sourceDatabaseName, fixture: fixtureDatabaseName,
        verifiedAccounts: snapshot.accounts.length, updatedAccounts: updates.length };
    });
  } finally {
    await Promise.all([original.destroy(), fixture.destroy()]);
  }
}

if (require.main === module) {
  syncDashboardFixtureAccounts().then(result => console.log(JSON.stringify(result))).catch(error => {
    // MySQL errors can contain SQL values. Print only application validation messages or MySQL error codes.
    console.error(error instanceof AccountSyncError ? error.message
      : 'Fixture account sync failed. Verify local development configuration and MySQL access.');
    process.exitCode = 1;
  });
}

module.exports = { fixtureAccountEnvironment, planAccountUpdates, syncDashboardFixtureAccounts };
