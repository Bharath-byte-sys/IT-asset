'use strict';

const { isRole } = require('../auth/auth.types.js');
const { AuthError } = require('../auth/auth.service.js');
const policy = require('./dashboard.permissions.json');

function getDashboardPolicy(role) {
  if (!isRole(role)) throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
  const { path, permission, capabilities } = policy[role];
  return { path, permission, allowedPermissions: [permission, ...capabilities] };
}

module.exports = { getDashboardPolicy };
