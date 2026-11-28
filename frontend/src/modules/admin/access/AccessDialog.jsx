import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';

export function AccessDialog({ title, busy, onClose, children }) {
    const dialog = useRef(null);
    const heading = useId();
    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);
    return <dialog ref={dialog} className="admin-records-dialog user-access-dialog" aria-labelledby={heading}
        aria-busy={busy || undefined} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close dialog"
                disabled={busy} onClick={onClose}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>{title}</h2>
            {children}
        </div>
    </dialog>;
}

export function AccessReason({ value, onChange }) {
    return <label className="admin-tools__field">Reason (optional)
        <textarea maxLength={255} rows={2} value={value} onChange={event => onChange(event.target.value)}/>
    </label>;
}
