'use strict';

function logServerError(context, error) {
  const secrets = [process.env.DB_USER, process.env.DB_PASSWORD]
    .filter(Boolean).sort((left, right) => right.length - left.length);
  const redact = text => secrets.reduce((safe, secret) => safe.replaceAll(secret, '[redacted]'), text);
  // Knex can prefix the driver message with SQL containing bound values.
  const message = error.sqlMessage ?? error.message ?? String(error);
  const frames = error.stack?.match(/\r?\n[ \t]+at [\s\S]*$/u)?.[0] ?? '';
  const details = {};
  if (typeof error.code === 'string') details.code = redact(error.code);
  if (typeof error.errno === 'number') details.errno = error.errno;
  if (typeof error.sqlState === 'string') details.sqlState = redact(error.sqlState);
  console.error(context, redact((error.name ?? 'Error') + ': ' + message + frames), details);
}

module.exports = { logServerError };
