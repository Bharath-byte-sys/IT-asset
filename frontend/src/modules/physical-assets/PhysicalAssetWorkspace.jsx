import { PageStatus } from '../../components/PageStatus.jsx';
import { AssetManagement } from './AssetManagement.jsx';
import { AssetOperations } from './AssetOperations.jsx';
import { AssetRegister } from './AssetRegister.jsx';
import { AssetReporting } from './AssetReporting.jsx';
import { canOpenPhysicalAssetPage, findPhysicalAssetPage } from './physicalAssetNavigation.js';
import { usePhysicalAssets } from './PhysicalAssetStore.jsx';
import './physical-assets.css';

const managementPages = new Set(['masters', 'warranty', 'maintenance', 'depreciation', 'disposal']);
const managerEditablePages = new Set(['procurement', 'transfers', 'clearance', 'maintenance', 'verification']);
// Pages backed by MySQL in M4-M5. The rest preview later milestones.
const livePages = new Set(['dashboard', 'reports', 'masters', 'register', 'assignments']);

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
        if (!samples || page === 'masters') return null;
        return <div className="asset-sample-notice"><strong>SAMPLE DATA</strong>
            <span>{samples} fictional test {samples === 1 ? 'asset is' : 'assets are'} included (DEMO- serial numbers). Their values are
                excluded from official purchase and book-value totals.</span></div>;
    }
    return <div className="asset-sample-notice"><strong>PREVIEW</strong>
        <span>{page === 'transfers'
            ? 'Returns are saved to the database. Transfer requests are a preview: they stay in this browser session and do not change assets.'
            : 'This page previews a later milestone. Entries stay in this browser session and never change registered assets.'}</span>
    </div>;
}

export function PhysicalAssetWorkspace({ page, role }) {
    const { data, actions } = usePhysicalAssets();
    const route = findPhysicalAssetPage('physical-assets/' + page);
    if (!route || !canOpenPhysicalAssetPage(role, route)) return <PageStatus inline kind="denied" title="Access denied"/>;
    const business = role === 'business_user';
    // The department-scoped business dashboard needs its own API (later milestone), so business users see no assets.
    const scopedAssets = business ? [] : data.assets;
    const reportData = business ? { assets: [], records: {} } : data;
    const { permissions } = data;
    const canEdit = role === 'admin' || (role === 'it_manager' && managerEditablePages.has(page));
    let content;
    if (page === 'dashboard' || page === 'reports') content = <AssetReporting page={page} assets={scopedAssets} data={reportData} role={role}/>;
    else if (page === 'register') {
        content = <AssetRegister data={data} actions={actions} canRegister={permissions.register} canAssign={permissions.assign}/>;
    } else if (managementPages.has(page)) {
        content = <AssetManagement page={page} data={data} actions={actions} canEdit={page === 'masters' ? permissions.masters : canEdit}/>;
    } else content = <AssetOperations page={page} data={data} actions={actions} canEdit={canEdit} canAssign={permissions.assign}/>;
    return <section className="physical-assets" aria-label="Physical Assets">
        {business && <h1 className="asset-business-title">Asset Dashboard</h1>}
        <Notice page={page} business={business} samples={business ? 0 : data.assets.filter(asset => asset.isSample).length}/>
        {!business && <LoadStatus data={data} retry={actions.retry}/>}
        {content}
    </section>;
}
