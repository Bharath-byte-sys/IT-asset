'use strict';

const { getDatabase, closeDatabase } = require("../config/database.js");
const EXPECTED_DATABASE = "it_asset_management";
const CONNECTION_QUERY = "SELECT DATABASE() AS database_name, VERSION() AS mysql_version";
function errorCode(error) {
    if (typeof error !== "object" || error === null || !("code" in error)) {
        return undefined;
    }
    return typeof error.code === "string" ? error.code : undefined;
}
function safeErrorMessage(error) {
    const message = error instanceof Error ? error.message : "Unknown connection error.";
    const code = errorCode(error);
    let safeMessage = code && /^[A-Z0-9_]{1,64}$/.test(code)
        ? code + ": " + message
        : message;
    // Never dump the driver error/config object or credential-bearing URLs.
    safeMessage = safeMessage.replace(/\b(?:mysql2?|mariadb):\/\/[^\s"'<>]+/gi, "[REDACTED CONNECTION URL]");
    const secrets = [
        process.env.DB_PASSWORD,
        process.env.DB_MIGRATION_PASSWORD,
        process.env.SESSION_SECRET,
    ].filter((value) => Boolean(value));
    for (const secret of secrets.sort((a, b) => b.length - a.length)) {
        for (const value of new Set([secret, encodeURIComponent(secret)])) {
            safeMessage = safeMessage.split(value).join("[REDACTED]");
        }
    }
    return safeMessage;
}
function reportFailure(context, error) {
    process.exitCode = 1;
    console.error(context + ": " + safeErrorMessage(error));
    const hints = {
        ECONNREFUSED: "Check that MySQL is running and listening on DB_HOST and DB_PORT.",
        ENOTFOUND: "Check the DB_HOST value in backend/.env.",
        ETIMEDOUT: "Check DB_HOST, DB_PORT and whether the MySQL server is reachable.",
        ER_ACCESS_DENIED_ERROR: "Verify DB_USER and DB_PASSWORD locally, and that the account may connect from this host.",
        ER_DBACCESS_DENIED_ERROR: "Check that the existing account has access to it_asset_management.",
        ER_BAD_DB_ERROR: "Check DB_NAME against the existing it_asset_management database. Do not create another database.",
    };
    const code = errorCode(error);
    if (code && Object.hasOwn(hints, code))
        console.error(hints[code]);
}
async function testDatabaseConnection() {
    try {
        // Reuse the existing lazy Knex instance; do not create another client/pool.
        const database = getDatabase();
        const [rows] = await database
            .raw(CONNECTION_QUERY)
            .timeout(10_000);
        const details = Array.isArray(rows) ? rows[0] : undefined;
        if (!details) {
            throw new Error("The connection query returned no database/version information.");
        }
        if (details.database_name !== EXPECTED_DATABASE) {
            throw new Error("Connected database is " +
                JSON.stringify(details.database_name) +
                "; expected " +
                EXPECTED_DATABASE +
                ". Check DB_NAME locally.");
        }
        if (typeof details.mysql_version !== "string" ||
            details.mysql_version.trim().length === 0) {
            throw new Error("The MySQL server did not return a valid version.");
        }
        console.info("MySQL connected successfully!");
        console.info("Database: " + details.database_name);
        console.info("MySQL version: " + details.mysql_version);
    }
    catch (error) {
        reportFailure("MySQL connection test failed", error);
    }
    finally {
        try {
            await closeDatabase();
        }
        catch (error) {
            reportFailure("Failed to close the database pool", error);
        }
    }
}
if (require.main === module) void testDatabaseConnection();

module.exports = { testDatabaseConnection };
