import { useId, useLayoutEffect, useRef, useState } from 'react';
import { organizationApi } from '../../../api/organization.api.js';

// Departments and Divisions share one activate/deactivate flow (PRD §5.9: deactivate instead of delete).
const kinds = {
    departments: { noun: 'department', nameKey: 'departmentName', save: organizationApi.updateDepartmentStatus },
    divisions: { noun: 'division', nameKey: 'divisionName', save: organizationApi.updateDivisionStatus },
};

export function DepartmentStatusDialog({ page = 'departments', record, onClose, onSaved, handleSessionError }) {
    const titleId = useId();
    const dialog = useRef(null);
    const pending = useRef(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const { noun, nameKey, save } = kinds[page];
    const Noun = noun[0].toUpperCase() + noun.slice(1);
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
            setError('Enter a reason for deactivating this ' + noun + '.');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            await save(record.id, { status: deactivating ? 'inactive' : 'active', ...(reason && { reason }) });
            onSaved(Noun + (deactivating ? ' deactivated.' : ' activated.'));
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not change ' + noun + ' status.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialog} className="admin-records-dialog" aria-labelledby={titleId}
        aria-busy={saving} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <form className="organization-form" onSubmit={submit}>
                <h2 id={titleId}>{action} {noun}</h2>
                <p>{record[nameKey]}</p>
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
