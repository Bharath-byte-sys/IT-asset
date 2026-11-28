import { Bell, CheckCheck, ExternalLink, LoaderCircle, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { notificationsApi } from '../../api/notifications.api.js';
import { useApiSessionError } from '../auth/useApiSessionError.js';
import { notificationDate, notificationTypeLabel, safeNotificationPath } from './notification-presentation.js';
import './notifications.css';

export function NotificationBell({ home }) {
    const handleSessionError = useApiSessionError();
    const panelId = useId();
    const container = useRef(null);
    const trigger = useRef(null);
    const location = useLocation();
    const [open, setOpen] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState({ status: 'loading', items: [], unreadCount: 0 });
    const [busy, setBusy] = useState(false);

    const load = useCallback((signal) => {
        setResult(current => ({ ...current, status: 'loading', error: '' }));
        void notificationsApi.list({ status: 'all', page: 1, pageSize: 5 }, signal).then(data => {
            if (!signal.aborted) setResult({ status: 'ready', ...data });
        }).catch(error => {
            if (!signal.aborted && !handleSessionError(error)) {
                setResult(current => ({ ...current, status: 'error', error: error.message }));
            }
        });
    }, [handleSessionError]);

    useEffect(() => {
        const controller = new AbortController();
        load(controller.signal);
        return () => controller.abort();
    }, [attempt, load, location.pathname]);

    useEffect(() => {
        function dismiss(event) {
            if (open && event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
        }
        function refresh() { setAttempt(value => value + 1); }
        document.addEventListener('pointerdown', dismiss);
        window.addEventListener('notification-inbox-changed', refresh);
        return () => {
            document.removeEventListener('pointerdown', dismiss);
            window.removeEventListener('notification-inbox-changed', refresh);
        };
    }, [open]);

    async function markRead(item) {
        if (item.readAt || busy) return;
        setBusy(true);
        try {
            await notificationsApi.markRead(item.id);
            setResult(current => ({
                ...current,
                unreadCount: Math.max(0, current.unreadCount - 1),
                items: current.items.map(value => value.id === item.id ? { ...value, readAt: new Date().toISOString() } : value),
            }));
        } catch (error) {
            if (!handleSessionError(error)) setResult(current => ({ ...current, error: error.message }));
        } finally {
            setBusy(false);
        }
    }

    async function markAllRead() {
        if (!result.unreadCount || busy) return;
        setBusy(true);
        try {
            await notificationsApi.markAllRead();
            const readAt = new Date().toISOString();
            setResult(current => ({ ...current, unreadCount: 0,
                items: current.items.map(item => ({ ...item, readAt: item.readAt ?? readAt })) }));
        } catch (error) {
            if (!handleSessionError(error)) setResult(current => ({ ...current, error: error.message }));
        } finally {
            setBusy(false);
        }
    }

    const unreadLabel = result.unreadCount === 1 ? '1 unread notification' : result.unreadCount + ' unread notifications';
    return <div className="notification-bell" ref={container} onKeyDown={event => {
        if (event.key === 'Escape' && open) {
            event.preventDefault();
            setOpen(false);
            trigger.current?.focus();
        }
    }}>
        <button ref={trigger} className="admin-icon-button notification-bell__trigger" type="button"
            aria-label={'Notifications, ' + unreadLabel} aria-expanded={open} aria-controls={open ? panelId : undefined}
            onClick={() => setOpen(value => !value)}>
            <Bell size={20} aria-hidden="true"/>
            {result.unreadCount > 0 && <span className="notification-bell__badge" aria-hidden="true">
                {result.unreadCount > 99 ? '99+' : result.unreadCount}
            </span>}
        </button>
        {open && <section id={panelId} className="notification-bell__panel" aria-label="Recent notifications">
            <div className="notification-bell__heading">
                <div><strong>Notifications</strong><span>{unreadLabel}</span></div>
                <button className="notification-icon-action" type="button" aria-label="Close notifications" onClick={() => setOpen(false)}>
                    <X size={18} aria-hidden="true"/>
                </button>
            </div>
            {result.unreadCount > 0 && <button className="notification-mark-all" type="button" disabled={busy} onClick={markAllRead}>
                <CheckCheck size={16} aria-hidden="true"/> Mark all as read
            </button>}
            {result.status === 'loading' && <p className="notification-bell__status" role="status"><LoaderCircle className="notification-spinner" size={18}/> Loading notifications…</p>}
            {result.error && <div className="notification-bell__error" role="alert"><p>{result.error}</p>
                <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
            {result.status === 'ready' && result.items.length === 0 && <p className="notification-bell__status">No notifications yet.</p>}
            {result.items.length > 0 && <ul className="notification-list">
                {result.items.map(item => {
                    const path = safeNotificationPath(item.navigationPath, home);
                    return <li key={item.id} className={item.readAt ? '' : 'notification-list__item--unread'}>
                        <div className="notification-list__meta">
                            <span>{notificationTypeLabel(item.type)}</span><time dateTime={item.createdAt}>{notificationDate(item.createdAt)}</time>
                        </div>
                        <strong>{item.title}</strong><p>{item.message}</p>
                        <div className="notification-list__actions">
                            {!item.readAt && <button type="button" disabled={busy} onClick={() => markRead(item)}>Mark read</button>}
                            {path && <Link to={path} onClick={() => { void markRead(item); setOpen(false); }}>
                                Open <ExternalLink size={13} aria-hidden="true"/>
                            </Link>}
                        </div>
                    </li>;
                })}
            </ul>}
            <Link className="notification-view-all" to={home + '/notifications'} onClick={() => setOpen(false)}>View all notifications</Link>
        </section>}
    </div>;
}
