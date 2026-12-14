'use strict';

const { once } = require('node:events');
const { createApp } = require('./app.js');
const { getDatabase } = require('./config/database.js');
const { getServerConfig, loadEnvironment } = require('./config/env.js');
const { existingLocalApi, closeStartupDatabase } = require('./config/local-api-startup.js');
const { logServerError } = require('./config/server-error-log.js');
const { getAuthHttpOptions } = require('./modules/auth/auth.runtime.js');
const { startLicenseAllocationLifecycle } = require('./modules/licenses/license-allocation-lifecycle.js');
const { startNotificationScheduler } = require('./modules/notifications/notification-jobs.js');
const { detectFinancialDataClass } = require('./modules/finance/financial-data-class.js');
const { detectRecordedHolders } = require('./modules/licenses/license-holder-schema.js');

const host = '127.0.0.1';
const mainDatabase = 'it_asset_management';

function startServer({ sendRecoveryEmail, checkHealth, healthService, cookieNamespace } = {}) {
    const environment = loadEnvironment();
    if (environment.DASHBOARD_FINANCE_FIXTURE === '1') throw new Error('Use the dedicated dashboard fixture launcher.');
    const { port, backgroundJobsEnabled } = getServerConfig(environment);
    const auth = getAuthHttpOptions(environment, host, { sendRecoveryEmail, cookieNamespace });
    // Fail closed: until the check succeeds no request or job runs, and a failed check is retried.
    let detection = null;
    const ready = () => (detection ??= Promise.all([
        detectFinancialDataClass(getDatabase()), detectRecordedHolders(getDatabase()),
    ]).then(([enabled, holders]) => {
        console.info('SAMPLE financial classification ' + (enabled ? 'enabled.' : 'not migrated; all financial rows are official.'));
        console.info('Recorded license holders ' + (holders ? 'enabled.' : 'not migrated; allocations require employees.'));
    }, error => { detection = null; throw error; }));
    const server = createApp(auth, { checkHealth, healthService, ready }).listen(port, host);
    server.once('listening', () => {
        console.info('Backend listening on http://' + host + ':' + server.address().port);
        if (!backgroundJobsEnabled) {
            console.info('Background jobs are paused for this process.');
            return;
        }
        if (!auth.enabled) return;
        // Background jobs read financial rows, so they also wait for the classification check.
        const startJobs = () => ready().then(() => {
            const stopLicenseLifecycle = startLicenseAllocationLifecycle();
            // The isolated license demo owns only its allocation lifecycle. It
            // must not emit portfolio notifications or advance main job state.
            const stopNotificationScheduler = healthService === 'license-demo' ? () => {} : startNotificationScheduler();
            server.once('close', () => {
                stopLicenseLifecycle();
                stopNotificationScheduler();
            });
        }, () => setTimeout(startJobs, 5000).unref());
        startJobs();
    });
    return server;
}

async function startMainServer() {
    let origin;
    try {
        const environment = loadEnvironment();
        if (environment.DASHBOARD_FINANCE_FIXTURE === '1') throw new Error('The main API cannot use dashboard fixture authorization.');
        origin = getServerConfig(environment).frontendOrigin;
        if (environment.DB_NAME !== mainDatabase) throw new Error('The main backend requires the ' + mainDatabase + ' database.');
        const checkHealth = async () => {
            const [[{ name }]] = await getDatabase().raw('SELECT DATABASE() AS name');
            if (name !== mainDatabase) throw new Error('The main backend connection selected an unexpected database.');
        };
        await checkHealth();
        const server = startServer({ checkHealth, healthService: 'main' });
        await once(server, 'listening');
        console.info('Main backend connected to ' + mainDatabase + '.');
        return server;
    } catch (error) {
        const existing = await existingLocalApi(error, 'main', origin);
        if (existing) {
            console.info('Main backend is already healthy on ' + existing + '. Reusing the existing process.');
        } else {
            logServerError('Main backend startup failed.', error);
            if (error.code === 'EADDRINUSE') console.error('Port ' + error.port + ' is in use by an unverified listener.');
        }
        await closeStartupDatabase('Main backend');
        if (existing) return null;
        throw error;
    }
}

if (require.main === module) {
    startMainServer().catch(() => {
        process.exitCode = 1;
    });
}

module.exports = { startServer, startMainServer };
