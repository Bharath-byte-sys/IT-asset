'use strict';

const { Router } = require("express");
const { listRolePermissions } = require("../middleware/authorize.js");
const { createAuthRoutes } = require("../modules/auth/auth.routes.js");
const { createDashboardRoutes } = require("../modules/dashboard/dashboard.routes.js");
const { createOrganizationRoutes } = require('../modules/organization/organization.routes.js');
const { createEmployeeImportRoutes } = require('../modules/organization/employee-import.routes.js');
const { createCatalogRoutes } = require('../modules/vendors/catalog.routes.js');
const { createSubscriptionRoutes } = require('../modules/subscriptions/subscription.routes.js');
const { createSubscriptionFinancialOperationsRoutes } = require('../modules/subscriptions/subscription-financial-operations.routes.js');
const { createSubscriptionDocumentRoutes } = require('../modules/subscription-documents/subscription-document.routes.js');
const { createSubscriptionLifecycleRoutes } = require('../modules/subscription-lifecycle/subscription-lifecycle.routes.js');
const { createLicenseAllocationRoutes } = require('../modules/licenses/license-allocation.routes.js');
const { createCostAllocationRoutes } = require('../modules/cost-allocation/cost-allocation.routes.js');
const { createReportsRoutes } = require('../modules/reports/reports.routes.js');
const { createRenewalRoutes } = require('../modules/renewals/renewal.routes.js');
const { createApprovalRoutes } = require('../modules/approvals/approvals.routes.js');
const { createNotificationRoutes } = require('../modules/notifications/notification.routes.js');
const { createAuditRoutes } = require('../modules/audit/audit.routes.js');
const { createUserAccountRoutes } = require('../modules/user-access/user-accounts.routes.js');
const { createAccessGrantRoutes } = require('../modules/user-access/access-grants.routes.js');
const { createPhysicalAssetRoutes } = require('../modules/physical-assets/physical-asset.routes.js');
const { createEmployeeAssetClearanceRoutes } = require('../modules/physical-assets/employee-asset-clearance.routes.js');
const { createAssetWarrantyDocumentRoutes } = require('../modules/physical-assets/asset-warranty-document.routes.js');
const { createAssetProcurementDocumentRoutes } = require('../modules/physical-assets/asset-procurement-document.routes.js');
const { createAssetAmcRoutes } = require('../modules/physical-assets/asset-amc.routes.js');
const { createAssetDepreciationRoutes } = require('../modules/physical-assets/asset-depreciation.routes.js');

function createApiRoutes(auth, loadPermissions = listRolePermissions, organizationService, checkScope, catalogService, subscriptionService, loadManagerSummary, licenseAllocationService, licenseSetupService, licenseExitService) {
    const router = Router();
    router.use('/auth', createAuthRoutes(auth));
    router.use('/dashboards', createDashboardRoutes(auth, loadPermissions, checkScope, loadManagerSummary));
    const { organization, employees } = createOrganizationRoutes(auth, loadPermissions, organizationService, licenseExitService);
    router.use('/org', organization);
    router.use('/employees/import', createEmployeeImportRoutes(auth, loadPermissions));
    router.use('/employees', employees);
    router.use(createApprovalRoutes(auth, loadPermissions));
    router.use('/notifications', createNotificationRoutes(auth, loadPermissions));
    router.use('/audit-logs', createAuditRoutes(auth, loadPermissions));
    router.use('/admin', createUserAccountRoutes(auth, loadPermissions));
    router.use('/admin', createAccessGrantRoutes(auth, loadPermissions));
    router.use(createCatalogRoutes(auth, loadPermissions, catalogService));
    router.use(createSubscriptionRoutes(auth, loadPermissions, subscriptionService));
    router.use(createSubscriptionFinancialOperationsRoutes(auth, loadPermissions));
    router.use(createSubscriptionDocumentRoutes(auth, loadPermissions));
    router.use(createSubscriptionLifecycleRoutes(auth, loadPermissions));
    router.use(createLicenseAllocationRoutes(auth, loadPermissions, licenseAllocationService, licenseSetupService, licenseExitService));
    router.use('/cost-allocation', createCostAllocationRoutes(auth, loadPermissions));
    router.use('/reports', createReportsRoutes(auth, loadPermissions));
    router.use('/renewals', createRenewalRoutes(auth, loadPermissions));
    router.use(createAssetWarrantyDocumentRoutes(auth, loadPermissions));
    router.use(createAssetProcurementDocumentRoutes(auth, loadPermissions));
    router.use(createEmployeeAssetClearanceRoutes(auth, loadPermissions));
    router.use(createAssetAmcRoutes(auth, loadPermissions));
    router.use(createAssetDepreciationRoutes(auth, loadPermissions));
    router.use(createPhysicalAssetRoutes(auth, loadPermissions));
    return router;
}

module.exports = {
  createApiRoutes,
};
