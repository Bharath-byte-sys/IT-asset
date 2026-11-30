import { Eye, Plus } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { dashboardDestination, queryChoice } from '../dashboard/dashboard-destination.js';
import { licenseSetupApi } from '../../api/license-setup.api.js';
import { PagedSelect } from '../../components/common/PagedSelect.jsx';
import { DEFAULT_PAGE_SIZE } from '../../components/common/usePagination.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { SearchBar, useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { displayedValue, statusLabel } from '../admin/records/subscriptionPresentation.js';
import { LicensePoolDetailDialog } from './LicensePoolDetailDialog.jsx';
import { LicensePortfolioSummary } from './LicensePortfolioSummary.jsx';
import { LicenseSetupDialog } from './LicenseSetupDialogs.jsx';
import { licensePercentageLabel } from './license-metric-presentation.js';
import './license-setup.css';

const typeColumns = ['Type ID', 'Code', 'License type', 'Assignment model', 'Description', 'Status'];
const poolColumns = ['Pool ID', 'Subscription', 'Vendor', 'Product', 'License type', 'Purchased', 'Assigned', 'Pending',
    'Occupied', 'Available', 'Utilization', 'Subscription status', 'Pool status', 'Allocation eligibility', 'Actions'];
const optionKinds = { vendor: 'vendors', product: 'products', subscription: 'subscriptions' };
const sortOptions = [
    ['subscriptionName', 'Subscription'], ['id', 'Pool ID'], ['vendorName', 'Vendor'], ['productName', 'Product'],
    ['licenseTypeName', 'License type'], ['purchased', 'Purchased seats'], ['assigned', 'Assigned seats'],
    ['pending', 'Pending seats'], ['occupied', 'Occupied seats'], ['available', 'Available seats'],
    ['subscriptionStatus', 'Subscription status'], ['poolStatus', 'Pool status'],
];
const defaultQuery = { page: 1, pageSize: DEFAULT_PAGE_SIZE, sort: 'subscriptionName', direction: 'asc' };

const countLabel = count => count == null ? '\u2014' : String(count);
const eligible = pool => pool.eligibility?.code === 'eligible';

