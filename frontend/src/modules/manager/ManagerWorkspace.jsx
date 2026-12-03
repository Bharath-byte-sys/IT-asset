import { lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import { PageStatus } from '../../components/PageStatus.jsx';
import { AdminLayout } from '../admin/AdminLayout.jsx';
import { permittedStaffLayout } from '../dashboard/staff-navigation-permissions.js';
import { organizationPages } from '../admin/organization/organizationPages.js';
import { StaffDashboardOverview } from '../dashboard/StaffDashboardOverview.jsx';
import { AdminRecordsPage, CostAllocationPage, CostCenterPage, DomainsPage, OrganizationPage, LicenseAllocationsPage, LicenseExitQueuePage,
    LicenseSetupPage, ProductCategoriesPage, VendorsPage } from '../dashboard/staff-feature-routes.js';
import { costAllocationRoute } from '../cost-allocation/cost-allocation-route.js';
import { RenewalsRoute } from '../renewals/RenewalsRoute.jsx';
import { ApprovalsRoute } from '../approvals/ApprovalsRoute.jsx';
import { ReportsRoute } from '../reports/ReportsRoute.jsx';
import { managerHome, managerLayout } from './manager-navigation.js';
import { NotificationsRoute } from '../notifications/NotificationsRoute.jsx';

import { PhysicalAssetProvider } from '../physical-assets/PhysicalAssetStore.jsx';
import { findPhysicalAssetPage } from '../physical-assets/physicalAssetNavigation.js';

const PhysicalAssetWorkspace = lazy(() => import('../physical-assets/PhysicalAssetWorkspace.jsx')
    .then(module => ({ default: module.PhysicalAssetWorkspace })));

function ManagerPage({ page, capabilities }) {
    const assetPage = findPhysicalAssetPage(page);
    if (assetPage) return <PhysicalAssetWorkspace key={page} page={assetPage.name} role="it_manager" capabilities={capabilities}/>;
    if (page === 'reports') return <ReportsRoute/>;
    if (Object.hasOwn(organizationPages, page)) return <OrganizationPage key={page} page={page} home={managerHome}/>;
    if (page === 'cost-centers') return <CostCenterPage/>;
    if (page === costAllocationRoute.key) return <CostAllocationPage/>;
    if (page === 'approval-requests') return <ApprovalsRoute workspace="manager"/>;
    if (page === 'notifications') return <NotificationsRoute home={managerHome}/>;
    if (page === 'renewals') return <RenewalsRoute workspace="manager"/>;
    if (page === 'domains') return <DomainsPage workspace="manager"/>;
    if (page === 'allocations') return <LicenseAllocationsPage/>;
    if (page === 'license-pools') return <LicenseSetupPage/>;
    if (page === 'exit-queue') return <LicenseExitQueuePage/>;
    if (page === 'vendors') return <VendorsPage workspace="manager"/>;
    if (page === 'product-categories') return <ProductCategoriesPage workspace="manager"/>;
    return <AdminRecordsPage key={page} page={page} workspace="manager"/>;
}

export function ManagerWorkspace({ account, capabilities, ...actions }) {
    const layout = permittedStaffLayout(managerLayout, 'it_manager', capabilities);
    const allowed = new Set(layout.pages.map(page => page.key));
    const denied = <PageStatus inline kind="denied" title="Access denied"
        description="Your account does not have permission to open this page."
        action={{ label: 'Back to Dashboard', to: managerHome }}/>;
    return (<PhysicalAssetProvider><Routes>
      <Route element={<AdminLayout account={account} layout={layout} {...actions}/>}>
        <Route index element={<StaffDashboardOverview role="it_manager" capabilities={capabilities}/>}/>
        {managerLayout.pages.filter(({ segment }) => segment)
            .map(({ key, segment }) => <Route key={key} path={segment}
                element={allowed.has(key) ? <ManagerPage page={key} capabilities={capabilities}/> : denied}/>)}
        <Route path="*" element={<PageStatus inline kind="not-found" title="Page not found"
            description="This page is unavailable in the IT Manager workspace."
            action={{ label: 'Back to Dashboard', to: managerHome }}/>}/>
      </Route>
    </Routes></PhysicalAssetProvider>);
}
