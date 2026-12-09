import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { organizationApi } from '../../../api/organization.api.js';

export function MarkEmployeeExitedDialog({ employee, onClose, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const pending = useRef(false);
    const heading = useId();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const today = new Date().toISOString().slice(0, 10);

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        if (!pending.current) onClose();
    }

    async function save(event) {
        event.preventDefault();
        if (pending.current) return;
        const fields = new FormData(event.currentTarget);
        const exitDate = String(fields.get('exitDate') ?? '');
        const remarks = String(fields.get('remarks') ?? '').trim();
        if (!exitDate || exitDate > today || !remarks) {
            setError('Enter an exit date on or before today and provide remarks.');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            const item = await organizationApi.markEmployeeExited(employee.id, { exitDate, remarks });
            onSaved(item);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not record the employee exit.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog className="admin-records-dialog license-allocation-dialog" ref={dialog} aria-labelledby={heading}
        aria-busy={saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close employee exit"
                onClick={close} disabled={saving}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>Mark Exited</h2>
            <p>{employee.fullName}</p>
            <p>Resolve outstanding physical assets in <Link to="/dashboard/admin/physical-assets/clearance">Employee Exit Clearance</Link> before confirming exit.</p>
            <p>Outstanding license allocations are flagged for deallocation in the Exit Queue.</p>
            <form className="license-action-form" onSubmit={save}>
                <fieldset disabled={saving}>
                    <label>Exit date<input type="date" name="exitDate" max={today} required/></label>
                    <label>Remarks<textarea name="remarks" rows={3} maxLength={400} required/></label>
                </fieldset>
                {error && <p className="license-action-error" role="alert">{error}</p>}
                <div className="admin-records-actions">
                    <button type="submit" className="admin-records-button admin-records-primary" disabled={saving}>
                        {saving ? 'Recording exit...' : 'Confirm exit'}
                    </button>
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
