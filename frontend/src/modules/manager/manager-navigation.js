import { Bell, ChartNoAxesCombined, ClipboardList, Globe, KeyRound, LayoutDashboard, Store } from 'lucide-react';

import { organizationNavigation } from '../admin/admin-navigation.js';
import { costAllocationRoute } from '../cost-allocation/cost-allocation-route.js';

import { physicalAssetNavigation } from '../physical-assets/physicalAssetNavigation.js';

export const managerHome = '/dashboard/it-manager';
const managerNavigation = [
    {
        label: 'Dashboard', icon: LayoutDashboard,
        pages: [{ key: 'overview', segment: '', label: 'Dashboard' }],
    },
    {
        label: 'Vendors & Products', icon: Store,
        pages: [
            { key: 'vendors', segment: 'vendors', label: 'Vendors' },
            { key: 'products', segment: 'products', label: 'Products' },
            { key: 'product-categories', segment: 'product-categories', label: 'Product Categories' },
        ],
    },
    {
        label: 'Subscriptions', icon: ClipboardList,
        pages: [
            { key: 'subscriptions', segment: 'subscriptions', label: 'All Subscriptions' },
            costAllocationRoute,
            { key: 'domains', segment: 'subscriptions/domains', label: 'Domains', icon: Globe },
            { key: 'approval-requests', segment: 'subscriptions/approval-requests', label: 'My Submissions' },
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
        pages: [{ key: 'reports', segment: 'reports', label: 'Reports' }],
    },
    {
        label: 'Notifications', icon: Bell,
        pages: [{ key: 'notifications', segment: 'notifications', label: 'Notifications' }],
    },
];

const managerPages = managerNavigation.flatMap(({ label: group, pages }) =>
    pages.map(page => ({
        ...page, group, url: page.segment ? managerHome + '/' + page.segment : managerHome,
    })));

export const managerLayout = {
    home: managerHome,
    navigation: managerNavigation,
    pages: managerPages,
    roleLabel: 'IT Manager',
    workspaceLabel: 'IT Manager workspace',
    navigationLabel: 'IT Manager navigation',
    drawerLabel: 'IT Manager sidebar',
};
