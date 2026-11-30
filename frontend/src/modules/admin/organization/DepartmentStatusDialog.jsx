import { useId, useLayoutEffect, useRef, useState } from 'react';
import { organizationApi } from '../../../api/organization.api.js';

export function DepartmentStatusDialog({ record, onClose, onSaved, handleSessionError }) {
    const titleId = useId();
    const dialog = useRef(null);
    const pending = useRef(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const deactivating = record.status === 'active';
    const action = deactivating ? 'Deactivate' : 'Activate';

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        if (!pending.current) onClose();
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current) return;
        const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
        if (deactivating && !reason) {
            setError('Enter a reason for deactivating this department.');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            await organizationApi.updateDepartmentStatus(record.id, {
                status: deactivating ? 'inactive' : 'active', ...(reason && { reason }),
            });
            onSaved(deactivating ? 'Department deactivated.' : 'Department activated.');
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not change department status.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialog} className="admin-records-dialog" aria-labelledby={titleId}
        aria-busy={saving} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <form className="organization-form" onSubmit={submit}>
                <h2 id={titleId}>{action} department</h2>
                <p>{record.departmentName}</p>
                <label className="organization-field">Reason {deactivating ? '' : '(optional)'}
                    <textarea name="reason" required={deactivating} maxLength={255} disabled={saving}/>
                </label>
                {error && <p className="organization-form-error" role="alert">{error}</p>}
                <div className="admin-records-actions">
                    <button type="submit" className="admin-records-button admin-records-primary" disabled={saving}>
                        {saving ? 'Saving...' : action}
                    </button>
                    <button type="button" className="admin-records-button" onClick={close} disabled={saving}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
