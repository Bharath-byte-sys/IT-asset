import { Route, Routes } from 'react-router-dom';
import { PageStatus } from '../../components/PageStatus';
import type { AuthUser } from '../../types/auth';
import type { DashboardActions } from '../dashboard/DashboardPage';
import { adminHome, adminPages, type AdminPageKey } from './admin-navigation';
import { AdminLayout } from './AdminLayout';
import { AdminOverview } from './overview/AdminOverview';
import { AdminRecordsPage } from './records/AdminRecordsPage';
import { AdminReportsPage, AdminRolesPage, AdminSettingsPage } from './tools/AdminToolsPages';

function AdminPage({ page }: { page: AdminPageKey }) {
  switch (page) {
    case 'overview': return <AdminOverview />;
    case 'reports': return <AdminReportsPage />;
    case 'roles': return <AdminRolesPage />;
    case 'settings': return <AdminSettingsPage />;
    default: return <AdminRecordsPage key={page} page={page} />;
  }
}

export function AdminWorkspace({ account, ...actions }: { account: AuthUser } & DashboardActions) {
  return (
    <Routes>
      <Route element={<AdminLayout account={account} {...actions} />}>
        <Route index element={<AdminPage page="overview" />} />
        {adminPages.filter(({ segment }) => segment).map(({ key, segment }) => (
          <Route key={key} path={segment} element={<AdminPage page={key} />} />
        ))}
        <Route path="*" element={<PageStatus inline kind="not-found" title="Page not found"
          description="This page is unavailable in the admin workspace."
          action={{ label: 'Back to Dashboard Overview', to: adminHome }} />} />
      </Route>
    </Routes>
  );
}
