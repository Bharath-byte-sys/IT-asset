import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { employeesApi } from '../../../api/employees.api.js';

export function EmployeeStatusDialog({ employee, deactivate, onClose, onSaved, handleSessionError }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const heading = useId();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const action = deactivate ? 'Deactivate' : 'Activate';

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);

    function close() {
        if (!pending.current) onClose();
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current) return;
        const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
        if (deactivate && !reason) {
            setError('Enter the deactivation reason.');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            if (deactivate) await employeesApi.deactivate(employee.id, reason);
            else await employeesApi.activate(employee.id);
            onSaved(deactivate ? 'Employee deactivated.' : 'Employee activated.');
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not update the employee status.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog className="admin-records-dialog" ref={dialogRef} aria-labelledby={heading} aria-busy={saving || undefined}
        onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close employee status"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <form className="organization-form" onSubmit={submit}>
                <h2 id={heading}>{action} employee</h2>
                <p>{employee.fullName}</p>
                {deactivate && <label className="organization-field">Deactivation reason
                    <textarea name="reason" required maxLength={400} rows={3} disabled={saving}/>
                </label>}
                {error && <p className="organization-form-error" role="alert">{error}</p>}
                <div className="admin-records-actions">
                    <button className="admin-records-button admin-records-primary" type="submit" disabled={saving}>
                        {saving ? 'Saving...' : action}
                    </button>
                    <button className="admin-records-button" type="button" onClick={close} disabled={saving}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
