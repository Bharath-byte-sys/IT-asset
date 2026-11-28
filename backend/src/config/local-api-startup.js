'use strict';

const { closeDatabase } = require('./database.js');
const { logServerError } = require('./server-error-log.js');

async function existingLocalApi(error, service, origin) {
    if (error.code !== 'EADDRINUSE' || error.address !== '127.0.0.1' || !Number.isInteger(error.port) || !origin) return null;
    const url = 'http://127.0.0.1:' + error.port;
    try {
        const response = await fetch(url + '/api/v1/health', {
            headers: { Origin: origin }, redirect: 'error', signal: AbortSignal.timeout(1500),
        });
        const expectedListener = response.ok && response.headers.get('x-itam-service') === service
            && response.headers.get('access-control-allow-origin') === origin;
        return expectedListener && (await response.json()).status === 'ok' ? url : null;
    } catch {
        return null;
    }
}

async function closeStartupDatabase(label) {
    try {
        await closeDatabase();
    } catch (error) {
        logServerError(label + ' database cleanup failed.', error);
    }
}

module.exports = { existingLocalApi, closeStartupDatabase };
