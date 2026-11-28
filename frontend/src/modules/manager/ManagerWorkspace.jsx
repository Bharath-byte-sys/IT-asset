import { Route, Routes } from 'react-router-dom';
import { PageStatus } from '../../components/PageStatus.jsx';
import { AdminLayout } from '../admin/AdminLayout.jsx';
import { StaffDashboardOverview } from '../dashboard/StaffDashboardOverview.jsx';
import { AdminRecordsPage, CostAllocationPage, DomainsPage, LicenseAllocationsPage, LicenseExitQueuePage,
    LicenseSetupPage, ProductCategoriesPage, VendorsPage } from '../dashboard/staff-feature-routes.js';
import { costAllocationRoute } from '../cost-allocation/cost-allocation-route.js';
import { RenewalsRoute } from '../renewals/RenewalsRoute.jsx';
import { ApprovalsRoute } from '../approvals/ApprovalsRoute.jsx';
import { ReportsRoute } from '../reports/ReportsRoute.jsx';
import { managerHome, managerLayout } from './manager-navigation.js';
import { NotificationsRoute } from '../notifications/NotificationsRoute.jsx';

function ManagerPage({ page }) {
    if (page === 'reports') return <ReportsRoute/>;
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
    return (<Routes>
      <Route element={<AdminLayout account={account} layout={managerLayout} {...actions}/>}>
        <Route index element={<StaffDashboardOverview role="it_manager" capabilities={capabilities}/>}/>
        <Route path={costAllocationRoute.segment} element={<CostAllocationPage/>}/>
        {managerLayout.pages.filter(({ key, segment }) => segment && key !== costAllocationRoute.key)
            .map(({ key, segment }) =>
                <Route key={key} path={segment} element={<ManagerPage page={key}/>}/>)}
        <Route path="*" element={<PageStatus inline kind="not-found" title="Page not found"
            description="This page is unavailable in the IT Manager workspace."
            action={{ label: 'Back to Dashboard', to: managerHome }}/>}/>
      </Route>
    </Routes>);
}
