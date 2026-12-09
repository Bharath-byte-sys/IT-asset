'use strict';

const dotenv = require("dotenv");
const path = require("node:path");
let loaded = false;
// Only called by explicit startup/configuration functions; never at import time.
function loadEnvironment() {
    if (!loaded) {
        dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
        loaded = true;
    }
    return process.env;
}
function parsePort(value, fallback, name) {
    const port = Number(value ?? fallback);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error(name + ' must be a valid port.');
    return port;
}
function getServerConfig(environment = loadEnvironment()) {
    const backgroundJobs = environment.ITAM_BACKGROUND_JOBS_ENABLED ?? 'true';
    if (backgroundJobs !== 'true' && backgroundJobs !== 'false') {
        throw new Error('ITAM_BACKGROUND_JOBS_ENABLED must be true or false.');
    }
    return {
        backgroundJobsEnabled: backgroundJobs === 'true',
        port: parsePort(environment.PORT, 5000, 'PORT'),
        frontendOrigin: environment.FRONTEND_ORIGIN || 'http://localhost:5173',
        nodeEnv: environment.NODE_ENV || 'development',
    };
}

module.exports = {
  loadEnvironment,
  parsePort,
  getServerConfig,
};
