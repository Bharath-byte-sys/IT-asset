import { Check, CircleSlash, Clock3, ClipboardList, CornerDownLeft, Eye, Settings, X } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { approvalsApi } from '../../api/approvals.api.js';
import { useDataRefresh } from '../../api/data-changes.js';
import { DEFAULT_PAGE_SIZE } from '../../components/common/usePagination.js';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { SearchBar, useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { ApprovalDetailsDialog } from './ApprovalDetailsDialog.jsx';
import { ApprovalNotifications } from './ApprovalNotifications.jsx';
import { ApprovalPolicy } from './ApprovalPolicy.jsx';
import { approvalDate, approvalRequestId, approvalStatuses, approvalText, approvalTypes } from './approval-presentation.js';
import './approvals.css';

const countCards = [
    ['total', 'Total Requests', ClipboardList], ['pending', 'Pending Requests', Clock3],
    ['approved', 'Approved Requests', Check], ['rejected', 'Rejected Requests', X],
    ['returned', 'Returned Requests', CornerDownLeft], ['withdrawn', 'Withdrawn Requests', CircleSlash],
];
const columns = [
    ['id', 'Request ID'], ['requestType', 'Request Type'], ['subscriptionName', 'Subscription Name'],
    ['vendorName', 'Vendor'], ['productName', 'Product'], ['requesterName', 'Requested By'],
    ['buhName', 'BUH'], ['divisionName', 'Division'], ['departmentName', 'Department'],
    ['requestedAmount', 'Requested Amount'], ['currency', 'Currency'], ['submittedAt', 'Submitted Date (UTC)'], ['status', 'Status'],
    ['subscriptionId', 'Subscription ID'],
];
const tableColumns = [...columns.map(([, label]) => label), 'Actions'];
const initialQuery = { page: 1, pageSize: DEFAULT_PAGE_SIZE, sort: 'submittedAt', direction: 'desc' };

function cellValue(item, field) {
    if (field === 'id' || field === 'subscriptionId') return item[field] == null ? approvalText(null) : '#' + item[field];
    if (field === 'requestType') return item.amendment ? 'Contract amendment' : approvalTypes[item.requestType] ?? approvalText(item.requestType);
    if (field === 'status') {
        return <span className="admin-records-status-badge" data-status={item.status}>{approvalStatuses[item.status]}</span>;
    }
    if (field === 'submittedAt') return approvalDate(item.submittedAt);
    if (field === 'subscriptionName' && item.isSample) return approvalText(item.subscriptionName);
    return approvalText(item[field]);
}

function Filters({ query, setQuery, statusChanges }) {
    const [input, setInput] = useState('');
    const searchRef = useRef(null);
    function update(changes) {
        setQuery(previous => ({ ...previous, ...changes, page: 1 }));
    }
    return <div className="admin-records-toolbar approval-filters">
        <SearchBar subject="approval requests" input={input} inputRef={searchRef} onInput={setInput} placeholder="Name, Subscription #42, Request #42"
            onSubmit={event => {
                event.preventDefault();
                update({ q: input.trim() || undefined });
            }}/>
        <label>Status
            <select value={query.status ?? ''} onChange={event => update({ status: event.target.value || undefined })}>
                <option value="">All statuses</option>
                {Object.entries(approvalStatuses).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
        </label>
        <label>Request type
            <select value={query.requestType ?? ''} onChange={event => update({ requestType: event.target.value || undefined })}>
                <option value="">All request types</option>
                {Object.entries(approvalTypes).filter(([key]) => key !== 'status_change' || statusChanges).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
        </label>
        <label>Sort by
            <select value={query.sort} onChange={event => update({ sort: event.target.value })}>
                {columns.filter(([key]) => key !== 'subscriptionId').map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
        </label>
        <label>Sort direction
            <select value={query.direction} onChange={event => update({ direction: event.target.value })}>
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
            </select>
        </label>
        {(input || query.q || query.status || query.requestType || query.sort !== initialQuery.sort ||
            query.direction !== initialQuery.direction) && <button className="admin-records-clear" type="button" onClick={() => {
            setInput('');
            setQuery(initialQuery);
            searchRef.current?.focus();
        }}>Clear search and filters</button>}
    </div>;
}

export function ApprovalRequestsPage({ workspace }) {
    const heading = useId();
    const [query, setQuery] = useState(initialQuery);
    const [revision, setRevision] = useState(0);
    const [response, setResponse] = useState(null);
    const [settings, setSettings] = useState(false);
    const [params, setParams] = useSearchParams();
    const trigger = useRef(null);
    const handleSessionError = useRecordSessionError();
    const requestId = approvalRequestId(params.get('requestId'));
    const current = response?.query === query && response?.revision === revision ? response : null;
    const data = current?.data;
    const canConfigure = response?.data?.actions?.configure === true;
    const statusChanges = response?.data?.actions?.statusChange === true;

    useEffect(() => {
        const controller = new AbortController();
        void approvalsApi.list(query, controller.signal).then(data => {
            if (!controller.signal.aborted) setResponse({ query, revision, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResponse({ query, revision, error });
        });
        return () => controller.abort();
    }, [handleSessionError, query, revision]);
    useDataRefresh(refresh);

    function openRequest(id, button) {
        trigger.current = button ?? null;
        const next = new URLSearchParams(params);
        next.set('requestId', String(id));
        setParams(next);
    }

    function closeRequest() {
        const next = new URLSearchParams(params);
        next.delete('requestId');
        setParams(next, { replace: true });
        requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    }

    function refresh() {
        setRevision(value => value + 1);
    }

    const pagination = data?.pagination;
    const offset = pagination ? (pagination.page - 1) * pagination.pageSize : 0;
    const pageControls = pagination ? {
        page: pagination.page, totalPages: pagination.totalPages, totalRecords: pagination.total,
        firstRecord: data.items.length ? offset + 1 : 0, lastRecord: offset + data.items.length,
        setPage: page => setQuery(previous => ({ ...previous, page })),
    } : null;

    return <div className="approval-page">
        <dl className="admin-overview__metrics approval-metrics" aria-label="Approval request totals">
            {countCards.map(([key, label, icon]) => <DashboardStatCard key={key} label={label} icon={icon}
                value={data?.summary[key]}/>)}
        </dl>
        <section className="admin-records-card" aria-labelledby={heading}>
            <div className="admin-records-header">
                <div>
                    <h2 id={heading}>Requests</h2>
                    <p>{workspace === 'manager' ? 'Track your approval requests.' : 'Review approval requests.'}</p>
                </div>
                <div className="admin-records-actions approval-header-actions">
                    {canConfigure && <button type="button" className="admin-records-button" aria-expanded={settings}
                        onClick={() => setSettings(value => !value)}><Settings size={16} aria-hidden="true"/> Configure policy</button>}
                    <ApprovalNotifications refresh={revision} onOpenRequest={openRequest} handleSessionError={handleSessionError}/>
                </div>
            </div>
            {data?.policyConfigured === false && <p className="approval-policy-notice">
                Approval policy is awaiting configuration. IT Managers can continue to save drafts.
            </p>}
            <Filters query={query} setQuery={setQuery} statusChanges={statusChanges}/>
            <AdminDataTable headingId={heading} regionLabel="Approval Requests table" columns={tableColumns}
                loading={!current} serverPagination={pageControls} className="admin-records-table approval-table">
                {data?.items.map(item => <tr key={item.id}>
                    {columns.map(([field]) => <td key={field}>{cellValue(item, field)}</td>)}
                    <td><ActionIconButton icon={Eye} label="View" aria-haspopup="dialog"
                        aria-label={'View request #' + item.id} onClick={event => openRequest(item.id, event.currentTarget)}/></td>
                </tr>)}
            </AdminDataTable>
            {!current && <div className="admin-records-empty"><p role="status">Loading approval requests…</p></div>}
            {current?.error && <div className="admin-records-empty">
                <p role="alert">{current.error.message}</p>
                <button type="button" className="admin-records-button" onClick={refresh}>Retry</button>
            </div>}
            {data?.items.length === 0 && <div className="admin-records-empty"><p role="status">
                {query.q || query.status || query.requestType ? 'No requests match your filters.' : 'No approval requests found.'}
            </p></div>}
        </section>
        {settings && canConfigure && <ApprovalPolicy onChange={refresh} handleSessionError={handleSessionError}/>}
        {requestId && <ApprovalDetailsDialog key={requestId} requestId={requestId} onClose={closeRequest}
            onDecision={refresh} handleSessionError={handleSessionError}/>}
    </div>;
}
