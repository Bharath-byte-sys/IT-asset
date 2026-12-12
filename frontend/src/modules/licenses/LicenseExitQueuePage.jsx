import { Ban, BadgeCheck, CalendarClock, CircleX, Eye, KeyRound, Users, X } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { licenseApi } from '../../api/license.api.js';
import { useDataRefresh } from '../../api/data-changes.js';
import { DEFAULT_PAGE_SIZE } from '../../components/common/usePagination.js';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { SearchBar, useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { displayedValue, statusLabel } from '../admin/records/subscriptionPresentation.js';
import { AllocationActionDialog } from './AllocationActionDialog.jsx';
import { AllocationDetailDialog } from './LicenseAllocationsPage.jsx';
import './license-allocations.css';

const columns = ['Employee Code', 'Employee Name', 'Official Email', 'BUH', 'Division', 'Department',
    'Exit Date', 'Outstanding Licenses', 'Actions'];
const filteredColumns = columns.map(column => column === 'Outstanding Licenses' ? 'Matching Licenses' : column);
const initialQuery = { q: '', status: '', page: 1, pageSize: DEFAULT_PAGE_SIZE };
const summaryCards = [
    ['employeesAwaitingDeallocation', 'Employees Awaiting Deallocation', Users],
    ['outstandingLicenses', 'Outstanding Licenses', KeyRound],
    ['assignedLicenses', 'Assigned Licenses', BadgeCheck],
    ['pendingReservations', 'Pending Reservations', CalendarClock],
];
const assignmentDetails = [
    ['Vendor', 'vendorName'], ['Product', 'productName'], ['Subscription', 'subscriptionName'],
    ['License Type', 'licenseTypeName'], ['Allocation ID', 'id'], ['Allocation Date', 'allocationDate'],
];

function ExitAssignments({ employee, canRevoke, onClose, onView, onRevoke }) {
    const dialog = useRef(null);
    const heading = useId();
    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    return <dialog ref={dialog} className="admin-records-dialog license-allocation-dialog" aria-labelledby={heading}
        onCancel={event => { event.preventDefault(); onClose(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close outstanding licenses"
                onClick={onClose}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>Outstanding licenses for {employee.employeeName}</h2>
            {employee.totalOutstandingCount > employee.outstandingCount && <p>
                Showing {employee.outstandingCount} of {employee.totalOutstandingCount} outstanding licenses.
            </p>}
            <ul className="license-exit-assignments">
                {employee.allocations.map(item => <li key={item.id}>
                    <dl className="admin-records-details">
                        {assignmentDetails.map(([label, key]) => <div key={key}>
                            <dt>{label}</dt><dd>{displayedValue(item[key])}</dd>
                        </div>)}
                        <div><dt>Allocation Status</dt><dd>{statusLabel(item.status)}</dd></div>
                    </dl>
                    <div className="admin-records-actions">
                        <ActionIconButton icon={Eye} label="View" aria-haspopup="dialog"
                            aria-label={'View allocation ' + item.id} onClick={() => onView(item)}/>
                        {canRevoke && <ActionIconButton icon={Ban} label="Revoke" tone="danger" aria-haspopup="dialog"
                            aria-label={'Revoke allocation ' + item.id} onClick={() => onRevoke(item)}/>}
                    </div>
                </li>)}
            </ul>
        </div>
    </dialog>;
}

export function LicenseExitQueuePage() {
    const heading = useId();
    const statusId = useId();
    const search = useRef(null);
    const [input, setInput] = useState('');
    const [query, setQuery] = useState(initialQuery);
    const [result, setResult] = useState(null);
    const [modal, setModal] = useState(null);
    const [notice, setNotice] = useState('');
    const handleSessionError = useRecordSessionError();

    useEffect(() => {
        const controller = new AbortController();
        void licenseApi.listExitQueue(controller.signal, query).then(data => {
            if (!controller.signal.aborted) setResult({ query, data });
        }, error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ query, error: error.message || 'Could not load the Exit Queue.' });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, query]);
    useDataRefresh(reload);

    const loading = result?.query !== query;
    const data = loading ? null : result?.data;
    const error = !loading && result?.error;
    const canRevoke = data?.actions?.revoke === true;
    const items = data?.items ?? [];
    const visibleColumns = query.status ? filteredColumns : columns;
    const pagination = data ? {
        page: data.page, totalPages: Math.max(1, Math.ceil(data.total / data.pageSize)), totalRecords: data.total,
        firstRecord: data.total ? (data.page - 1) * data.pageSize + 1 : 0,
        lastRecord: Math.min(data.page * data.pageSize, data.total),
        setPage: page => setQuery(current => ({ ...current, page })),
    } : undefined;

    function reload() {
        setQuery(current => ({ ...current }));
    }

    function close() {
        setModal(null);
        const trigger = modal.trigger;
        requestAnimationFrame(() => (trigger?.isConnected ? trigger : search.current)?.focus({ preventScroll: true }));
    }

    function saved(result) {
        if (modal.mode === 'revokeAll') {
            const count = result.reclaimedCount;
            setNotice(count > 0 ? count + (count === 1 ? ' license reclaimed.' : ' licenses reclaimed.')
                : 'This employee has no outstanding licenses.');
        } else {
            setNotice('License reclaimed.');
        }
        close();
        reload();
    }

    return <>
        <dl className="admin-overview__metrics license-exit-summary" aria-label="Exit Queue summary" aria-busy={loading || undefined}>
            {summaryCards.map(([key, label, icon]) => <DashboardStatCard key={key} label={label} icon={icon} value={data?.summary[key]}/>)}
        </dl>
        <section className="admin-records-card" aria-labelledby={heading}>
            <header className="admin-records-header">
                <div><h2 id={heading}>License exit queue</h2>
                    <p>Reclaim outstanding licenses for employees with a recorded exit.</p></div>
            </header>
            <div className="admin-records-toolbar license-allocation-toolbar">
                <SearchBar subject="exited employees" input={input} inputRef={search} onInput={setInput}
                    onSubmit={event => { event.preventDefault(); setQuery(current => ({ ...current, q: input.trim(), page: 1 })); }}
                    maxLength={255} placeholder="Employee name, email or code"/>
                <div className="license-allocation-filter">
                    <label htmlFor={statusId}>Assignment status</label>
                    <select id={statusId} value={query.status} onChange={event =>
                        setQuery(current => ({ ...current, status: event.target.value, page: 1 }))}>
                        <option value="">All outstanding</option>
                        <option value="pending">Pending</option>
                        <option value="allocated">Allocated</option>
                    </select>
                </div>
                {(input || query.q || query.status) && <button type="button" className="admin-records-clear"
                    onClick={() => { setInput(''); setQuery(initialQuery); search.current?.focus(); }}>Clear search and filters</button>}
            </div>
            {notice && <p className="admin-records-save-status" role="status">{notice}</p>}
            {data && !canRevoke && <p className="license-action-notice">Reclaiming licenses requires revoke permission.</p>}
            <AdminDataTable headingId={heading} columns={visibleColumns} className="license-exit-table"
                loading={loading} serverPagination={pagination}>
                {items.map(item => <tr key={item.employeeId}>
                    {[item.employeeCode, item.employeeName, item.emailAddress, item.buhName, item.divisionName,
                        item.departmentName, item.exitDate, item.outstandingCount].map((value, index) =>
                        <td key={visibleColumns[index]}>{displayedValue(value)}</td>)}
                    <td><div className="admin-records-actions admin-records-nowrap-actions">
                        <ActionIconButton icon={Eye} label="View Details" aria-haspopup="dialog"
                            aria-label={'View outstanding licenses for ' + item.employeeName}
                            onClick={event => setModal({ mode: 'employee', item, trigger: event.currentTarget })}/>
                        {canRevoke && <ActionIconButton icon={CircleX} label="Revoke All" tone="danger" aria-haspopup="dialog"
                            aria-label={'Revoke all licenses for ' + item.employeeName}
                            onClick={event => setModal({ mode: 'revokeAll', item, trigger: event.currentTarget })}/>}
                    </div></td>
                </tr>)}
            </AdminDataTable>
            {error ? <div className="admin-records-empty">
                <p role="alert">{error}</p><button type="button" className="admin-records-button" onClick={reload}>Retry</button>
            </div> : !items.length && <div className="admin-records-empty" role="status">
                <p>{loading ? 'Loading the Exit Queue...' : query.q || query.status ? 'No exited employees match these filters.'
                    : 'No licenses await reclamation.'}</p>
                {data && !query.q && !query.status && <p>Employees appear here when a recorded exit has outstanding licenses.</p>}
            </div>}
            {modal?.mode === 'employee' && <ExitAssignments employee={modal.item} canRevoke={canRevoke} onClose={close}
                onView={item => setModal({ ...modal, item, mode: 'view' })}
                onRevoke={item => setModal({ ...modal, item, mode: 'revoke' })}/>}
            {modal?.mode === 'view' && <AllocationDetailDialog id={modal.item.id} onClose={close} handleSessionError={handleSessionError}/>}
            {['revoke', 'revokeAll'].includes(modal?.mode) && <AllocationActionDialog mode={modal.mode} item={modal.item}
                onClose={close} onSaved={saved} handleSessionError={handleSessionError}/>}
        </section>
    </>;
}
