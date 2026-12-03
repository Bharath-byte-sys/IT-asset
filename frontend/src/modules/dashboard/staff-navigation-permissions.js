import { canOpenPhysicalAssetPage, findPhysicalAssetPage } from '../physical-assets/physicalAssetNavigation.js';

const organizationPages = new Set(['buh', 'divisions', 'departments', 'cost-centers', 'employees']);
const licensePages = new Set(['allocations', 'license-pools', 'exit-queue']);

const managerPagePermissions = {
    subscriptions: 'subscriptions.view',
    domains: 'subscriptions.view',
    'cost-allocation': 'subscriptions.view',
    renewals: 'subscriptions.view',
    vendors: 'subscriptions.view',
    products: 'subscriptions.view',
    'product-categories': 'subscriptions.view',
    'approval-requests': 'requests.submit',
    reports: 'reports.view',
};

const adminPagePermissions = {
    users: 'users.manage',
    settings: 'settings.manage',
    'approval-requests': 'requests.monitor',
};

function staffPageAccess(role, key, grants) {
    const assetPage = findPhysicalAssetPage(key);
    if (assetPage) return canOpenPhysicalAssetPage(role, assetPage);
    if (organizationPages.has(key)) {
        return grants.has('employees.view') || (role === 'it_manager' && grants.has('org.manage'));
    }
    if (licensePages.has(key)) return grants.has('licenses.view');
    const permission = (role === 'admin' ? adminPagePermissions : managerPagePermissions)[key];
    return !permission || grants.has(permission);
}

export function permittedStaffLayout(layout, role, capabilities) {
    const grants = new Set(capabilities);
    const allowed = page => staffPageAccess(role, page.key, grants);
    return {
        ...layout,
        navigation: layout.navigation
            .map(group => ({ ...group, pages: group.pages.filter(allowed) }))
            .filter(group => group.pages.length),
        pages: layout.pages.filter(allowed),
    };
}
