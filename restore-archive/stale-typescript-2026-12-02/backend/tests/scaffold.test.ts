import test from 'node:test';
import assert from 'node:assert/strict';
import { readDatabaseConfig } from '../src/config/database';
import { isDevelopmentEmployeeCodeLogin, isLocalEmployeeCodeTesting } from '../src/modules/auth/auth.runtime';
import { parseLocalLoginSelections } from '../src/scripts/local-login-accounts';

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
  const connection = config.connection as { user: string; password: string; database: string };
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

test('direct employee-code sign-in requires exact development and loopback opt-ins', () => {
  const environment = {
    NODE_ENV: 'development',
    DB_HOST: '127.0.0.1',
    AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'true',
    DEV_EMPLOYEE_CODE_LOGIN: 'true',
  };
  assert.equal(isDevelopmentEmployeeCodeLogin(environment, '127.0.0.1', 'localhost'), true);
  for (const bindHost of [undefined, '0.0.0.0', '::', 'localhost', '::1']) {
    assert.equal(isDevelopmentEmployeeCodeLogin(environment, bindHost, 'localhost'), false);
  }
  assert.equal(isDevelopmentEmployeeCodeLogin(environment, '127.0.0.1', 'example.test'), false);
  for (const override of [
    { NODE_ENV: undefined },
    { NODE_ENV: 'production' },
    { DB_HOST: 'db.example.test' },
    { AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: undefined },
    { DEV_EMPLOYEE_CODE_LOGIN: undefined },
    { DEV_EMPLOYEE_CODE_LOGIN: 'false' },
    { DEV_EMPLOYEE_CODE_LOGIN: 'TRUE' },
  ]) {
    assert.equal(isDevelopmentEmployeeCodeLogin({ ...environment, ...override }, '127.0.0.1', 'localhost'), false);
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
