import { lazy } from 'react';

export const OrganizationPage = lazy(() => import('../admin/organization/OrganizationPage.jsx')
    .then(({ OrganizationPage }) => ({ default: OrganizationPage })));
export const CostCenterPage = lazy(() => import('../admin/organization/CostCenterPage.jsx')
    .then(({ CostCenterPage }) => ({ default: CostCenterPage })));

export const AdminRecordsPage = lazy(() => import('../admin/records/AdminRecordsPage.jsx')
    .then(({ AdminRecordsPage }) => ({ default: AdminRecordsPage })));
export const DomainsPage = lazy(() => import('../admin/domains/DomainsPage.jsx')
    .then(({ DomainsPage }) => ({ default: DomainsPage })));
export const VendorsPage = lazy(() => import('../admin/vendors/VendorsPage.jsx')
    .then(({ VendorsPage }) => ({ default: VendorsPage })));
export const ProductCategoriesPage = lazy(() => import('../admin/vendors/ProductCategoriesPage.jsx')
    .then(({ ProductCategoriesPage }) => ({ default: ProductCategoriesPage })));
export const CostAllocationPage = lazy(() => import('../cost-allocation/CostAllocationPage.jsx')
    .then(({ CostAllocationPage }) => ({ default: CostAllocationPage })));
export const LicenseAllocationsPage = lazy(() => import('../licenses/LicenseAllocationsPage.jsx')
    .then(({ LicenseAllocationsPage }) => ({ default: LicenseAllocationsPage })));
export const LicenseSetupPage = lazy(() => import('../licenses/LicenseSetupPage.jsx')
    .then(({ LicenseSetupPage }) => ({ default: LicenseSetupPage })));
export const LicenseExitQueuePage = lazy(() => import('../licenses/LicenseExitQueuePage.jsx')
    .then(({ LicenseExitQueuePage }) => ({ default: LicenseExitQueuePage })));
