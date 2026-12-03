'use strict';

const { once } = require('node:events');
const { homedir } = require('node:os');
const path = require('node:path');
const { loadEnvironment } = require('../config/env.js');
const { getDatabase } = require('../config/database.js');
const { existingLocalApi, closeStartupDatabase } = require('../config/local-api-startup.js');
const { logServerError } = require('../config/server-error-log.js');

const demoDatabase = 'it_asset_management_demo';
const demoOrigin = 'http://localhost:5177';

function configureDemoEnvironment() {
  const environment = loadEnvironment();
  if (!['127.0.0.1', 'localhost', '::1'].includes(environment.DB_HOST)) {
    throw new Error('The license demo requires a loopback MySQL server.');
  }
  Object.assign(environment, {
    DB_NAME: demoDatabase,
    PORT: '5017',
    FRONTEND_ORIGIN: demoOrigin,
    NODE_ENV: 'development',
    AUTH_ENABLED: 'true',
    AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'false',
    AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY: 'false',
    AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: 'false',
    SUBSCRIPTION_DOCUMENT_STORAGE: path.join(environment.LOCALAPPDATA || homedir(),
      'AssetCentral', 'private', 'demo-subscription-documents'),
  });
}

async function checkDemoDatabase() {
  const [[{ name }]] = await getDatabase().raw('SELECT DATABASE() AS name');
  if (name !== demoDatabase) throw new Error('The database connection must select ' + demoDatabase + '.');
}

async function startLicenseDemo() {
  try {
    configureDemoEnvironment();
    await checkDemoDatabase();
    const server = require('../server.js').startServer({
      checkHealth: checkDemoDatabase, healthService: 'license-demo', cookieNamespace: 'demo',
    });
    await once(server, 'listening');
    console.info('License demo connected to ' + demoDatabase + '.');
    return server;
  } catch (error) {
    const existing = await existingLocalApi(error, 'license-demo', demoOrigin);
    if (existing) {
      console.info('License demo is already healthy on ' + existing + '. Reusing the existing process.');
      await closeStartupDatabase('License demo');
      return null;
    }
    logServerError('License demo startup failed.', error);
    if (error.code === 'EADDRINUSE') {
      console.error('Port 5017 is in use. If the demo is already running, open http://localhost:5177/login or stop the existing demo before restarting.');
    }
    await closeStartupDatabase('License demo');
    throw error;
  }
}

if (require.main === module) {
  startLicenseDemo().catch(() => {
    process.exitCode = 1;
  });
}

module.exports = { configureDemoEnvironment, startLicenseDemo };
