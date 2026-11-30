'use strict';

const knex = require('knex');
const { readDatabaseConfig } = require('../config/database.js');
const { assertDashboardFinanceFixtureDatabase } = require('../config/dashboard-finance-fixture.js');
const { loadEnvironment } = require('../config/env.js');
const { ensureOrganizationPermission } = require('../modules/organization/organization.permissions.js');
const { fixtureAccountEnvironment } = require('./sync-dashboard-fixture-accounts.js');

async function main() {
  const environment = fixtureAccountEnvironment(loadEnvironment());
  const db = knex(readDatabaseConfig(environment));
  try {
    await assertDashboardFinanceFixtureDatabase(db, environment);
    console.log(JSON.stringify(await ensureOrganizationPermission(db)));
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  main().catch(() => {
    console.error('Organization permission provisioning failed. Verify the local dashboard fixture and MySQL access.');
    process.exitCode = 1;
  });
}
