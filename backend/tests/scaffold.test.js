'use strict';

const test = require("node:test");
const assert = require("node:assert/strict");
const { readDatabaseConfig } = require("../src/config/database.js");
const { getAuthHttpOptions, isLocalExpiredPasswordRecovery, isLocalEmployeeCodeTesting, isDevelopmentPreviewEnabled } = require("../src/modules/auth/auth.runtime.js");
const { isDirectLoopbackRequest } = require("../src/modules/auth/auth.local-http.js");
const { parseLocalLoginSelections } = require("../src/scripts/local-login-accounts.js");
test('blank database credentials fail before a pool can be created', () => {
    assert.throws(() => readDatabaseConfig({
        DB_HOST: '127.0.0.1', DB_NAME: 'it_asset_management', DB_USER: '', DB_PASSWORD: '',
    }), /Missing database configuration: DB_USER/);
});
test('database configuration uses runtime credentials and preserves password characters', () => {
    const config = readDatabaseConfig({
        DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_NAME: 'it_asset_management',
        DB_USER: 'sample-runtime-user', DB_PASSWORD: ' sample password ',
        DB_MIGRATION_USER: 'sample-migrator',
    });
    const connection = config.connection;
    assert.equal(config.client, 'mysql2');
    assert.equal(connection.user, 'sample-runtime-user');
    assert.equal(connection.password, ' sample password ');
    assert.equal(connection.database, 'it_asset_management');
});
test('employee-code credentials require explicit development opt-in and a loopback database', () => {
    const environment = { DB_HOST: '127.0.0.1', AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'true' };
    assert.equal(isLocalEmployeeCodeTesting({ ...environment, NODE_ENV: 'development' }), true);
    assert.equal(isLocalEmployeeCodeTesting({ ...environment, NODE_ENV: 'production' }), false);
    assert.equal(isLocalEmployeeCodeTesting({ ...environment, NODE_ENV: 'development', DB_HOST: 'db.example.test' }), false);
    assert.equal(isLocalEmployeeCodeTesting({ NODE_ENV: 'development', DB_HOST: '127.0.0.1' }), false);
});
test('expired recovery requires explicit development, the private database and a matching loopback listener', () => {
    const environment = {
        NODE_ENV: 'development',
        FRONTEND_ORIGIN: 'http://127.0.0.1:5173',
        DB_HOST: '127.0.0.1',
        DB_NAME: 'it_asset_management',
        AUTH_ENABLED: 'true',
        AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'true',
        AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY: 'true',
    };
    assert.equal(isLocalExpiredPasswordRecovery(environment, '127.0.0.1', '127.0.0.1'), true);
    assert.equal(isLocalExpiredPasswordRecovery(environment, '::1', '[::1]'), true);
    for (const bindHost of [undefined, '0.0.0.0', '::', 'localhost', '::1']) {
        assert.equal(isLocalExpiredPasswordRecovery(environment, bindHost, '127.0.0.1'), false);
    }
    assert.equal(isLocalExpiredPasswordRecovery(environment, '127.0.0.1', 'example.test'), false);
    for (const override of [
        { NODE_ENV: undefined },
        { NODE_ENV: 'production' },
        { DB_NAME: 'other_database' },
        { DB_HOST: 'db.example.test' },
        { AUTH_ENABLED: 'false' },
        { AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: undefined },
        { AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY: undefined, DEV_EMPLOYEE_CODE_LOGIN: 'true' },
        { AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY: 'false' },
        { AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY: 'TRUE' },
    ]) {
        assert.equal(isLocalExpiredPasswordRecovery({ ...environment, ...override }, '127.0.0.1', '127.0.0.1'), false);
        assert.equal(getAuthHttpOptions({ ...environment, ...override }, '127.0.0.1').allowLocalRecovery, undefined);
    }
});

