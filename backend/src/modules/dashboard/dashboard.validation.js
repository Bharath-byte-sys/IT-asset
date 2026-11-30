'use strict';

const { isRole } = require('../auth/auth.types.js');
const { AuthError } = require('../auth/auth.service.js');
const policy = require('./dashboard.permissions.json');

function getDashboardPolicy(role, { includeOptional = true } = {}) {
  if (!isRole(role)) throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
  const { path, permission, capabilities, optionalCapabilities = [] } = policy[role];
  return { path, permission, allowedPermissions: [permission, ...capabilities, ...(includeOptional ? optionalCapabilities : [])] };
}

module.exports = { getDashboardPolicy };
