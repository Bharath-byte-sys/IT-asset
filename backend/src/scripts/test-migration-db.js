'use strict';

const path = require("node:path");
const knex = require("knex");
const EXPECTED_DATABASE = "it_asset_management";
const CONNECTION_QUERY = "SELECT DATABASE() AS database_name, CURRENT_USER() AS mysql_user, VERSION() AS mysql_version";
function errorCode(error) {
    if (typeof error !== "object" || error === null || !("code" in error))
        return undefined;
    return typeof error.code === "string" ? error.code : undefined;
}
function safeErrorMessage(error) {
    const message = error instanceof Error ? error.message : "Unknown migration connection error.";
    const code = errorCode(error);
    let safe = code && /^[A-Z0-9_]{1,64}$/.test(code) ? code + ": " + message : message;
    safe = safe.replace(/\b(?:mysql2?|mariadb):\/\/[^\s"'<>]+/gi, "[REDACTED CONNECTION URL]");
    const secrets = [
        process.env.DB_PASSWORD, process.env.DB_MIGRATION_PASSWORD, process.env.SESSION_SECRET,
    ].filter((value) => Boolean(value));
    for (const secret of secrets.sort((a, b) => b.length - a.length)) {
        for (const value of new Set([secret, encodeURIComponent(secret)])) {
            safe = safe.split(value).join("[REDACTED]");
        }
    }
    return safe;
}
function reportFailure(context, error) {
    process.exitCode = 1;
    console.error(context + ": " + safeErrorMessage(error));
    const code = errorCode(error);
    if (code === "ER_ACCESS_DENIED_ERROR") {
        console.error("Check DB_USER, DB_PASSWORD, and the existing MySQL account host.");
    }
    else if (code === "ER_DBACCESS_DENIED_ERROR") {
        console.error("Check whether the account configured in DB_USER has access to the database.");
    }
    else if (code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "ENOTFOUND") {
        console.error("Check that MySQL is reachable at the configured DB_HOST and DB_PORT.");
    }
    else if (code === "ER_BAD_DB_ERROR") {
        console.error("Check DB_NAME against the existing it_asset_management database. Do not create another database.");
    }
}
async function testMigrationConnection() {
    let database;
    try {
        // Reuse the exact migration configuration used by the Knex CLI.
        const configuration = require(path.resolve(__dirname, "../../knexfile.cjs"));
        const migrationConfig = configuration.development;
        if (migrationConfig.client !== "mysql2" || typeof migrationConfig.connection !== "function") {
            throw new Error("Expected the existing mysql2 migration connection provider in knexfile.cjs.");
        }
        const connection = await migrationConfig.connection();
        if (!("user" in connection) || typeof connection.user !== "string") {
            throw new Error("The migration connection must set DB_USER.");
        }
        database = knex({
            ...migrationConfig, connection, acquireConnectionTimeout: 10_000,
            // Report errors only through the sanitized handler below; Knex's default
            // acquisition logger can otherwise print an unsanitized driver stack.
            log: {
                error: () => undefined,
                warn: () => undefined,
                debug: () => undefined,
                deprecate: () => undefined,
            },
        });
        const [rows] = await database
            .raw(CONNECTION_QUERY)
            .timeout(10_000);
        const details = Array.isArray(rows) ? rows[0] : undefined;
        if (!details)
            throw new Error("The migration connection query returned no account information.");
        if (details.database_name !== EXPECTED_DATABASE) {
            throw new Error("Connected database is " + JSON.stringify(details.database_name) +
                "; expected " + EXPECTED_DATABASE + ". Check DB_NAME locally.");
        }
        // MySQL returns the matched account host, which can differ from DB_HOST.
        const accountSeparator = details.mysql_user.lastIndexOf("@");
        if (accountSeparator < 0 || details.mysql_user.slice(0, accountSeparator) !== connection.user) {
            throw new Error("Authenticated MySQL account " + JSON.stringify(details.mysql_user) +
                " does not match DB_USER.");
        }
        if (typeof details.mysql_version !== "string" || !details.mysql_version.trim()) {
            throw new Error("The server did not return a valid MySQL version.");
        }
        console.info("Migration MySQL connection verified successfully!");
        console.info("Database: " + details.database_name);
        console.info("MySQL user: " + details.mysql_user);
        console.info("MySQL version: " + details.mysql_version);
    }
    catch (error) {
        reportFailure("Migration connection test failed", error);
    }
    finally {
        if (database) {
            try {
                await database.destroy();
            }
            catch (error) {
                reportFailure("Failed to close the migration connection pool", error);
            }
        }
    }
}
if (require.main === module) void testMigrationConnection();

module.exports = { testMigrationConnection };
