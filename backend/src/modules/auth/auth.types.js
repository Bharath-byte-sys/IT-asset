'use strict';

const ROLES = ['admin', 'it_manager', 'business_user'];
function isRole(value) {
    return ROLES.some((role) => role === value);
}

module.exports = {
  ROLES,
  isRole,
};
