'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { createOrganizationAccessRepository } = require('./organization-access.repository.js');
const { codesAreProtected } = require('../organization/buh-display-label.js');

const permissions = Object.freeze({
  viewFinance: 'organization.finance.view',
  decideRequest: 'requests.decide',
  monitorRequests: 'requests.monitor',
});
const ownerKeys = ['buhId', 'divisionId', 'departmentId'];
const decisionActions = new Set(['approve', 'reject', 'send_back']);

function idOf(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9][0-9]*$/u.test(value))) return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 4294967295 ? id : null;
}

function forbidden() {
  return new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
}

function unavailable() {
  return new AuthError(503, 'ORGANIZATION_ACCESS_UNAVAILABLE', 'Organization access is not configured.');
}

function principalId(session, allowedRole) {
  if (!session?.user) throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
  const id = idOf(session.user.id);
  if (id === null || session.user.role !== allowedRole ||
      session.passwordChangeRequired !== false || session.developmentEmployeeCodeLogin === true) {
    throw forbidden();
  }
  return id;
}

async function eligible(repository, userId, role, permission) {
  const employeeId = idOf((await repository.findEligibleAccount(userId, role, permission))?.employeeId);
  if (employeeId === null) throw forbidden();
  return employeeId;
}

function savedOwner(resource, id) {
  const owner = resource?.organizationOwner;
  if (idOf(resource?.id) !== id || !owner || ownerKeys.some(key =>
    !Object.hasOwn(owner, key) || (owner[key] !== null && idOf(owner[key]) === null),
  )) throw forbidden();
  const [buhId, divisionId, departmentId] = ownerKeys.map(key => idOf(owner[key]));
  if ((departmentId !== null && divisionId === null) ||
      (departmentId === null && divisionId === null && buhId === null)) throw forbidden();
  return { buhId, divisionId, departmentId };
}

async function verifyCurrentOwner(repository, owner) {
  let kind = 'buh';
  let id = owner.buhId;
  if (owner.departmentId !== null) {
    kind = 'department';
    id = owner.departmentId;
  } else if (owner.divisionId !== null) {
    kind = 'division';
    id = owner.divisionId;
  }
  const target = await repository.findTarget(kind, id);
  if (!target || ownerKeys.some(key => idOf(target[key]) !== owner[key]) ||
      (owner.buhId !== null && target.buhStatus !== 'Active')) throw forbidden();
  return target;
}

async function guarded(work) {
  try {
    return await work();
  } catch (error) {
    if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') throw unavailable();
    throw error;
  }
}

function createOrganizationAccessPolicy(repository = createOrganizationAccessRepository()) {
  return {
    // Dashboard authority comes from explicit grants at any supported level.
    withBusinessDashboardAccess(session, read) {
      return guarded(async () => {
        const userId = principalId(session, 'business_user');
        return repository.transaction(async (stable, transaction) => {
          await eligible(stable, userId, 'business_user', permissions.viewFinance);
          const rows = await stable.findBusinessDashboardGrants(userId, { hideEmployeeCodes: codesAreProtected(session) });
          const grants = [];
          for (const row of rows) {
            for (const level of ['buh', 'division', 'department']) {
              const id = idOf(row[level + 'Id']);
              if (id !== null) grants.push({ level, id, name: row.name });
            }
          }
          if (!grants.length) throw forbidden();
          return read(transaction, grants);
        }, { readOnly: true });
      });
    },

    // Future financial routes load a real record or exact partition with a stored
    // ownership snapshot, then read only that record or partition in this transaction.
    withFinancialAccess(session, resourceId, { loadResource, read } = {}) {
      return guarded(async () => {
        const userId = principalId(session, 'business_user');
        const id = idOf(resourceId);
        if (id === null) throw forbidden();
        if (typeof loadResource !== 'function' || typeof read !== 'function') throw unavailable();

        return repository.transaction(async (stable, transaction) => {
          const employeeId = await eligible(stable, userId, 'business_user', permissions.viewFinance);
          const resource = await loadResource(transaction, id);
          const owner = savedOwner(resource, id);
          const target = await verifyCurrentOwner(stable, owner);
          const { buhId, divisionId, departmentId } = owner;

          const buhGrant = buhId !== null && idOf(target.buhHeadEmployeeId) === employeeId &&
            await stable.hasScope(userId, 'buh', buhId);
          const divisionGrant = !buhGrant && divisionId !== null && await stable.hasScope(userId, 'division', divisionId);
          const departmentGrant = !buhGrant && !divisionGrant && departmentId !== null &&
            await stable.hasScope(userId, 'department', departmentId);
          if (!buhGrant && !divisionGrant && !departmentGrant) throw forbidden();
          return read(transaction, { resource, owner });
        }, { readOnly: true });
      });
    },

    requireMonitoring(session) {
      return guarded(async () => {
        const userId = principalId(session, 'admin');
        await eligible(repository, userId, 'admin', permissions.monitorRequests);
      });
    },

    // Future subscription integration supplies a locked, persisted request
    // loader and its transition in this same transaction. Ownership is never
    // taken from the URL or body. This policy defines no request storage or API.
    withSubscriptionDecision(session, action, requestId, { loadRequestForUpdate, transition, remarks } = {}) {
      return guarded(async () => {
        const userId = principalId(session, 'business_user');
        const id = idOf(requestId);
        if (!decisionActions.has(action) || id === null) throw forbidden();
        if (typeof loadRequestForUpdate !== 'function' || typeof transition !== 'function') throw unavailable();

        return repository.transaction(async (locked, transaction) => {
          const employeeId = await eligible(locked, userId, 'business_user', permissions.decideRequest);
          const request = await loadRequestForUpdate(transaction, id);
          const owner = savedOwner(request, id);
          if (owner.buhId === null) throw forbidden();
          const submitterId = idOf(request.submittedByUserId);
          if (submitterId === null || submitterId === userId) throw forbidden();

          const target = await verifyCurrentOwner(locked, owner);
          if (idOf(target.buhHeadEmployeeId) !== employeeId ||
              !await locked.hasScope(userId, 'buh', owner.buhId)) throw forbidden();
          const decisionRemarks = typeof remarks === 'string' ? remarks.trim() : '';
          if (action === 'send_back' && !decisionRemarks) {
            throw new AuthError(400, 'SUBSCRIPTION_DECISION_REMARKS_REQUIRED', 'Enter remarks before sending the request back.');
          }
          return transition(transaction, { request, action, owner, userId, remarks: decisionRemarks || null });
        });
      });
    },
  };
}

module.exports = { createOrganizationAccessPolicy, permissions };