test('dashboard preview requires separate explicit development and loopback opt-in', () => {
    const environment = {
        NODE_ENV: 'development', FRONTEND_ORIGIN: 'http://127.0.0.1:5173',
        AUTH_ENABLED: 'true', AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'true',
        DB_HOST: '127.0.0.1', DB_NAME: 'it_asset_management',
        AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: 'true',
    };
    assert.equal(isDevelopmentPreviewEnabled(environment, '127.0.0.1', '127.0.0.1'), true);
    assert.equal(typeof getAuthHttpOptions(environment, '127.0.0.1').allowDevelopmentPreview, 'function');
    assert.equal(getAuthHttpOptions(environment, '127.0.0.1').allowLocalRecovery, undefined);
    for (const override of [
        { NODE_ENV: 'production' },
        { NODE_ENV: undefined },
        { DB_HOST: 'non-local.example.test' },
        { AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: undefined, AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY: 'true' },
        { AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: 'false' },
    ]) {
        assert.equal(getAuthHttpOptions({ ...environment, ...override }, '127.0.0.1').allowDevelopmentPreview, undefined);
    }
    assert.equal(getAuthHttpOptions(environment, '0.0.0.0').allowDevelopmentPreview, undefined);
    assert.equal(getAuthHttpOptions({ ...environment, FRONTEND_ORIGIN: 'https://public.example.test' }, '127.0.0.1').allowDevelopmentPreview, undefined);
});

test('recovery transport refuses proxy headers, alternate hosts and nonloopback peers', () => {
    const origin = 'http://127.0.0.1:5173';
    function request({ remoteAddress = '127.0.0.1', host = '127.0.0.1:5000', trustProxy = false, forward = {} } = {}) {
        const headers = { host, origin, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', ...forward };
        return {
            socket: { localAddress: '127.0.0.1', localPort: 5000, remoteAddress },
            get(name) { return headers[name.toLowerCase()]; },
            app: { enabled: () => trustProxy },
            headers,
        };
    }
    assert.equal(isDirectLoopbackRequest(request(), '127.0.0.1', origin), true);
    for (const options of [
        { host: 'localhost:5000' },
        { remoteAddress: '192.0.2.1' },
        { trustProxy: true },
        { forward: { 'x-forwarded-for': '127.0.0.1' } },
        { forward: { via: '1.1 proxy' } },
        { forward: { 'sec-fetch-site': 'same-origin' } },
        { forward: { 'sec-fetch-site': undefined } },
        { forward: { forwarded: 'for=127.0.0.1' } },
    ]) {
        assert.equal(isDirectLoopbackRequest(request(options), '127.0.0.1', origin), false);
    }
});
test('local account manifest preserves code strings and enforces the exact role split', () => {
    const roles = ['admin', 'it_manager', ...Array(7).fill('business_user')];
    const entries = roles.map((role, index) => ({ employeeCode: '000' + (index + 1), role }));
    assert.deepEqual(parseLocalLoginSelections(entries), entries);
    assert.throws(() => parseLocalLoginSelections(entries.slice(1)), /exactly nine/);
    assert.throws(() => parseLocalLoginSelections([
        ...entries.slice(0, 8), { ...entries[8], employeeCode: entries[0].employeeCode },
    ]), /must be unique/);
    assert.throws(() => parseLocalLoginSelections([
        ...entries.slice(0, 8), { ...entries[8], role: 'admin' },
    ]), /seven business users/);
});

test('code visibility stays protected until employee-code authentication is disabled', () => {
    const environment = { NODE_ENV: 'development', FRONTEND_ORIGIN: 'http://127.0.0.1:5173', DB_HOST: '127.0.0.1', DB_NAME: 'it_asset_management', AUTH_ENABLED: 'true', AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'true' };
    assert.equal(getAuthHttpOptions(environment, '127.0.0.1').employeeCodePasswordsEnabled, true);
    assert.equal(getAuthHttpOptions({ ...environment, AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'false' }, '127.0.0.1').employeeCodePasswordsEnabled, false);
});
