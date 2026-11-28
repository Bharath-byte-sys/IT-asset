import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { PageStatus } from "../../components/PageStatus.jsx";
import { costAllocationRoute } from '../cost-allocation/cost-allocation-route.js';
import { adminHome, adminPages } from "./admin-navigation.js";
import { AdminLayout } from "./AdminLayout.jsx";
import { StaffDashboardOverview } from '../dashboard/StaffDashboardOverview.jsx';
import { organizationPages } from "./organization/organizationPages.js";
import { AdminRecordsPage, CostAllocationPage, DomainsPage, LicenseAllocationsPage, LicenseExitQueuePage,
    LicenseSetupPage, ProductCategoriesPage, VendorsPage } from '../dashboard/staff-feature-routes.js';
import { RenewalsRoute } from '../renewals/RenewalsRoute.jsx';
import { ApprovalsRoute } from '../approvals/ApprovalsRoute.jsx';
import { ReportsRoute } from '../reports/ReportsRoute.jsx';
import { NotificationsRoute } from '../notifications/NotificationsRoute.jsx';
import { AuditLogsRoute } from './audit/AuditLogsRoute.jsx';

const UsersPage = lazy(() => import('./access/UsersPage.jsx').then(module => ({ default: module.UsersPage })));
const RolesPage = lazy(() => import('./access/RolesPage.jsx').then(module => ({ default: module.RolesPage })));
const OrganizationPage = lazy(() => import('./organization/OrganizationPage.jsx').then(module => ({ default: module.OrganizationPage })));
const CostCenterPage = lazy(() => import('./organization/CostCenterPage.jsx').then(module => ({ default: module.CostCenterPage })));
const AdminSettingsPage = lazy(() => import('./tools/AdminToolsPages.jsx').then(module => ({ default: module.AdminSettingsPage })));

function AdminPage({ page, capabilities }) {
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
    return (<Routes>
      <Route element={<AdminLayout account={account} {...actions}/>}>
        <Route index element={<AdminPage page="overview" capabilities={capabilities}/>}/>
        <Route path="vendors-products/license-types" element={<Navigate to={adminHome + '/licenses/pools?section=types'} replace/>}/>
        <Route path={costAllocationRoute.segment} element={<CostAllocationPage/>}/>
        {adminPages.filter(({ key, segment }) => segment && key !== costAllocationRoute.key)
            .map(({ key, segment }) => <Route key={key} path={segment} element={<AdminPage page={key}/>}/>)}
        <Route path="*" element={<PageStatus inline kind="not-found" title="Page not found" description="This page is unavailable in the admin workspace." action={{ label: 'Back to Dashboard Overview', to: adminHome }}/>}/>
      </Route>
    </Routes>);
}
