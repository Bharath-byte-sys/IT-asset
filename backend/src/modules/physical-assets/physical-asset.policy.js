'use strict';

// Phase 2 permissions live outside the Phase 1 dashboard matrix so Phase 1 grants stay unchanged.
const permissions = Object.freeze({
  view: 'physical-assets.view',
  masters: 'physical-assets.masters',
  register: 'physical-assets.register',
  assign: 'physical-assets.assign',
  // Request, complete and cancel disposals (PRD Document 2 §5.15). Deciding needs a configured approver, never this grant.
  dispose: 'physical-assets.dispose',
});

const descriptions = Object.freeze({
  [permissions.view]: 'View physical assets, asset masters and assignment history',
  [permissions.masters]: 'Create and edit physical asset masters',
  [permissions.register]: 'Register and edit physical assets',
  [permissions.assign]: 'Assign physical assets to employees and record returns',
  [permissions.dispose]: 'Request and complete physical asset disposals (approval by a configured approver)',
});

// PRD Document 2 section 4: Admin has full access; IT Managers view, assign and return,
// and register only when an Admin grants physical-assets.register. Both request disposals, approved 2026-12-05 so the
// IT Manager can request and a configured IT Admin can approve (requester/approver separation).
const defaultGrants = Object.freeze({
  admin: [permissions.view, permissions.masters, permissions.register, permissions.assign, permissions.dispose],
  it_manager: [permissions.view, permissions.assign, permissions.dispose],
});

const grantableByRole = Object.freeze({
  admin: defaultGrants.admin,
  it_manager: [permissions.view, permissions.assign, permissions.register, permissions.dispose],
  business_user: [],
});

const allPermissionCodes = Object.freeze(Object.values(permissions));

module.exports = { permissions, descriptions, defaultGrants, grantableByRole, allPermissionCodes };
