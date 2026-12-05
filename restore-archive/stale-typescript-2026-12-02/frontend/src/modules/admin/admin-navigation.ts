import {
  Building2, ChartNoAxesCombined, ClipboardList, KeyRound, LayoutDashboard, Settings2, Store,
  type LucideIcon,
} from 'lucide-react';
import type { AdminRecordPageKey } from './records/AdminRecordsPage';

export const adminHome = '/dashboard/admin';

export type AdminPageKey = AdminRecordPageKey | 'overview' | 'reports' | 'roles' | 'settings';

interface AdminLink {
  key: AdminPageKey;
  segment: string;
  label: string;
}

interface AdminGroup {
  label: string;
  icon: LucideIcon;
  pages: readonly AdminLink[];
}

export const adminNavigation: readonly AdminGroup[] = [
  {
    label: 'Dashboard', icon: LayoutDashboard,
    pages: [{ key: 'overview', segment: '', label: 'Dashboard Overview' }],
  },
  {
    label: 'Subscriptions', icon: ClipboardList,
    pages: [
      { key: 'subscriptions', segment: 'subscriptions', label: 'All Subscriptions' },
      { key: 'approval-requests', segment: 'subscriptions/approval-requests', label: 'Approval Requests' },
      { key: 'renewals', segment: 'subscriptions/renewals', label: 'Renewals' },
    ],
  },
  {
    label: 'Licenses', icon: KeyRound,
    pages: [
      { key: 'allocations', segment: 'licenses/allocations', label: 'Allocations' },
      { key: 'exit-queue', segment: 'licenses/exit-queue', label: 'Exit Queue' },
    ],
  },
  {
    label: 'Vendors & Products', icon: Store,
    pages: [
      { key: 'vendors', segment: 'vendors-products/vendors', label: 'Vendors' },
      { key: 'products', segment: 'vendors-products/products', label: 'Products' },
      { key: 'product-categories', segment: 'vendors-products/product-categories', label: 'Product Categories' },
      { key: 'license-types', segment: 'vendors-products/license-types', label: 'License Types' },
    ],
  },
  {
    label: 'Organization', icon: Building2,
    pages: [
      { key: 'buh', segment: 'organization/buh', label: 'BUH' },
      { key: 'divisions', segment: 'organization/divisions', label: 'Divisions' },
      { key: 'departments', segment: 'organization/departments', label: 'Departments' },
      { key: 'cost-centers', segment: 'organization/cost-centers', label: 'Cost Centers' },
      { key: 'employees', segment: 'organization/employees', label: 'Employees' },
    ],
  },
  {
    label: 'Reports', icon: ChartNoAxesCombined,
    pages: [{ key: 'reports', segment: 'reports', label: 'Reports Overview' }],
  },
  {
    label: 'Administration', icon: Settings2,
    pages: [
      { key: 'users', segment: 'administration/users', label: 'Users' },
      { key: 'roles', segment: 'administration/roles-permissions', label: 'Roles & Permissions' },
      { key: 'settings', segment: 'administration/settings', label: 'Settings' },
      { key: 'audit-log', segment: 'administration/audit-log', label: 'Audit Log' },
    ],
  },
];

export const adminPages = adminNavigation.flatMap(({ label: group, pages }) =>
  pages.map(page => ({ ...page, group, url: adminHome + (page.segment ? '/' + page.segment : '') })),
);
