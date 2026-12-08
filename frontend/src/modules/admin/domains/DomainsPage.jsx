import { FolderOpen, LoaderCircle, Plus } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { domainsApi } from '../../../api/subscription.api.js';
import { DEFAULT_PAGE_SIZE } from '../../../components/common/usePagination.js';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { RecordActions, SearchBar, useRecordSessionError } from '../records/AdminRecordsPage.jsx';
import { PurchaseReadiness } from '../records/PurchaseReadiness.jsx';
import { SubscriptionDetailDialog } from '../records/SubscriptionDetailDialog.jsx';
import { SubscriptionEditor } from '../records/SubscriptionEditor.jsx';
import { displayedValue, domainValues, statusLabel, subscriptionBillingOptions } from '../records/subscriptionPresentation.js';
import { countDemoRenewals, DEMO_RENEWAL_DAYS, simulateDomain } from './domainDemo.js';
import './domains.css';

const detailFields = [
    'Domain ID', 'Domain Name', 'Vendor', 'Billing Cycle', 'BUH', 'Division', 'Department',
    'Finance Terms', 'Monthly Equivalent Cost', 'Renewal Date',
];
const detailOnlyFields = new Set(['Domain ID', 'BUH', 'Division', 'Finance Terms']);
const tableFields = detailFields.flatMap((label, index) => detailOnlyFields.has(label) ? [] : [{ label, index }]);
const columns = [...tableFields.map(field => field.label), 'Status', 'Actions'];
const detailColumns = [...detailFields, 'Status'];
const statuses = ['draft', 'pending_approval', 'active', 'suspended', 'expired', 'cancelled', 'archived']
    .map(value => [value, statusLabel(value)]);
const initialQuery = { q: '', vendorId: '', billingCycle: '', status: '', page: 1, pageSize: DEFAULT_PAGE_SIZE };

function SummaryCards({ summary, renewalPreview, onRetryRenewals }) {
    const countFor = names => summary?.byVendor.reduce((total, vendor) =>
        names.includes(vendor.name.trim().toLowerCase()) ? total + vendor.count : total, 0);
    return <dl className="domains-summary" aria-label="Domain counts">
        <div className="domains-summary-card">
            <dt>Total Domains</dt><dd>{summary?.total ?? '\u2014'}</dd>
        </div>
        <div className="domains-summary-card">
            <dt>GoDaddy Domains</dt><dd>{countFor(['godaddy']) ?? '\u2014'}</dd>
        </div>
        <div className="domains-summary-card">
            <dt>Hostinger Domains</dt><dd>{countFor(['hostinger pte', 'hostinger']) ?? '\u2014'}</dd>
        </div>
        <div className="domains-summary-card">
            <dt>Upcoming Renewals</dt><dd>{summary?.upcomingRenewals ?? '\u2014'}</dd>
            <dd className="domains-summary-help">Saved dates in the next 30 days</dd>
            <dd className="domains-summary-help" aria-live="polite">
                {renewalPreview?.error ? <>DEMO count unavailable. <button type="button" className="domains-text-button"
                    onClick={onRetryRenewals}>Retry DEMO count</button></>
                    : <>DEMO &middot; {renewalPreview?.count ?? '\u2014'} in the next {DEMO_RENEWAL_DAYS} days</>}
            </dd>
        </div>
    </dl>;
}

function DomainFilter({ label, value, options, onChange }) {
    return <label className="domains-filter">
        {label}
        <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
            <option value="">All</option>
            {options.map(([key, text]) => <option value={key} key={key}>{text}</option>)}
        </select>
    </label>;
}

function DomainDraftReasons({ record, handleSessionError, onClose }) {
    const dialog = useRef(null);
    const title = useId();
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void domainsApi.getSubscription(record.id, controller.signal).then(({ item }) => {
            if (!controller.signal.aborted) setResult({ item });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ error: error.message || 'Could not load purchase readiness.' });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, record.id]);

    const item = result?.item;
    const readiness = item?.purchaseReadiness;
    return <dialog ref={dialog} className="admin-records-dialog domains-draft-dialog" aria-labelledby={title}
        onCancel={event => { event.preventDefault(); onClose(); }}>
        <h2 id={title}>Why Draft? &middot; {record.domainName ?? record.subscriptionName}</h2>
        {!result ? <p role="status">Loading purchase readiness&hellip;</p>
            : result.error ? <>
                <p role="alert">{result.error}</p>
                <button type="button" className="admin-records-button" onClick={() => {
                    setResult(null);
                    setAttempt(value => value + 1);
                }}>Retry</button>
            </> : item?.status !== 'draft' ? <p>Current saved status: {displayedValue(statusLabel(item?.status))}</p>
                : !readiness?.items?.length ? <p>Purchase readiness is unavailable for this record.</p>
                    : readiness.missing ? <PurchaseReadiness readiness={readiness} missingOnly
                        missingSummary={readiness.missing + ' of ' + readiness.total + ' saved checks still need attention.'}/>
                        : <p>All saved checks are complete. The domain is still Draft until activation is completed.</p>}
        <div className="admin-records-actions">
            <button type="button" className="admin-records-button" onClick={onClose}>Close</button>
        </div>
    </dialog>;
}

