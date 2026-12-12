import { Download, Eye, FileClock, LoaderCircle, Search, X } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { auditApi } from '../../../api/audit.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { useApiSessionError } from '../../auth/useApiSessionError.js';
import { AuditDetailsDialog } from './AuditDetailsDialog.jsx';
import './audit-logs.css';

const columns = ['Audit ID', 'User', 'Module', 'Action', 'Record ID', 'Timestamp', 'Remarks', 'Actions'];
const initialFilters = { input: '', q: '', from: '', to: '', userId: '', module: '', action: '', sort: 'occurredAt', direction: 'desc', page: 1 };

function displayedDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date) + ' UTC';
}

function serverPagination(pagination, setPage) {
    const total = pagination?.total ?? 0;
    const page = pagination?.page ?? 1;
    const pageSize = pagination?.pageSize ?? 15;
    return { page, pageSize, totalPages: pagination?.totalPages ?? 1, totalRecords: total,
        firstRecord: total ? (page - 1) * pageSize + 1 : 0, lastRecord: Math.min(total, page * pageSize), setPage };
}

function query(filters, { paginate = true } = {}) {
    const params = {
        q: filters.q, from: filters.from, to: filters.to, userId: filters.userId,
        module: filters.module, action: filters.action, sort: filters.sort,
        direction: filters.direction,
    };
    if (paginate) Object.assign(params, { page: filters.page, pageSize: 15 });
    return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null));
}

export function AuditLogsPage() {
    const headingId = useId();
    const statusId = useId();
    const searchRef = useRef(null);
    const handleSessionError = useApiSessionError();
    const [filters, setFilters] = useState(initialFilters);
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState({ status: 'loading', data: null, error: '' });
    const [selected, setSelected] = useState(null);
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        setResult(current => ({ ...current, status: 'loading', error: '' }));
        void auditApi.list(query(filters), controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ status: 'ready', data, error: '' });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult(current => ({ ...current, status: 'error', error: error.message }));
            }
        });
        return () => controller.abort();
    }, [attempt, filters.q, filters.from, filters.to, filters.userId, filters.module, filters.action, filters.sort, filters.direction, filters.page, handleSessionError]);
    useDataRefresh(() => setAttempt(value => value + 1));

    function setFilter(key, value) {
        setFilters(current => ({ ...current, [key]: value, page: 1 }));
    }

    function search(event) {
        event.preventDefault();
        setFilters(current => ({ ...current, q: current.input.trim(), page: 1 }));
    }

    function clear() {
        setFilters(initialFilters);
        searchRef.current?.focus();
    }

    async function exportExcel() {
        if (exporting) return;
        setExporting(true);
        try {
            const { blob, filename } = await auditApi.export(query(filters, { paginate: false }));
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url; anchor.download = filename; anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 0);
        } catch (error) {
            if (!handleSessionError(error)) setResult(current => ({ ...current, error: error.message }));
        } finally {
            setExporting(false);
        }
    }

    const data = result.data;
    const entries = data?.items ?? [];
    const pagination = useMemo(() => serverPagination(data?.pagination,
        page => setFilters(current => ({ ...current, page }))), [data?.pagination]);
    const hasFilters = filters.q || filters.from || filters.to || filters.userId || filters.module || filters.action;

    return <section className="audit-page admin-records-card" aria-labelledby={headingId}>
        <div className="admin-records-header"><div><h2 id={headingId}>Centralized audit log</h2>
            <p>Read-only history of important application changes. Specialized module history remains unchanged.</p></div>
            <button className="admin-records-button admin-records-primary" type="button" disabled={exporting}
                onClick={exportExcel}><Download size={17} aria-hidden="true"/>{exporting ? 'Exporting…' : 'Export Excel'}</button>
        </div>
        <form className="audit-page__filters" role="search" onSubmit={search}>
            <label className="audit-page__search">Search audit logs<div><input ref={searchRef} type="search" value={filters.input}
                placeholder="User, module, action, record or remarks" onChange={event => setFilters(current => ({ ...current, input: event.target.value }))}/>
                <button className="admin-records-button" type="submit"><Search size={16} aria-hidden="true"/> Search</button></div></label>
            <label>From date<input aria-label="From date" type="date" value={filters.from} onChange={event => setFilter('from', event.target.value)}/></label>
            <label>To date<input aria-label="To date" type="date" value={filters.to} min={filters.from || undefined} onChange={event => setFilter('to', event.target.value)}/></label>
            <label>User<select aria-label="User" value={filters.userId} onChange={event => setFilter('userId', event.target.value)}>
                <option value="">All users</option>{(data?.filterOptions.users ?? []).map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select></label>
            <label>Module<select aria-label="Module" value={filters.module} onChange={event => setFilter('module', event.target.value)}>
                <option value="">All modules</option>{(data?.filterOptions.modules ?? []).map(module => <option key={module}>{module}</option>)}</select></label>
            <label>Action<select aria-label="Action" value={filters.action} onChange={event => setFilter('action', event.target.value)}>
                <option value="">All actions</option>{(data?.filterOptions.actions ?? []).map(action => <option key={action}>{action}</option>)}</select></label>
            <label>Sort by<select aria-label="Sort by" value={filters.sort} onChange={event => setFilter('sort', event.target.value)}>
                <option value="occurredAt">Timestamp</option><option value="id">Audit ID</option><option value="userName">User</option>
                <option value="module">Module</option><option value="action">Action</option><option value="recordId">Record ID</option></select></label>
            <label>Direction<select aria-label="Direction" value={filters.direction} onChange={event => setFilter('direction', event.target.value)}>
                <option value="desc">Newest / descending</option><option value="asc">Oldest / ascending</option></select></label>
            {hasFilters && <button className="admin-records-clear" type="button" onClick={clear}><X size={15} aria-hidden="true"/> Clear filters</button>}
        </form>
        {result.error && <div className="audit-page__error" role="alert"><p>{result.error}</p>
            <button className="admin-records-button" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
        <AdminDataTable headingId={headingId} columns={columns} loading={result.status === 'loading'}
            descriptionId={!entries.length ? statusId : undefined} serverPagination={pagination} regionLabel="Audit logs table">
            {entries.map(entry => <tr key={entry.id}>
                <td><code>{entry.id}</code></td><td>{entry.userName || 'System / unavailable'}</td>
                <td><span className="audit-page__tag">{entry.module}</span></td><td>{entry.action}</td>
                <td>{entry.recordId ?? '—'}</td><td><time dateTime={entry.occurredAt}>{displayedDate(entry.occurredAt)}</time></td>
                <td className="audit-page__remarks">{entry.remarks || '—'}</td>
                <td><ActionIconButton icon={Eye} label="View Details" aria-haspopup="dialog"
                    aria-label={'View audit event ' + entry.id} onClick={() => setSelected(entry)}/></td>
            </tr>)}
        </AdminDataTable>
        {!entries.length && <div id={statusId} className="admin-records-empty" role="status">
            <span className="admin-records-empty-icon">{result.status === 'loading'
                ? <LoaderCircle className="audit-spinner" size={25}/> : <FileClock size={25}/>}</span>
            <p className="admin-records-empty-title">{result.status === 'loading' ? 'Loading audit logs…'
                : hasFilters ? 'No audit events match the selected filters.' : 'No centralized audit events have been recorded.'}</p></div>}
        {selected && <AuditDetailsDialog entry={selected} onClose={() => setSelected(null)}/>} 
    </section>;
}
