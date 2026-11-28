'use strict';

const { listRolePermissions } = require("../modules/auth/auth.repository.js");
const { AuthError } = require("../modules/auth/auth.service.js");

const hasRolePermission = async (userId, role, permission, developmentEmployeeCodeLogin) => {
    return (await listRolePermissions(userId, role, [permission], developmentEmployeeCodeLogin)).includes(permission);
};
// Route owners declare a permission and its scope. Organization and financial
// access stay closed until ownership and employee scopes exist.
function authorize(allowedRoles, access, checkPermission = hasRolePermission) {
    return async (_request, response, next) => {
        const session = response.locals.auth;
        if (!session)
            throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
        if (session.passwordChangeRequired) {
            throw new AuthError(403, 'PASSWORD_CHANGE_REQUIRED', 'Set a new password before using this function.');
        }
        if (access.scope !== 'global' || !allowedRoles.includes(session.user.role)
            || !await checkPermission(session.user.id, session.user.role, access.permission, session.developmentEmployeeCodeLogin)) {
            throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
        }
        next();
    };
}

module.exports = {
  listRolePermissions,
  authorize,
};
