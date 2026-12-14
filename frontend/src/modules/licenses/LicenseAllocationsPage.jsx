import { Ban, Eye, FolderOpen, ListPlus, LoaderCircle, Plus, Repeat, X } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { dashboardDestination, queryChoice } from '../dashboard/dashboard-destination.js';
import { licenseApi } from '../../api/license.api.js';
import { useDataRefresh } from '../../api/data-changes.js';
import { DEFAULT_PAGE_SIZE } from '../../components/common/usePagination.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { SearchBar, useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { displayedValue, statusLabel } from '../admin/records/subscriptionPresentation.js';
import { AllocationActionDialog } from './AllocationActionDialog.jsx';
import { BulkAllocateLicensesDialog } from './BulkAllocateLicensesDialog.jsx';
import { LicensePortfolioSummary } from './LicensePortfolioSummary.jsx';
import './license-allocations.css';

const columns = [
    'Allocation ID', 'Subscription Name', 'Vendor', 'Product', 'License Type', 'Employee ID',
    'Employee Name', 'Email Address', 'BUH', 'Division', 'Department', 'Allocation Date',
    'Revocation Date', 'Status', 'Allocated By', 'Actions',
];
const initialQuery = { q: '', status: '', licenseTypeId: '', page: 1, pageSize: DEFAULT_PAGE_SIZE };
const emptyOptions = { statuses: [], licenseTypes: [] };
const timestampFormat = new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: 'UTC',
});

const liveStatuses = new Set(['pending', 'allocated']);
const successLabels = { allocate: 'License allocated.', revoke: 'License revoked.', reassign: 'License reassigned.' };

function allocationDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/u.test(value) ? value.slice(0, 10) : value;
}

function allocationValues(item) {
    return [
        item.id, item.subscriptionName, item.vendorName, item.productName, item.licenseTypeName,
        item.employeeId ?? (item.holderLabel ? 'Recorded holder' : null), item.employeeName, item.emailAddress, item.buhName, item.divisionName,
        item.departmentName, allocationDate(item.allocationDate ?? item.allocatedAt), allocationDate(item.revokedAt),
        statusLabel(item.status), item.allocatedBy,
    ];
}

function AllocationFilter({ label, value, options, onChange }) {
    return <label className="license-allocation-filter">
        {label}
        <select value={value} disabled={!options.length} onChange={event => onChange(event.target.value)}>
            <option value="">All</option>
            {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
    </label>;
}

function AllocationHistory({ events }) {
    const headingId = useId();
    return <section className="license-allocation-history" aria-labelledby={headingId}>
        <h3 id={headingId}>Allocation history</h3>
        {events.length ? <ol role="list">
            {events.map(event => {
                const time = event.occurredAt ? new Date(event.occurredAt) : null;
                const nextStatus = event.newStatus ? statusLabel(event.newStatus) : 'Not recorded';
                const previousStatus = event.previousStatus ? statusLabel(event.previousStatus)
                    : event.newStatus ? 'None' : 'Not recorded';
                return <li key={event.id}>
                    <strong>{statusLabel(event.eventType)}</strong>
                    <span>{event.actorName || (event.actorUserId == null ? 'Actor not recorded' : 'User #' + event.actorUserId)}</span>
                    {time && Number.isFinite(time.getTime()) && <time dateTime={event.occurredAt}>{timestampFormat.format(time)}</time>}
                    <dl className="license-history-transition">
                        <div><dt>Previous status</dt><dd>{previousStatus}</dd></div>
                        <div><dt>New status</dt><dd>{nextStatus}</dd></div>
                    </dl>
                    {event.relatedAllocationId != null && <span>
                        {event.reassignmentDirection === 'from' ? 'Previous' : event.reassignmentDirection === 'to' ? 'Replacement' : 'Related'} allocation #{event.relatedAllocationId}
                    </span>}
                    {event.remarks && <p>{event.remarks}</p>}
                </li>;
            })}
        </ol> : <p>No allocation history recorded.</p>}
    </section>;
}

export function AllocationDetailDialog({ id, onClose, handleSessionError }) {
    const dialog = useRef(null);
    const headingId = useId();
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    const details = result?.attempt === attempt ? result : null;

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void licenseApi.getAllocation(id, controller.signal).then(item => {
            if (!controller.signal.aborted) setResult({ attempt, item });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ attempt, error: error.message || 'Could not load the allocation details.' });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, id]);

    function close() {
        dialog.current.close();
        onClose();
    }

    return <dialog ref={dialog} className="admin-records-dialog license-allocation-dialog"
        aria-labelledby={headingId} aria-busy={!details || undefined}
        onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close details"
                onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={headingId}>License allocation details</h2>
            {!details && <p role="status">Loading allocation details&hellip;</p>}
            {details?.error && <div role="alert">
                <p>{details.error}</p>
                <button type="button" className="admin-records-button"
                    onClick={() => setAttempt(current => current + 1)}>Retry</button>
            </div>}
            {details?.item && <>
                <dl className="admin-records-details">
                    {allocationValues(details.item).map((value, index) => <div key={columns[index]}>
                        <dt>{columns[index]}</dt><dd>{displayedValue(value)}</dd>
                    </div>)}
                    <div><dt>Effective Date</dt><dd>{displayedValue(details.item.effectiveDate)}</dd></div>
                    <div><dt>Expiry Date</dt><dd>{displayedValue(details.item.expiryDate)}</dd></div>
                    {details.item.notes && <div><dt>Notes</dt><dd>{details.item.notes}</dd></div>}
                    {details.item.pendingDeallocation && <div><dt>Reclamation</dt><dd>Pending deallocation</dd></div>}
                </dl>
                {Array.isArray(details.item.history) && <AllocationHistory events={details.item.history}/>}
            </>}
            <button type="button" className="admin-records-button" onClick={close}>Close</button>
        </div>
    </dialog>;
}

