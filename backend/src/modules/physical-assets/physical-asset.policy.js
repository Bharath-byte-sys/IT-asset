'use strict';

// Phase 2 permissions live outside the Phase 1 dashboard matrix so Phase 1 grants stay unchanged.
const permissions = Object.freeze({
  view: 'physical-assets.view',
  masters: 'physical-assets.masters',
  register: 'physical-assets.register',
  assign: 'physical-assets.assign',
});

const descriptions = Object.freeze({
  [permissions.view]: 'View physical assets, asset masters and assignment history',
  [permissions.masters]: 'Create and edit physical asset masters',
  [permissions.register]: 'Register and edit physical assets',
  [permissions.assign]: 'Assign physical assets to employees and record returns',
});

// PRD Document 2 section 4: Admin has full access; IT Managers view, assign and return,
// and register only when an Admin grants physical-assets.register.
const defaultGrants = Object.freeze({
  admin: [permissions.view, permissions.masters, permissions.register, permissions.assign],
  it_manager: [permissions.view, permissions.assign],
});

const grantableByRole = Object.freeze({
  admin: defaultGrants.admin,
  it_manager: [permissions.view, permissions.assign, permissions.register],
  business_user: [],
});

const allPermissionCodes = Object.freeze(Object.values(permissions));

module.exports = { permissions, descriptions, defaultGrants, grantableByRole, allPermissionCodes };
