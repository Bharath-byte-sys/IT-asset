'use strict';

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const backendDirectory = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(backendDirectory, "knexfile.cjs"), "utf8");
function configuration(environment) {
    const module = { exports: {} };
    const context = {
        module, __dirname: backendDirectory, process: { env: environment },
        require(name) {
            if (name === "node:path")
                return path;
            if (name === "dotenv")
                return { config: () => ({ parsed: {} }) };
            throw new Error("Unexpected configuration import: " + name);
        },
    };
    // Evaluate only configuration with fake values; never load .env or create a pool.
    vm.runInNewContext(source, context);
    return module.exports.development;
}
const sampleEnvironment = () => ({
    DB_HOST: "127.0.0.1", DB_PORT: "3307", DB_NAME: "it_asset_management",
    DB_USER: "sample_runtime", DB_PASSWORD: " sample-runtime-secret ",
});
test("local migrations use runtime credentials and disable multiple statements", () => {
    const settings = configuration(sampleEnvironment());
    const connection = settings.connection();
    assert.equal(settings.client, "mysql2");
    assert.equal(connection.host, "127.0.0.1");
    assert.equal(connection.port, 3307);
    assert.equal(connection.database, "it_asset_management");
    assert.equal(connection.user, "sample_runtime");
    assert.equal(connection.password, " sample-runtime-secret ");
    assert.equal(connection.multipleStatements, false);
    assert.equal(connection.timezone, 'Z');
    assert.equal(settings.migrations.directory, path.join(backendDirectory, "database/migrations"));
    assert.equal(settings.migrations.extension, "cjs");
    assert.equal(settings.migrations.loadExtensions.join(","), ".cjs");
    assert.equal(settings.seeds.directory, path.join(backendDirectory, "database/seeds"));
});
test("missing runtime credentials never fall back to legacy migration credentials", () => {
    for (const name of ["DB_USER", "DB_PASSWORD"]) {
        const environment = {
            ...sampleEnvironment(),
            DB_MIGRATION_USER: "obsolete-user",
            DB_MIGRATION_PASSWORD: "obsolete-password",
        };
        delete environment[name];
        assert.throws(() => configuration(environment).connection(), new RegExp(name));
        environment[name] = "   ";
        assert.throws(() => configuration(environment).connection(), new RegExp(name));
    }
});
test("legacy migration credentials do not override runtime credentials", () => {
    const environment = {
        ...sampleEnvironment(),
        DB_MIGRATION_USER: "obsolete-user",
        DB_MIGRATION_PASSWORD: "obsolete-password",
    };
    const connection = configuration(environment).connection();
    assert.equal(connection.user, environment.DB_USER);
    assert.equal(connection.password, environment.DB_PASSWORD);
});
test("invalid migration ports are rejected without changing configuration", () => {
    for (const value of ["", "invalid", "0", "65536", "3306.5"]) {
        const environment = sampleEnvironment();
        environment.DB_PORT = value;
        assert.throws(() => configuration(environment).connection(), /DB_PORT must be a valid port/);
    }
});
