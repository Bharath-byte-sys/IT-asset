import { Bell, Building2, ChartNoAxesCombined, ClipboardList, Globe, KeyRound, LayoutDashboard, Settings2, Store, } from 'lucide-react';
import { costAllocationRoute } from '../cost-allocation/cost-allocation-route.js';

import { physicalAssetNavigation } from '../physical-assets/physicalAssetNavigation.js';

export const adminHome = '/dashboard/admin';
export const organizationNavigation = {
    label: 'Organization Master', icon: Building2,
    pages: [
        { key: 'buh', segment: 'organization/buh', label: 'BUH Master' },
        { key: 'divisions', segment: 'organization/divisions', label: 'Divisions' },
        { key: 'departments', segment: 'organization/departments', label: 'Departments' },
        { key: 'cost-centers', segment: 'organization/cost-centers', label: 'Cost Centers' },
        { key: 'employees', segment: 'organization/employees', label: 'Employees' },
    ],
};
export const adminNavigation = [
    {
        label: 'Dashboard', icon: LayoutDashboard,
        pages: [{ key: 'overview', segment: '', label: 'Dashboard Overview' }],
    },
    {
        label: 'Vendors & Products', icon: Store,
        pages: [
            { key: 'vendors', segment: 'vendors-products/vendors', label: 'Vendors' },
            { key: 'products', segment: 'vendors-products/products', label: 'Products' },
            { key: 'product-categories', segment: 'vendors-products/product-categories', label: 'Product Categories' },
        ],
    },
    {
        label: 'Subscriptions', icon: ClipboardList,
        pages: [
            { key: 'subscriptions', segment: 'subscriptions', label: 'All Subscriptions' },
            costAllocationRoute,
            { key: 'domains', segment: 'subscriptions/domains', label: 'Domains', icon: Globe },
            { key: 'approval-requests', segment: 'subscriptions/approval-requests', label: 'Approval Requests' },
            { key: 'renewals', segment: 'subscriptions/renewals', label: 'Renewals' },
        ],
    },
    {
        label: 'Licenses', icon: KeyRound,
        pages: [
            { key: 'allocations', segment: 'licenses/allocations', label: 'Allocations' },
            { key: 'license-pools', segment: 'licenses/pools', label: 'License Pools' },
            { key: 'exit-queue', segment: 'licenses/exit-queue', label: 'Exit Queue' },
        ],
    },
    organizationNavigation,
    physicalAssetNavigation,
    {
        label: 'Reports', icon: ChartNoAxesCombined,
        pages: [{ key: 'reports', segment: 'reports', label: 'Reports Overview' }],
    },
    {
        label: 'Notifications', icon: Bell,
        pages: [{ key: 'notifications', segment: 'notifications', label: 'Notifications' }],
    },
    {
        label: 'Administration', icon: Settings2,
        pages: [
            { key: 'users', segment: 'administration/users', label: 'Users' },
            { key: 'roles', segment: 'administration/roles-permissions', label: 'Roles & Permissions' },
            { key: 'settings', segment: 'administration/settings', label: 'Application Settings' },
            { key: 'audit-log', segment: 'administration/audit-log', label: 'Audit Logs' },
        ],
    },
];
export const adminPages = adminNavigation.flatMap(({ label: group, pages }) => pages.map(page => ({ ...page, group, url: adminHome + (page.segment ? '/' + page.segment : '') })));