export function DomainsPage({ workspace }) {
    const headingId = useId();
    const stateId = useId();
    const searchRef = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [input, setInput] = useState('');
    const [query, setQuery] = useState(initialQuery);
    const [result, setResult] = useState(null);
    const [dialog, setDialog] = useState(null);
    const [savedNotice, setSavedNotice] = useState('');
    const [demoToday] = useState(() => new Date());
    const [renewalResult, setRenewalResult] = useState(null);
    const [renewalAttempt, setRenewalAttempt] = useState(0);
    const { q, vendorId, billingCycle, status: savedStatus } = query;
    const renewalQuery = useMemo(() => ({ q, vendorId, billingCycle, status: savedStatus }),
        [q, vendorId, billingCycle, savedStatus]);

    useEffect(() => {
        const controller = new AbortController();
        const load = page => domainsApi.list(controller.signal, { ...renewalQuery, page, pageSize: 100 });
        void (async () => {
            const first = await load(1);
            const pages = await Promise.all(Array.from({ length: first.pagination.totalPages - 1 }, (_, i) => load(i + 2)));
            const count = countDemoRenewals([first, ...pages].flatMap(page => page.items), demoToday);
            if (!controller.signal.aborted) setRenewalResult({ query: renewalQuery, attempt: renewalAttempt, count });
        })().catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setRenewalResult({ query: renewalQuery, attempt: renewalAttempt, error: true });
            }
        });
        return () => controller.abort();
    }, [demoToday, handleSessionError, renewalAttempt, renewalQuery]);

    useEffect(() => {
        const controller = new AbortController();
        void domainsApi.list(controller.signal, query).then(data => {
            if (!controller.signal.aborted) setResult({ query, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult(current => ({ query, data: current?.data, error: error.message || 'Could not load the domain directory.' }));
            }
        });
        return () => controller.abort();
    }, [handleSessionError, query]);

    const loading = result?.query !== query;
    const error = loading ? null : result?.error;
    const data = result?.data;
    const items = loading || error ? [] : data?.items ?? [];
    const canCreate = data?.actions?.create === true;
    const canEdit = data?.actions?.edit === true;
    const renewalPreview = renewalResult?.query === renewalQuery && renewalResult.attempt === renewalAttempt
        ? renewalResult : null;
    const vendorOptions = data?.summary.byVendor.map(vendor => [vendor.id, vendor.name]) ?? [];
    const filtered = input || query.q || query.vendorId || query.billingCycle || query.status;
    const pagination = !loading && !error && data ? {
        page: data.pagination.page,
        totalPages: data.pagination.totalPages,
        totalRecords: data.pagination.total,
        firstRecord: data.pagination.total ? (data.pagination.page - 1) * data.pagination.pageSize + 1 : 0,
        lastRecord: Math.min(data.pagination.page * data.pagination.pageSize, data.pagination.total),
        setPage: page => setQuery(current => ({ ...current, page })),
    } : null;

    function filter(key, value) {
        setQuery(current => ({ ...current, [key]: value, page: 1 }));
    }

    function search(event) {
        event.preventDefault();
        filter('q', input.trim());
    }

    function clear() {
        setInput('');
        setQuery({ ...initialQuery });
        searchRef.current?.focus();
    }

    function openDialog(mode, trigger, record = null) {
        setSavedNotice('');
        setDialog({ mode, record, trigger });
    }

    function closeDialog() {
        setDialog(null);
        requestAnimationFrame(() => {
            const target = dialog.trigger.isConnected ? dialog.trigger : searchRef.current;
            target?.focus({ preventScroll: true });
        });
    }

    function retryRenewals() {
        setRenewalAttempt(current => current + 1);
    }

    function refresh() {
        setQuery(current => ({ ...current }));
        retryRenewals();
    }

    function onSaved(item, intent) {
        if (intent === 'draft') {
            setSavedNotice(item?.status === 'active' ? 'Domain details saved.' : 'Domain draft saved.');
            closeDialog();
            refresh();
            return;
        }
        setSavedNotice(intent === 'activate' || dialog.mode === 'activate' || item?.subscriptionStatus === 'active' ? 'Domain activated.'
            : intent === 'submit' || ['submit', 'prepare'].includes(dialog.mode) ? 'Domain submitted for approval.'
                : item?.status === 'active' ? 'Domain details saved.' : 'Domain draft saved.');
        closeDialog();
        refresh();
    }

    return <div className="domains-page">
        <SummaryCards summary={data?.summary} renewalPreview={renewalPreview} onRetryRenewals={retryRenewals}/>
        <p className="domains-demo-banner">DEMO labels mark illustrative values for Draft domains.</p>
        <section className="admin-records-card" aria-labelledby={headingId}>
            <div className="admin-records-header">
                <h2 id={headingId}>Domain directory</h2>
                {canCreate && <button className="admin-records-button admin-records-primary" type="button" aria-haspopup="dialog"
                    onClick={event => openDialog('editor', event.currentTarget)}>
                    <Plus size={18} aria-hidden="true"/> Add Domain
                </button>}
            </div>
            <div className="admin-records-toolbar domains-toolbar">
                <SearchBar subject="domains" input={input} inputRef={searchRef} onInput={setInput} onSubmit={search}
                    placeholder="Enter a domain name"/>
                <div className="domains-filters">
                    <DomainFilter label="Vendor" value={query.vendorId} options={vendorOptions}
                        onChange={value => filter('vendorId', value)}/>
                    <DomainFilter label="Billing cycle" value={query.billingCycle} options={subscriptionBillingOptions}
                        onChange={value => filter('billingCycle', value)}/>
                    <DomainFilter label="Status" value={query.status} options={statuses}
                        onChange={value => filter('status', value)}/>
                </div>
                {filtered && <button type="button" className="admin-records-clear" onClick={clear}>Clear search and filters</button>}
            </div>
            {savedNotice && <p className="admin-records-save-status" role="status">{savedNotice}</p>}

            <AdminDataTable headingId={headingId} columns={columns} loading={loading}
                className="domains-table" descriptionId={!items.length ? stateId : undefined}
                serverPagination={pagination}>
                {items.map(item => {
                    const name = item.domainName ?? item.subscriptionName;
                    const status = statusLabel(item.status);
                    const isDemo = item.isDemo === true || item.isDemoLicense === true;
                    const editable = (item.status === 'draft' && canEdit)
                        || (item.status === 'active' && !isDemo && data?.actions?.editActive === true);
                    const purchaseReady = item.status === 'draft' && !isDemo;
                    const canVerify = !isDemo && item.status === 'pending_approval' && data?.actions?.activateDomain === true;
                    const values = domainValues(item);
                    const demo = simulateDomain(item, demoToday);
                    const demoValues = { 8: demo?.monthlyCost, 9: demo?.renewalDate };
                    const draftReasons = item.status === 'draft' && <button type="button" className="domains-draft-reasons"
                        aria-label={'Why Draft? for ' + name} aria-haspopup="dialog"
                        onClick={event => openDialog('readiness', event.currentTarget, item)}>Why Draft?</button>;
                    return <tr key={item.id}>
                        {tableFields.map(({ label, index }) => <td key={label}>
                            <span>{values[index] ?? 'Not set'}</span>
                            {demoValues[index] && <small className="domains-demo-value">{demoValues[index]}</small>}
                        </td>)}
                        <td><span className="admin-records-status-badge">{displayedValue(status)}</span>
                            {draftReasons}</td>
                        <td><RecordActions name={name} canEdit={editable} showEdit={editable}
                            onView={event => openDialog('view', event.currentTarget, item)}
                            onEdit={event => openDialog('editor', event.currentTarget, item)}
                            onPrepare={purchaseReady && data?.actions?.preparePurchase === true
                                ? event => openDialog('prepare', event.currentTarget, item) : undefined}
                            activateLabel="Verify & Activate"
                            onActivate={canVerify ? event => openDialog('activate', event.currentTarget, item) : undefined}/></td>
                    </tr>;
                })}
            </AdminDataTable>

            {error ? <div id={stateId} className="admin-records-empty">
                <p className="admin-records-empty-title" role="alert">{error}</p>
                <button className="admin-records-button" type="button" onClick={refresh}>Retry</button>
            </div> : !items.length && <div id={stateId} className="admin-records-empty" role="status">
                <span className="admin-records-empty-icon" aria-hidden="true">
                    {loading ? <LoaderCircle className="admin-records-spinner" size={25}/> : <FolderOpen size={25}/>}
                </span>
                <p className="admin-records-empty-title">{loading ? 'Loading domains\u2026' : 'No domains found.'}</p>
            </div>}

            {dialog?.mode === 'view' && <SubscriptionDetailDialog domain record={dialog.record} columns={detailColumns}
                onClose={closeDialog} onLifecycleChanged={refresh} onEditDraft={item => openDialog('edit', dialog.trigger, item)}
                handleSessionError={handleSessionError} workspace={workspace}/>}
            {dialog?.mode === 'readiness' && <DomainDraftReasons key={dialog.record.id} record={dialog.record}
                handleSessionError={handleSessionError} onClose={closeDialog}/>}
            {dialog && !['view', 'readiness'].includes(dialog.mode) && <SubscriptionEditor domain record={dialog.record} onClose={closeDialog}
                activation={dialog.mode === 'activate'} submission={dialog.mode === 'submit'} preparation={dialog.mode === 'prepare'}
                onSaved={onSaved} listActions={data?.actions} onDraftPersisted={refresh} handleSessionError={handleSessionError} workspace={workspace}/>}
        </section>
    </div>;
}