function PoolRow({ pool, canRevise, onView, onRevise }) {
    return <tr>
        {[
            pool.id, pool.subscriptionName, pool.vendorName, pool.productName, pool.licenseTypeName,
            countLabel(pool.purchasedQuantity), countLabel(pool.assignedQuantity), countLabel(pool.pendingQuantity),
            countLabel(pool.reservedQuantity), countLabel(pool.availableQuantity),
            licensePercentageLabel(pool.utilizationPercentage, pool.purchasedQuantity), statusLabel(pool.subscriptionStatus), statusLabel(pool.poolStatus),
        ].map((value, index) => <td key={poolColumns[index]}>
            <span>{displayedValue(value)}</span>
            {index === 1 && pool.subscriptionId != null && <small className="license-reclamation-label">Subscription #{pool.subscriptionId}</small>}
            {index === 1 && pool.isDemoLicense && <small className="license-reclamation-label">DEMO / NOT REAL PROCUREMENT</small>}
        </td>)}
        <td>{pool.eligibility?.message || (eligible(pool) ? 'Eligible for allocation' : 'Eligibility unavailable')}</td>
        <td><div className="admin-records-actions">
            <button type="button" className="admin-records-button" aria-haspopup="dialog"
                aria-label={'View license pool ' + pool.id} onClick={event => onView(event, pool)}>
                <Eye size={16} aria-hidden="true"/> View
            </button>
            {canRevise && (pool.canRevise ? <button type="button" className="admin-records-button" aria-haspopup="dialog"
                aria-label={'Revise capacity for ' + pool.subscriptionName}
                onClick={event => onRevise(event, pool)}>Revise capacity</button>
                : pool.revisionUnavailableReason || 'Capacity revision unavailable')}
        </div></td>
    </tr>;
}

function Choice({ label, value, options, onChange }) {
    return <label className="license-setup-select">{label}
        <select value={value ?? ''} onChange={event => onChange(event.target.value)}>
            {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
    </label>;
}

const statusOptions = statuses => [['', 'All'], ...(statuses ?? []).map(status => [status, statusLabel(status)])];

function PoolFilters({ data, filters, onFilter, onReset, active, operationalScope }) {
    return <>
        <Choice label="Subscription status" value={filters.subscriptionStatus}
            options={statusOptions(data?.filterOptions?.subscriptionStatuses)} onChange={value => onFilter('subscriptionStatus', value)}/>
        <Choice label="Pool status" value={filters.poolStatus}
            options={statusOptions(data?.filterOptions?.poolStatuses)} onChange={value => onFilter('poolStatus', value)}/>
        <Choice label="Allocation eligibility" value={filters.eligibility} onChange={value => onFilter('eligibility', value)}
            options={[...(operationalScope ? [['operational', 'In dashboard capacity']] : []),
                ['', 'All'], ['eligible', 'Eligible'], ['unavailable', 'Unavailable']]}/>
        <Choice label="License type" value={filters.licenseTypeId} onChange={value => onFilter('licenseTypeId', value)}
            options={[[ '', 'All' ], ...(data?.types ?? []).map(type => [type.id, type.name])]}/>
        <Choice label="Sort pools by" value={filters.sort} options={sortOptions} onChange={value => onFilter('sort', value)}/>
        <Choice label="Sort direction" value={filters.direction} options={[[ 'asc', 'Ascending' ], [ 'desc', 'Descending' ]]}
            onChange={value => onFilter('direction', value)}/>
        <Choice label="Pools per page" value={filters.pageSize}
            options={[15, 25, 50, 100].map(size => [size, size])} onChange={value => onFilter('pageSize', Number(value))}/>
        {active && <button type="button" className="admin-records-clear" onClick={onReset}>Clear search and filters</button>}
    </>;
}

function PoolCatalogFilters({ scope, request, onFilter, handleSessionError }) {
    const [expanded, setExpanded] = useState(false);
    const loads = useMemo(() => Object.fromEntries(Object.entries(optionKinds).map(([key, kind]) =>
        [key, (signal, criteria) => licenseSetupApi.filterOptions(signal, { ...scope, ...criteria, kind })])), [scope]);
    return <details className="pool-catalog-filters" onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>Vendor, product and subscription filters</summary>
        {expanded && <div className="pool-catalog-choices">
            {Object.keys(optionKinds).map(key => <PagedSelect key={key} label={statusLabel(key)} placeholder="All"
                selected={request[key]} load={loads[key]} onChange={option => onFilter(key, option)}
                handleSessionError={handleSessionError}/>)}
        </div>}
    </details>;
}

function registerParams(request, scope) {
    const { vendor, product, subscription, ...values } = request;
    return Object.fromEntries(Object.entries({
        ...scope, ...values, vendorId: vendor?.id, productId: product?.id, subscriptionId: subscription?.id,
    }).filter(([, value]) => value !== '' && value != null));
}

export function LicenseSetupPage() {
    const [params] = useSearchParams();
    const scope = dashboardDestination(params, 'subscriptionStatus');
    const eligibility = queryChoice(params, 'eligibility', ['eligible', 'ineligible', 'operational']);
    const selection = { scope, eligibility };
    return <LicenseSetupSelection key={JSON.stringify(selection)} selection={selection}/>;
}

function LicenseSetupSelection({ selection }) {
    const heading = useId();
    const typeHeading = useId();
    const searchRef = useRef(null);
    const opener = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [params, setParams] = useSearchParams();
    const [result, setResult] = useState(null);
    const [dialog, setDialog] = useState(null);
    const [notice, setNotice] = useState('');
    const [search, setSearch] = useState('');
    const [request, setRequest] = useState(() => ({
        ...defaultQuery, eligibility: selection.eligibility === 'ineligible' ? 'unavailable' : selection.eligibility,
    }));
    const [scope] = useState(() => {
        const { vendorId, subscriptionStatus, portfolio: _portfolio, ...organization } = selection.scope;
        return { ...organization, scopeVendorId: vendorId, scopeSubscriptionStatus: subscriptionStatus,
            scopeOperational: selection.eligibility === 'operational' ? 'true' : undefined };
    });
    const dashboardScoped = Object.values(scope).some(Boolean);

    useEffect(() => {
        const controller = new AbortController();
        void licenseSetupApi.list(controller.signal, registerParams(request, scope)).then(data => {
            if (!controller.signal.aborted) setResult({ request, data });
        }, error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult(current => ({ ...current, request, error: error.message }));
            }
        });
        return () => controller.abort();
    }, [request, handleSessionError, scope]);

    const loading = result?.request !== request;
    const data = result?.data;
    const error = !loading && result?.error;
    const canEditTypes = data?.actions.editType === true;
    const canManageTypes = data?.actions.createType === true || canEditTypes;
    const showTypes = canManageTypes && params.get('section') === 'types';
    const typeTableColumns = canEditTypes ? [...typeColumns, 'Actions'] : typeColumns;
    const pools = loading || error ? [] : data?.pools ?? [];
    const { page, pageSize, total, totalPages } = data?.pagination ?? { page: 1, pageSize: request.pageSize, total: 0, totalPages: 1 };
    const pagination = {
        page, totalPages, totalRecords: total, firstRecord: total ? (page - 1) * pageSize + 1 : 0,
        lastRecord: Math.min(page * pageSize, total), setPage: page => setRequest(current => ({ ...current, page })),
    };
    const filtered = dashboardScoped || ['q', 'vendor', 'product', 'subscription', 'subscriptionStatus', 'poolStatus',
        'licenseTypeId', 'eligibility'].some(key => Boolean(request[key]));
    const filter = (name, value) => setRequest(current => ({ ...current, [name]: value, page: 1 }));
    const currentPool = dialog?.poolId == null ? null : data?.pools.find(pool => pool.id === dialog.poolId);

    const currentType = dialog?.typeId == null ? null : data?.types.find(type => type.id === dialog.typeId);

    function open(event, mode, item) {
        opener.current = event.currentTarget;
        setNotice('');
        setDialog(mode === 'editType' ? { mode, typeId: item.id } : { mode, poolId: item?.id });
    }

    function restoreFocus(trigger) {
        const target = trigger?.isConnected && !trigger.disabled ? trigger : searchRef.current;
        target?.focus({ preventScroll: true });
    }

    function close() {
        const trigger = opener.current;
        setDialog(null);
        requestAnimationFrame(() => restoreFocus(trigger));
    }

    function closeView() {
        setDialog(null);
        restoreFocus(opener.current);
    }

    function reload() {
        setRequest(current => ({ ...current }));
    }

    return <div className="license-setup-page">
        <LicensePortfolioSummary summary={data?.summary} poolRegister
            dashboardScoped={dashboardScoped}/>
        <section className="admin-records-card" aria-labelledby={heading}>
            <header className="admin-records-header">
                <h2 id={heading}>License pool register</h2>
                <div className="admin-records-actions">
                    {canManageTypes && <button type="button" className="admin-records-button"
                        aria-expanded={showTypes} onClick={() => {
                            const next = new URLSearchParams(params);
                            if (showTypes) next.delete('section');
                            else next.set('section', 'types');
                            setParams(next);
                        }}>
                        Manage License Types
                    </button>}
                    {data?.actions.create && <button type="button" className="admin-records-button admin-records-primary"
                        aria-haspopup="dialog" disabled={loading || !data.hasSetupSubscriptions || (!data.actions.createType &&
                            !data.types.some(type => type.status === 'active'))}
                        onClick={event => open(event, 'pool')}>
                        <Plus size={18} aria-hidden="true"/> Add License Pool
                    </button>}
                </div>
            </header>
            <div className="admin-records-toolbar license-allocation-toolbar">
                <SearchBar subject="license pools" input={search} inputRef={searchRef} onInput={setSearch}
                    onSubmit={event => { event.preventDefault(); filter('q', search.trim()); }}
                    maxLength={100} placeholder="Pool ID, subscription, vendor, product, or license type"/>
                <PoolFilters data={data} filters={request} onFilter={filter} active={filtered} operationalScope={scope.scopeOperational}
                    onReset={() => {
                        setSearch('');
                        setRequest(defaultQuery);
                        if (dashboardScoped) setParams(showTypes ? { section: 'types' } : {});
                        searchRef.current?.focus();
                    }}/>
                <PoolCatalogFilters scope={scope} request={request} onFilter={filter} handleSessionError={handleSessionError}/>
            </div>
            {dashboardScoped && <p className="license-setup-notice">Portfolio filters from the IT Dashboard are applied.</p>}
            {notice && <p role="status" className="license-setup-notice">{notice}</p>}
            {error && <div role="alert" className="license-setup-notice">
                <p>{error}</p><button type="button" className="admin-records-button" onClick={reload}>Retry</button>
            </div>}
            {!loading && !error && totalPages === 1 && <p className="license-setup-notice" role="status">
                {total} {total === 1 ? 'pool' : 'pools'}
            </p>}
            <AdminDataTable headingId={heading} columns={poolColumns} className="license-pools-table"
                loading={loading} serverPagination={pagination}>
                {pools.length ? pools.map(pool => <PoolRow key={pool.id} pool={pool} canRevise={data.actions.revise}
                    onView={(event, item) => open(event, 'view', item)}
                    onRevise={(event, item) => open(event, 'capacity', item)}/>)
                    : <tr><td colSpan={poolColumns.length}>{loading ? 'Loading license pools...' : error ? 'License pools are unavailable.'
                        : filtered ? 'No license pools match these filters.' : <>
                            <div>No license pools found.</div>
                            {data?.actions.create && <div>Confirm the purchased seat quantity before adding a pool.</div>}
                            {data?.onlyDraftSubscriptions && <div>All available subscriptions are Draft. Employee allocation requires an Active subscription.</div>}
                        </>}</td></tr>}
            </AdminDataTable>
        </section>
        {showTypes && <section className="admin-records-card" aria-labelledby={typeHeading}>
            <header className="admin-records-header">
                <h2 id={typeHeading}>License types</h2>
                {data.actions.createType && <button type="button" className="admin-records-button admin-records-primary" disabled={loading}
                    aria-haspopup="dialog" onClick={event => open(event, 'type')}>
                    <Plus size={18} aria-hidden="true"/> Add License Type
                </button>}
            </header>
            <AdminDataTable headingId={typeHeading} columns={typeTableColumns} loading={loading}>
                {data.types.length ? data.types.map(item => <tr key={item.id}>
                    {[item.id, item.code, item.name, typeof item.isExclusive === 'boolean' ? (item.isExclusive ? 'Exclusive'
                        : 'Non-exclusive') : '', item.description, statusLabel(item.status)].map((value, index) =>
                        <td key={typeColumns[index]}>{displayedValue(value)}</td>)}
                    {canEditTypes && <td>{item.editable && <button type="button" className="admin-records-button"
                        aria-label={'Edit ' + item.name} aria-haspopup="dialog" disabled={loading}
                        onClick={event => open(event, 'editType', item)}>Edit</button>}</td>}
                </tr>) : <tr><td colSpan={typeTableColumns.length}>No license types found.</td></tr>}
            </AdminDataTable>
        </section>}
        {dialog?.mode === 'view' && currentPool && <LicensePoolDetailDialog key={currentPool.id} pool={currentPool}
            onClose={closeView} handleSessionError={handleSessionError}/>}
        {dialog && dialog.mode !== 'view' && <LicenseSetupDialog mode={dialog.mode} pool={currentPool} type={currentType} data={data} loading={loading} loadError={error}
            onReload={reload} onClose={close} handleSessionError={handleSessionError} onSaved={message => {
                close();
                setNotice(message);
                reload();
            }}/>}
    </div>;
}
