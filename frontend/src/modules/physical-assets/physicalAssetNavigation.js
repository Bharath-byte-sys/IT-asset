import { Archive, BarChart3, Boxes, ClipboardCheck, Component, HardDrive, LayoutDashboard, PackageCheck, RefreshCw,
    ShieldCheck, ShoppingCart, TrendingDown, UserCheck, Wrench } from 'lucide-react';

const pages = [
    ['dashboard', 'Asset Dashboard', LayoutDashboard, true],
    ['masters', 'Asset Masters', Component, false],
    ['register', 'Asset Register', HardDrive, true],
    ['procurement', 'Procurement', ShoppingCart, true],
    ['assignments', 'Assignments', PackageCheck, true],
    ['transfers', 'Transfers & Returns', RefreshCw, true],
    ['clearance', 'Employee Exit Clearance', UserCheck, true],
    ['warranty', 'Warranty & AMC', ShieldCheck, true],
    ['maintenance', 'Maintenance', Wrench, true],
    ['depreciation', 'Depreciation', TrendingDown, false],
    // IT Managers see disposal requests; requesting needs physical-assets.dispose and deciding a configured approver.
    ['disposal', 'Disposal', Archive, true],
    ['verification', 'Physical Verification', ClipboardCheck, true],
    ['reports', 'Reports', BarChart3, true],
].map(([name, label, icon, manager]) => ({
    key: 'physical-assets/' + name, segment: 'physical-assets/' + name, name, label, icon, manager,
}));

export const physicalAssetsPath = '/physical-assets/dashboard';
export const physicalAssetNavigation = { label: 'Physical Assets', icon: Boxes, pages };
export const findPhysicalAssetPage = key => pages.find(page => page.key === key);

export function canOpenPhysicalAssetPage(role, page) {
    return role === 'admin' || (role === 'it_manager' && page.manager)
        || (role === 'business_user' && page.name === 'dashboard');
}
