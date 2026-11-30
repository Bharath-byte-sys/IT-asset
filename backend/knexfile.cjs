const path = require('node:path');
const dotenv = require('dotenv');

// Loading configuration is not a database connection or a migration.
dotenv.config({ path: path.join(__dirname, '.env'), quiet: true });

function migrationConnection() {
  for (const name of ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD']) {
    if (!process.env[name]?.trim()) throw new Error('Missing migration configuration: ' + name);
  }
  const port = Number(process.env.DB_PORT ?? 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DB_PORT must be a valid port.');
  return {
    host: process.env.DB_HOST,
    port,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: false,
    // Match the application connection: read and write date-time values in UTC.
    timezone: 'Z',
  };
}

module.exports = {
  development: {
    client: 'mysql2',
    // Local development shares the backend's connection settings.
    connection: migrationConnection,
    pool: { min: 0, max: 2 },
    migrations: {
      directory: path.join(__dirname, 'database/migrations'),
      extension: 'cjs',
      loadExtensions: ['.cjs'],
    },
    seeds: {
      directory: path.join(__dirname, 'database/seeds'),
      extension: 'cjs',
      loadExtensions: ['.cjs'],
    },
  },
};