export function LicenseAllocationsPage() {
    const [params, setParams] = useSearchParams();
    const scope = params.get('portfolio') === 'true' ? dashboardDestination(params, 'subscriptionStatus') : {};
    const status = queryChoice(params, 'status', ['pending', 'allocated', 'revoked', 'expired']);
    return <LicenseAllocationSelection key={JSON.stringify([scope, status])} scope={scope} status={status} setParams={setParams}/>;
}

function LicenseAllocationSelection({ scope, status, setParams }) {
    const headingId = useId();
    const stateId = useId();
    const searchRef = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [input, setInput] = useState('');
    const [query, setQuery] = useState(() => ({ ...initialQuery, ...scope, status }));
    const [result, setResult] = useState(null);
    const [selection, setSelection] = useState(null);
    const [notice, setNotice] = useState(null);

    useEffect(() => {
        const controller = new AbortController();
        void licenseApi.listAllocations(controller.signal, query).then(data => {
            if (!controller.signal.aborted) setResult({ query, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ query, error: error.message || 'Could not load the license allocations.' });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, query]);
    useDataRefresh(refresh);

    const loading = result?.query !== query;
    const error = loading ? null : result?.error;
    const data = result?.data;
    const items = loading ? [] : data?.items ?? [];
    const canAllocate = !loading && data?.actions?.allocate === true;
    const canBulkAllocate = !loading && data?.actions?.bulkAllocate === true;
    const canRevoke = !loading && data?.actions?.revoke === true;
    const canReassign = canAllocate && canRevoke && data?.actions?.reassign === true;
    const { statuses, licenseTypes } = data?.filterOptions ?? emptyOptions;
    const filtered = query.q || query.status || query.licenseTypeId || query.portfolio;
    const pagination = !loading && data ? {
        page: data.page,
        totalPages: Math.max(1, Math.ceil(data.total / data.pageSize)),
        totalRecords: data.total,
        firstRecord: data.total ? (data.page - 1) * data.pageSize + 1 : 0,
        lastRecord: Math.min(data.page * data.pageSize, data.total),
        setPage: page => setQuery(current => ({ ...current, page })),
    } : undefined;

    function filter(key, value) {
        setQuery(current => current[key] === value && current.page === 1
            ? current : { ...current, [key]: value, page: 1 });
    }

    function search(event) {
        event.preventDefault();
        filter('q', input.trim());
    }

    function clear() {
        setInput('');
        setQuery(initialQuery);
        if (scope.portfolio || status) setParams({});
        searchRef.current?.focus();
    }

    function refresh() {
        setQuery(current => ({ ...current }));
    }

    function openAction(mode, trigger, item) {
        setNotice(null);
        setSelection({ mode, trigger, item });
    }

    function closeSelection() {
        setSelection(null);
        requestAnimationFrame(() => {
            const target = selection.trigger?.isConnected && !selection.trigger.disabled
                ? selection.trigger : searchRef.current;
            target?.focus({ preventScroll: true });
        });
    }

    function onSaved(item) {
        const { mode } = selection;
        const effective = allocationDate(mode === 'revoke' ? item.revokedAt : item.effectiveDate ?? item.allocatedAt);
        setNotice({
            id: item.id,
            message: item.status === 'pending' && effective
                ? (mode === 'reassign' ? 'Replacement seat reserved.' : 'Seat reserved.') + ' Assignment pending until ' + effective + ' (UTC).'
                : successLabels[mode] + (effective ? ' Effective ' + effective + ' (UTC).' : ''),
        });
        closeSelection();
        refresh();
    }

    function onBulkSaved(items) {
        setNotice({ message: items.length === 1 ? '1 license allocated.' : items.length + ' licenses allocated.' });
        closeSelection();
        refresh();
    }

    return <div className="license-allocations">
        <LicensePortfolioSummary summary={data?.summary}/>
        <section className="admin-records-card" aria-labelledby={headingId}>
            {scope.portfolio && <p className="license-setup-notice">Showing current assignments and reservations in the selected portfolio.</p>}
            <div className="admin-records-header">
                <h2 id={headingId}>License allocation register</h2>
                {(canAllocate || canBulkAllocate) && <div className="admin-records-actions license-allocation-header-actions">
                    {canAllocate && <button type="button" className="admin-records-button admin-records-primary"
                        aria-haspopup="dialog" onClick={event => openAction('allocate', event.currentTarget)}>
                        <Plus size={18} aria-hidden="true"/> Allocate License
                    </button>}
                    {canBulkAllocate && <button type="button" className="admin-records-button"
                        aria-haspopup="dialog" onClick={event => openAction('bulk', event.currentTarget)}>
                        <ListPlus size={18} aria-hidden="true"/> Bulk Allocate Licenses
                    </button>}
                </div>}
            </div>
            <div className="admin-records-toolbar license-allocation-toolbar">
                <SearchBar subject="license allocations" input={input} inputRef={searchRef}
                    onInput={setInput} onSubmit={search} placeholder="Enter an employee, subscription, or vendor"/>
                <div className="license-allocation-filters">
                    <AllocationFilter label="License type" value={query.licenseTypeId} options={licenseTypes}
                        onChange={value => filter('licenseTypeId', value)}/>
                    <AllocationFilter label="Status" value={query.status}
                        options={statuses.map(id => ({ id, name: statusLabel(id) }))}
                        onChange={value => filter('status', value)}/>
                </div>
                {(input || filtered) && <button type="button" className="admin-records-clear" onClick={clear}>
                    Clear search and filters
                </button>}
            </div>
            {!loading && data?.actions?.allocate === false &&
                <p className="license-action-notice">Allocating requires license allocation permission.</p>}
            {!loading && data?.actions?.revoke === false &&
                <p className="license-action-notice">Revoking requires license revoke permission.</p>}
            {notice && <div className="license-action-notice">
                <p className="admin-records-save-status" role="status">{notice.message}</p>
                {notice.id != null && <button type="button" className="admin-records-button" aria-haspopup="dialog"
                    onClick={event => setSelection({ mode: 'view', id: notice.id, trigger: event.currentTarget })}>
                    View updated allocation
                </button>}
            </div>}
            <AdminDataTable headingId={headingId} columns={columns} className="license-allocations-table"
                loading={loading} serverPagination={pagination} descriptionId={!items.length ? stateId : undefined}>
                {items.map(item => <tr key={item.id}>
                    {allocationValues(item).map((value, index) => <td key={columns[index]}>
                        {columns[index] === 'Status' ? <>
                            <span className="admin-records-status-badge">{displayedValue(value)}</span>
                            {item.pendingDeallocation && <small className="license-reclamation-label">Pending deallocation</small>}
                        </> : <>
                            {displayedValue(value)}
                            {columns[index] === 'Subscription Name' && item.subscriptionId != null &&
                                <small className="license-reclamation-label">Subscription #{item.subscriptionId}</small>}
                        </>}
                    </td>)}
                    <td>
                        <div className="admin-records-actions admin-records-nowrap-actions">
                            <ActionIconButton icon={Eye} label="View" aria-haspopup="dialog"
                                aria-label={'View allocation ' + item.id}
                                onClick={event => setSelection({ mode: 'view', id: item.id, trigger: event.currentTarget })}/>
                            {canRevoke && liveStatuses.has(item.status) &&
                                <ActionIconButton icon={Ban} label="Revoke" tone="danger" aria-haspopup="dialog"
                                    onClick={event => openAction('revoke', event.currentTarget, item)}/>}
                            {canReassign && item.status === 'allocated' && !item.pendingDeallocation &&
                                <ActionIconButton icon={Repeat} label="Reassign" aria-haspopup="dialog"
                                    onClick={event => openAction('reassign', event.currentTarget, item)}/>}
                        </div>
                    </td>
                </tr>)}
            </AdminDataTable>

            {error ? <div id={stateId} className="admin-records-empty">
                <p className="admin-records-empty-title" role="alert">{error}</p>
                <button type="button" className="admin-records-button"
                    onClick={refresh}>Retry</button>
            </div> : !items.length && <div id={stateId} className="admin-records-empty" role="status">
                <span className="admin-records-empty-icon" aria-hidden="true">
                    {loading ? <LoaderCircle className="admin-records-spinner" size={25}/> : <FolderOpen size={25}/>}
                </span>
                <p className="admin-records-empty-title">{loading ? 'Loading license allocations\u2026'
                    : filtered ? 'No license allocations match your search or filters.' : 'No license allocations found.'}</p>
            </div>}
            {selection?.mode === 'view' && <AllocationDetailDialog key={selection.id} id={selection.id}
                onClose={closeSelection} handleSessionError={handleSessionError}/>}
            {selection?.mode === 'bulk' && <BulkAllocateLicensesDialog
                onClose={closeSelection} onSaved={onBulkSaved} handleSessionError={handleSessionError}/>}
            {selection && !['view', 'bulk'].includes(selection.mode) && <AllocationActionDialog
                mode={selection.mode} item={selection.item} onClose={closeSelection} onSaved={onSaved}
                handleSessionError={handleSessionError}/>}
        </section>
    </div>;
}
