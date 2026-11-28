import { AlertTriangle, Bell, CheckCheck, ExternalLink, Inbox, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { notificationsApi } from '../../api/notifications.api.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { useApiSessionError } from '../auth/useApiSessionError.js';
import { notificationDate, notificationTypeLabel, safeNotificationPath } from './notification-presentation.js';
import './notifications.css';

const columns = ['Notification', 'Type', 'Source', 'Timestamp', 'Status', 'Actions'];

function serverPagination(pagination, setPage) {
    const total = pagination?.total ?? 0;
    const page = pagination?.page ?? 1;
    const pageSize = pagination?.pageSize ?? 15;
    return {
        page, pageSize, totalPages: pagination?.totalPages ?? 1, totalRecords: total,
        firstRecord: total ? (page - 1) * pageSize + 1 : 0,
        lastRecord: Math.min(total, page * pageSize), setPage,
    };
}

export function NotificationsPage({ home }) {
    const headingId = useId();
    const statusId = useId();
    const handleSessionError = useApiSessionError();
    const [filters, setFilters] = useState({ status: 'all', type: '', page: 1 });
    const [attempt, setAttempt] = useState(0);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState({ status: 'loading', data: null, error: '' });

    useEffect(() => {
        const controller = new AbortController();
        setResult(current => ({ ...current, status: 'loading', error: '' }));
        const params = { status: filters.status, page: filters.page, pageSize: 15 };
        if (filters.type) params.type = filters.type;
        void notificationsApi.list(params, controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ status: 'ready', data, error: '' });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult(current => ({ ...current, status: 'error', error: error.message }));
            }
        });
        return () => controller.abort();
    }, [attempt, filters, handleSessionError]);

    function selectFilter(key, value) {
        setFilters(current => ({ ...current, [key]: value, page: 1 }));
    }

    function notifyChanged() {
        window.dispatchEvent(new Event('notification-inbox-changed'));
    }

    async function markRead(item) {
        if (item.readAt || busy) return;
        setBusy(true);
        try {
            await notificationsApi.markRead(item.id);
            notifyChanged();
            setAttempt(value => value + 1);
        } catch (error) {
            if (!handleSessionError(error)) setResult(current => ({ ...current, error: error.message }));
        } finally {
            setBusy(false);
        }
    }

    async function markAllRead() {
        if (!result.data?.unreadCount || busy) return;
        setBusy(true);
        try {
            await notificationsApi.markAllRead();
            notifyChanged();
            setAttempt(value => value + 1);
        } catch (error) {
            if (!handleSessionError(error)) setResult(current => ({ ...current, error: error.message }));
        } finally {
            setBusy(false);
        }
    }

    const data = result.data;
    const pagination = useMemo(() => serverPagination(data?.pagination,
        page => setFilters(current => ({ ...current, page }))), [data?.pagination]);
    const items = data?.items ?? [];
    const empty = result.status !== 'loading' && !items.length;

    return <section className="notification-page admin-records-card" aria-labelledby={headingId}>
        <div className="admin-records-header notification-page__header">
            <div><h2 id={headingId}>Notification inbox</h2>
                <p>Review reminders and operational events delivered to your account.</p></div>
            <button className="admin-records-button" type="button" onClick={markAllRead}
                disabled={busy || !data?.unreadCount}>
                <CheckCheck size={17} aria-hidden="true"/> Mark all as read
            </button>
        </div>
        <div className="notification-page__summary" aria-live="polite">
            <span><Bell size={16} aria-hidden="true"/>{data?.unreadCount ?? 0} unread</span>
            <span>{data?.pagination?.total ?? 0} matching notifications</span>
        </div>
        {home === '/dashboard/admin' && data?.configuration?.missing?.length > 0 &&
            <aside className="notification-page__configuration" aria-labelledby={statusId + '-configuration'}>
                <AlertTriangle size={20} aria-hidden="true"/>
                <div><strong id={statusId + '-configuration'}>Notification policy configuration required</strong>
                    <ul>{data.configuration.missing.map(item => <li key={item.key}>{item.message}</li>)}</ul>
                    <Link to={home + '/administration/settings#notification-policy'}>Open notification policy settings</Link>
                </div>
            </aside>}
        <div className="notification-page__filters" aria-label="Notification filters">
            <label>Status<select value={filters.status} onChange={event => selectFilter('status', event.target.value)}>
                <option value="all">All notifications</option><option value="unread">Unread</option><option value="read">Read</option>
            </select></label>
            <label>Notification type<select value={filters.type} onChange={event => selectFilter('type', event.target.value)}>
                <option value="">All types</option>
                {(data?.availableTypes ?? []).map(type => <option key={type} value={type}>{notificationTypeLabel(type)}</option>)}
            </select></label>
            {(filters.status !== 'all' || filters.type) && <button className="admin-records-clear" type="button"
                onClick={() => setFilters({ status: 'all', type: '', page: 1 })}>Clear filters</button>}
        </div>
        {result.error && <div className="notification-page__error" role="alert"><p>{result.error}</p>
            <button className="admin-records-button" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
        <AdminDataTable headingId={headingId} columns={columns} loading={result.status === 'loading'}
            descriptionId={empty ? statusId : undefined} serverPagination={pagination}
            className="notification-page__table" regionLabel="Notification inbox table">
            {items.map(item => {
                const path = safeNotificationPath(item.navigationPath, home);
                return <tr key={item.id} className={item.readAt ? '' : 'notification-page__unread'}>
                    <td><strong>{item.title}</strong><span>{item.message}</span></td>
                    <td><span className={'notification-type notification-type--' + item.type}>{notificationTypeLabel(item.type)}</span></td>
                    <td>{item.sourceModule || '—'}{item.sourceRecordId != null && <small> #{item.sourceRecordId}</small>}</td>
                    <td><time dateTime={item.createdAt}>{notificationDate(item.createdAt)}</time></td>
                    <td><span className="admin-records-status-badge">{item.readAt ? 'Read' : 'Unread'}</span></td>
                    <td><div className="admin-records-actions admin-records-nowrap-actions">
                        {!item.readAt && <button className="admin-records-button" type="button" disabled={busy} onClick={() => markRead(item)}>Mark read</button>}
                        {path && <Link className="admin-records-button" to={path} onClick={() => void markRead(item)}>
                            <ExternalLink size={14} aria-hidden="true"/> Open</Link>}
                    </div></td>
                </tr>;
            })}
        </AdminDataTable>
        {result.status === 'loading' && !items.length && <div id={statusId} className="admin-records-empty" role="status">
            <span className="admin-records-empty-icon"><LoaderCircle className="notification-spinner" size={25}/></span>
            <p className="admin-records-empty-title">Loading notifications…</p></div>}
        {empty && <div id={statusId} className="admin-records-empty" role="status">
            <span className="admin-records-empty-icon"><Inbox size={25}/></span>
            <p className="admin-records-empty-title">No notifications match the selected filters.</p></div>}
    </section>;
}
