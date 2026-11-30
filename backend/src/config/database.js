'use strict';

const knex = require("knex");
const { loadEnvironment, parsePort } = require("./env.js");
const { dashboardFinanceFixtureConfig, initializeDashboardFixtureConnection } = require("./dashboard-finance-fixture.js");
function readDatabaseConfig(environment, { useFixtureSetupClock = false } = {}) {
    const requiredFields = [
        "DB_HOST",
        "DB_NAME",
        "DB_USER",
        "DB_PASSWORD",
    ];
    for (const field of requiredFields) {
        if (!environment[field]?.trim()) {
            throw new Error(`Missing database configuration: ${field}`);
        }
    }
    const fixture = dashboardFinanceFixtureConfig(environment);
    if (useFixtureSetupClock && !fixture) {
        throw new Error("The fixture setup clock requires the dedicated fixture database.");
    }
    return {
        client: "mysql2",
        connection: {
            host: environment.DB_HOST,
            port: parsePort(environment.DB_PORT, 3306, "DB_PORT"),
            database: environment.DB_NAME,
            user: environment.DB_USER,
            password: environment.DB_PASSWORD,
            // Do not allow multiple SQL statements per call.
            multipleStatements: false,
            // Use UTC when reading/writing date-time values.
            timezone: "Z",
            // Preserve large integer values.
            supportBigNumbers: true,
            bigNumberStrings: true,
            // Keep DECIMAL values as strings, not floating-point.
            decimalNumbers: false,
        },
        pool: {
            min: 0,
            max: 10,
            ...(fixture && {
                afterCreate: (connection, done) => initializeDashboardFixtureConnection(connection, done, useFixtureSetupClock),
            }),
        },
        acquireConnectionTimeout: 10000,
    };
}
let database;
// Creates a reusable Knex pool when first needed.
function getDatabase() {
    if (!database) {
        database = knex(readDatabaseConfig(loadEnvironment()));
    }
    return database;
}
// Closes the pool, useful after connection tests.
async function closeDatabase() {
    if (database) {
        await database.destroy();
        database = undefined;
    }
}

module.exports = {
  readDatabaseConfig,
  getDatabase,
  closeDatabase,
};
