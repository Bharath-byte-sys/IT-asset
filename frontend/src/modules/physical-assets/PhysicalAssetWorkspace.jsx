import { PageStatus } from '../../components/PageStatus.jsx';
import { AssetApprovalWorkflow } from './AssetApprovals.jsx';
import { AssetManagement } from './AssetManagement.jsx';
import { AssetOperations } from './AssetOperations.jsx';
import { AssetRegister } from './AssetRegister.jsx';
import { AssetReporting } from './AssetReporting.jsx';
import { canOpenPhysicalAssetPage, findPhysicalAssetPage } from './physicalAssetNavigation.js';
import { usePhysicalAssets } from './PhysicalAssetStore.jsx';
import './physical-assets.css';

const managementPages = new Set(['masters', 'warranty', 'maintenance', 'depreciation']);
const managerEditablePages = new Set(['transfers', 'clearance', 'maintenance', 'verification']);
const warrantyPages = new Set(['warranty', 'register', 'dashboard', 'reports']);
// Pages backed by MySQL (M4-M5, plus the M6/M10 transfer and disposal approval workflow). The rest preview later milestones.
const livePages = new Set(['dashboard', 'reports', 'masters', 'register', 'assignments', 'procurement', 'transfers', 'disposal', 'warranty']);

function LoadStatus({ data, retry }) {
    if (data.status === 'loading') return <p className="asset-directory-status" role="status">Loading physical assets…</p>;
    if (data.status !== 'error') return null;
    return <div className="asset-directory-status" role="alert">
        <p>Physical assets could not load. {data.error}</p>
        <button type="button" className="admin-records-button" onClick={retry}>Retry</button>
    </div>;
}

function Notice({ page, business, samples }) {
    if (business) {
        return <div className="asset-sample-notice"><strong>COMING SOON</strong>
            <span>Your department’s asset dashboard is part of a later milestone.</span></div>;
    }
    if (livePages.has(page)) {
        if (!samples || page === 'masters' || page === 'procurement') return null;
        return <div className="asset-sample-notice"><strong>SAMPLE DATA</strong>
            <span>{samples} fictional test {samples === 1 ? 'asset is' : 'assets are'} included (DEMO- serial numbers). Their values are
                excluded from official purchase and book-value totals.</span></div>;
    }
    return <div className="asset-sample-notice"><strong>PREVIEW</strong>
        <span>This page previews a later milestone. Entries stay in this browser session and never change registered assets.</span>
    </div>;
}

export function PhysicalAssetWorkspace({ page, role }) {
    const route = findPhysicalAssetPage('physical-assets/' + page);
    const canOpen = route != null && canOpenPhysicalAssetPage(role, route);
    const business = role === 'business_user';
    const canRefresh = !business && warrantyPages.has(page);
    const { data, actions } = usePhysicalAssets(canRefresh ? page : 'operations', canOpen && !business);
    if (!canOpen) return <PageStatus inline kind="denied" title="Access denied"/>;
    // The department-scoped business dashboard needs its own API (later milestone), so business users see no assets.
    const scopedAssets = business ? [] : data.assets;
    const reportData = business ? { assets: [], records: {} } : data;
    const { permissions } = data;
    const canEdit = role === 'admin' || (role === 'it_manager' && managerEditablePages.has(page));
    let content;
    if (page === 'dashboard' || page === 'reports') content = <AssetReporting page={page} assets={scopedAssets} data={reportData} role={role}/>;
    else if (page === 'register') {
        content = <AssetRegister data={data} actions={actions} canRegister={permissions.register} canAssign={permissions.assign}/>;
    } else if (page === 'disposal') {
        // Requesting and completing a disposal need physical-assets.dispose; deciding needs a configured approver.
        content = <AssetApprovalWorkflow kind="disposal" data={data} actions={actions} role={role} canRequest={permissions.dispose}/>;
    } else if (managementPages.has(page)) {
        content = <AssetManagement page={page} data={data} actions={actions}
            canEdit={page === 'masters' ? permissions.masters : canEdit} canEditWarranty={permissions.warranty}/>;
    } else {
        // Adding a vendor uses the Vendor API, which only administrators with settings.manage may call; the server enforces it.
        content = <AssetOperations page={page} data={data} actions={actions} canEdit={canEdit} canAssign={permissions.assign}
            canRegister={permissions.register} canAddVendor={role === 'admin'} role={role}/>;
    }
    return <section className="physical-assets" aria-label="Physical Assets">
        {business && <h1 className="asset-business-title">Asset Dashboard</h1>}
        <Notice page={page} business={business} samples={business ? 0 : data.assets.filter(asset => asset.isSample).length}/>
        {!business && <LoadStatus data={data} retry={actions.retry}/>}
        {canRefresh && data.status !== 'error' && <div className="asset-toolbar">
            <button type="button" className="asset-button" onClick={actions.retry} disabled={data.status !== 'ready'}>Refresh</button>
        </div>}
        {content}
    </section>;
}
