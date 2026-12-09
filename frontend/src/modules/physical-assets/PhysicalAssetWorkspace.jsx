import { PageStatus } from '../../components/PageStatus.jsx';
import { AssetApprovalWorkflow } from './AssetApprovals.jsx';
import { AssetManagement } from './AssetManagement.jsx';
import { AssetOperations } from './AssetOperations.jsx';
import { AssetRegister } from './AssetRegister.jsx';
import { AssetReporting } from './AssetReporting.jsx';
import { DepreciationWorkspace } from './DepreciationWorkspace.jsx';
import { canOpenPhysicalAssetPage, findPhysicalAssetPage } from './physicalAssetNavigation.js';
import { usePhysicalAssets } from './PhysicalAssetStore.jsx';
import './physical-assets.css';

const managementPages = new Set(['masters', 'warranty', 'maintenance']);
const managerEditablePages = new Set(['transfers']);
const refreshablePages = new Set(['warranty', 'maintenance', 'verification', 'register', 'dashboard', 'reports']);
// Pages backed by MySQL (M4-M5, plus the M6/M10 transfer and disposal approval workflow). The rest preview later milestones.
const livePages = new Set(['dashboard', 'reports', 'masters', 'register', 'assignments', 'procurement', 'transfers', 'disposal', 'warranty', 'maintenance', 'verification', 'clearance', 'depreciation']);

function LoadStatus({ data, retry }) {
    if (data.status === 'loading') return <p className="asset-directory-status" role="status">Loading physical assets…</p>;
    if (data.status !== 'error') return null;
    return <div className="asset-directory-status" role="alert">
        <p>Physical assets could not load. {data.error}</p>
        <button type="button" className="admin-records-button" onClick={retry}>Retry</button>
    </div>;
}

function Notice({ page, business }) {
    if (business) {
        return <div className="asset-sample-notice"><strong>COMING SOON</strong>
            <span>Your department’s asset dashboard is part of a later milestone.</span></div>;
    }
    if (livePages.has(page)) return null;
    return <div className="asset-sample-notice"><strong>PREVIEW</strong>
        <span>This page previews a later milestone. Entries stay in this browser session and never change registered assets.</span>
    </div>;
}

export function PhysicalAssetWorkspace({ page, role }) {
    const route = findPhysicalAssetPage('physical-assets/' + page);
    const canOpen = route != null && canOpenPhysicalAssetPage(role, route);
    const business = role === 'business_user';
    const canRefresh = !business && refreshablePages.has(page);
    const { data, actions } = usePhysicalAssets(canRefresh ? page : 'operations', canOpen && !business && page !== 'depreciation');
    if (!canOpen) return <PageStatus inline kind="denied" title="Access denied"/>;
    // The department-scoped business dashboard needs its own API (later milestone), so business users see no assets.
    const scopedAssets = business ? [] : data.assets;
    const reportData = business ? { assets: [], records: {} } : data;
    const { permissions } = data;
    const canEdit = role === 'admin' || (role === 'it_manager' && managerEditablePages.has(page));
    let content;
    if (page === 'dashboard' || page === 'reports') {
        content = <AssetReporting page={page} assets={scopedAssets} data={reportData} role={role} actions={actions}/>;
    }
    else if (page === 'register') {
        content = <AssetRegister data={data} actions={actions} canRegister={permissions.register} canAssign={permissions.assign}/>;
    } else if (page === 'disposal') {
        // Requesting and completing a disposal need physical-assets.dispose; deciding needs a configured approver.
        content = <AssetApprovalWorkflow kind="disposal" data={data} actions={actions} role={role} canRequest={permissions.dispose}/>;
    } else if (page === 'depreciation') {
        content = <DepreciationWorkspace/>;
    } else if (managementPages.has(page)) {
        const canEditManagement = { masters: permissions.masters, maintenance: permissions.maintenance }[page] ?? canEdit;
        content = <AssetManagement page={page} data={data} actions={actions}
            canEdit={canEditManagement} canEditWarranty={permissions.warranty}/>;
    } else {
        // Adding a vendor uses the Vendor API, which only administrators with settings.manage may call; the server enforces it.
        content = <AssetOperations page={page} data={data} actions={actions} canEdit={canEdit} canAssign={permissions.assign}
            canRegister={permissions.register} canAddVendor={role === 'admin'} role={role}/>;
    }
    return <section className="physical-assets" aria-label="Physical Assets">
        {business && <h1 className="asset-business-title">Asset Dashboard</h1>}
        <Notice page={page} business={business}/>
        {!business && page !== 'depreciation' && <LoadStatus data={data} retry={actions.retry}/>}
        {canRefresh && data.status !== 'error' && <div className="asset-toolbar">
            <button type="button" className="asset-button" onClick={actions.retry} disabled={data.status !== 'ready'}>Refresh</button>
        </div>}
        {content}
    </section>;
}
