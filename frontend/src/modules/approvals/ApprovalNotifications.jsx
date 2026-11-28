import { Bell } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { approvalsApi } from '../../api/approvals.api.js';
import { approvalDate } from './approval-presentation.js';

export function ApprovalNotifications({ refresh, onOpenRequest, handleSessionError }) {
    const panelId = useId();
    const [open, setOpen] = useState(false);
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [marking, setMarking] = useState(null);
    const [error, setError] = useState('');
    const pending = useRef(false);
    const data = result?.refresh === refresh && result?.attempt === attempt ? result : null;

    useEffect(() => {
        const controller = new AbortController();
        void approvalsApi.notifications(controller.signal).then(notifications => {
            if (!Array.isArray(notifications?.items)) throw new Error('The API did not return approval notifications.');
            if (!controller.signal.aborted) setResult({ refresh, attempt, notifications });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ refresh, attempt, error });
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, refresh]);

    async function read(item, view) {
        if (pending.current) return;
        if (item.readAt) {
            if (view) onOpenRequest(item.requestId);
            return;
        }
        pending.current = true;
        setMarking(item.id);
        setError('');
        try {
            await approvalsApi.markRead(item.id);
            setAttempt(value => value + 1);
            if (view) onOpenRequest(item.requestId);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message);
        } finally {
            pending.current = false;
            setMarking(null);
        }
    }

    const items = data?.notifications?.items;
    const unread = data?.notifications?.unreadCount ?? 0;
    return <div className="approval-notifications">
        <button type="button" className="admin-records-button" onClick={() => setOpen(value => !value)}
            aria-expanded={open} aria-controls={open ? panelId : undefined}>
            <Bell size={16} aria-hidden="true"/> Notifications{unread > 0 ? ' (' + unread + ' unread)' : ''}
        </button>
        {open && <section id={panelId} className="approval-notification-panel" aria-label="Approval notifications">
            <h3>Approval notifications</h3>
            {!data && <p role="status">Loading notifications…</p>}
            {data?.error && <div role="alert" className="subscription-form-error">
                <p>{data.error.message}</p>
                <button type="button" className="admin-records-button" onClick={() => setAttempt(value => value + 1)}>Retry</button>
            </div>}
            {error && <p role="alert" className="subscription-form-error">{error}</p>}
            {items?.length === 0 && <p>No notifications yet.</p>}
            {items?.length > 0 && <ul>
                {items.map(item => <li key={item.id}>
                    <p>{item.message}</p>
                    {item.remarks && <p className="approval-remarks">{item.remarks}</p>}
                    <p>{approvalDate(item.createdAt)} UTC{!item.readAt && ' · Unread'}</p>
                    <div className="admin-records-actions">
                        <button type="button" className="admin-records-button" disabled={marking != null}
                            onClick={() => read(item, true)}>Open request #{item.requestId}</button>
                        {!item.readAt && <button type="button" className="admin-records-button" disabled={marking != null}
                            onClick={() => read(item, false)}>Mark read</button>}
                    </div>
                </li>)}
            </ul>}
        </section>}
    </div>;
}
