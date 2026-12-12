import { X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef } from 'react';

function object(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function displayed(value) {
    if (value == null || value === '') return '—';
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    return String(value);
}

export function displayedDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date) + ' UTC';
}

export function AuditDetailsDialog({ entry, onClose }) {
    const dialog = useRef(null);
    const titleId = useId();
    const previous = object(entry?.previousValues);
    const next = object(entry?.newValues);
    const keys = useMemo(() => [...new Set([...Object.keys(previous), ...Object.keys(next)])].sort(), [previous, next]);

    useEffect(() => {
        if (entry && dialog.current && !dialog.current.open) dialog.current.showModal();
    }, [entry]);

    return <dialog ref={dialog} className="audit-dialog" aria-labelledby={titleId} onClose={onClose}
        onCancel={event => { event.preventDefault(); dialog.current?.close(); }}>
        <div className="audit-dialog__heading"><div><span>Audit event #{entry?.id}</span>
            <h2 id={titleId}>{entry?.module}: {entry?.action}</h2></div>
            <button className="admin-icon-button" type="button" aria-label="Close audit details" onClick={() => dialog.current?.close()}>
                <X size={19} aria-hidden="true"/></button></div>
        <dl className="audit-dialog__metadata">
            <div><dt>User</dt><dd>{entry?.userName || 'System / unavailable'}</dd></div>
            <div><dt>User ID</dt><dd>{entry?.userId ?? '—'}</dd></div>
            <div><dt>Timestamp</dt><dd>{displayedDate(entry?.occurredAt)}</dd></div>
            <div><dt>Record ID</dt><dd>{entry?.recordId ?? '—'}</dd></div>
            <div><dt>IP address</dt><dd>{entry?.ipAddress || 'Not recorded'}</dd></div>
            <div><dt>Remarks</dt><dd>{entry?.remarks || '—'}</dd></div>
        </dl>
        <section className="audit-comparison" aria-label="Previous and new values">
            <div className="audit-comparison__heading"><strong>Field</strong><strong>Previous value</strong><strong>New value</strong></div>
            {keys.length === 0 && <p>No value snapshot was recorded for this event.</p>}
            {keys.map(key => <div className="audit-comparison__row" key={key}>
                <strong>{key}</strong><pre>{displayed(previous[key])}</pre><pre>{displayed(next[key])}</pre>
            </div>)}
        </section>
        <div className="audit-dialog__footer"><button className="admin-records-button" type="button" onClick={() => dialog.current?.close()}>Close</button></div>
    </dialog>;
}
