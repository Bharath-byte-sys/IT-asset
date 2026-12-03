import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { PageStatus } from "../../components/PageStatus.jsx";
import { costAllocationRoute } from '../cost-allocation/cost-allocation-route.js';
import { adminHome, adminPages } from "./admin-navigation.js";
import { AdminLayout, adminLayout } from "./AdminLayout.jsx";
import { permittedStaffLayout } from '../dashboard/staff-navigation-permissions.js';
import { StaffDashboardOverview } from '../dashboard/StaffDashboardOverview.jsx';
import { organizationPages } from "./organization/organizationPages.js";
import { AdminRecordsPage, CostAllocationPage, CostCenterPage, DomainsPage, OrganizationPage, LicenseAllocationsPage, LicenseExitQueuePage,
    LicenseSetupPage, ProductCategoriesPage, VendorsPage } from '../dashboard/staff-feature-routes.js';
import { RenewalsRoute } from '../renewals/RenewalsRoute.jsx';
import { ApprovalsRoute } from '../approvals/ApprovalsRoute.jsx';
import { ReportsRoute } from '../reports/ReportsRoute.jsx';
import { NotificationsRoute } from '../notifications/NotificationsRoute.jsx';
import { AuditLogsRoute } from './audit/AuditLogsRoute.jsx';

import { PhysicalAssetProvider } from '../physical-assets/PhysicalAssetStore.jsx';
import { findPhysicalAssetPage } from '../physical-assets/physicalAssetNavigation.js';

const PhysicalAssetWorkspace = lazy(() => import('../physical-assets/PhysicalAssetWorkspace.jsx')
    .then(module => ({ default: module.PhysicalAssetWorkspace })));

const UsersPage = lazy(() => import('./access/UsersPage.jsx').then(module => ({ default: module.UsersPage })));
const RolesPage = lazy(() => import('./access/RolesPage.jsx').then(module => ({ default: module.RolesPage })));
const AdminSettingsPage = lazy(() => import('./tools/AdminToolsPages.jsx').then(module => ({ default: module.AdminSettingsPage })));

function AdminPage({ page, capabilities }) {
    const assetPage = findPhysicalAssetPage(page);
    if (assetPage) return <PhysicalAssetWorkspace key={page} page={assetPage.name} role="admin" capabilities={capabilities}/>;
    if (Object.hasOwn(organizationPages, page)) return <OrganizationPage key={page} page={page}/>;
    switch (page) {
        case 'overview': return <StaffDashboardOverview role="admin" capabilities={capabilities}/>;
        case 'domains': return <DomainsPage/>;
        case 'cost-centers': return <CostCenterPage/>;
        case 'allocations': return <LicenseAllocationsPage/>;
        case 'license-pools': return <LicenseSetupPage/>;
        case 'exit-queue': return <LicenseExitQueuePage/>;
        case 'vendors': return <VendorsPage/>;
        case 'product-categories': return <ProductCategoriesPage/>;
        case 'reports': return <ReportsRoute/>;
        case 'renewals': return <RenewalsRoute workspace="admin"/>;
        case 'approval-requests': return <ApprovalsRoute workspace="admin"/>;
        case 'notifications': return <NotificationsRoute home={adminHome}/>;
        case 'users': return <Suspense fallback={<p role="status">Loading user accounts…</p>}><UsersPage/></Suspense>;
        case 'roles': return <Suspense fallback={<p role="status">Loading roles and permissions…</p>}><RolesPage/></Suspense>;
        case 'settings': return <AdminSettingsPage />;
        case 'audit-log': return <AuditLogsRoute/>;
        default: return <AdminRecordsPage key={page} page={page}/>;
    }
}
export function AdminWorkspace({ account, capabilities, ...actions }) {
    const layout = permittedStaffLayout(adminLayout, 'admin', capabilities);
    const allowed = new Set(layout.pages.map(page => page.key));
    const denied = <PageStatus inline kind="denied" title="Access denied"
        description="Your account does not have permission to open this page."
        action={{ label: 'Back to Dashboard Overview', to: adminHome }}/>;
    return (<PhysicalAssetProvider><Routes>
      <Route element={<AdminLayout account={account} layout={layout} {...actions}/>}>
        <Route index element={<AdminPage page="overview" capabilities={capabilities}/>}/>
        <Route path="vendors-products/license-types" element={allowed.has('license-pools')
            ? <Navigate to={adminHome + '/licenses/pools?section=types'} replace/> : denied}/>
        <Route path={costAllocationRoute.segment} element={<CostAllocationPage/>}/>
        {adminPages.filter(({ key, segment }) => segment && key !== costAllocationRoute.key)
            .map(({ key, segment }) => <Route key={key} path={segment}
                element={allowed.has(key) ? <AdminPage page={key} capabilities={capabilities}/> : denied}/>)}
        <Route path="*" element={<PageStatus inline kind="not-found" title="Page not found" description="This page is unavailable in the admin workspace." action={{ label: 'Back to Dashboard Overview', to: adminHome }}/>}/>
      </Route>
    </Routes></PhysicalAssetProvider>);
}
