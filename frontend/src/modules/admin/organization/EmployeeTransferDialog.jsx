import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { organizationApi } from '../../../api/organization.api.js';
import { useEmployeeOrganizationHistory } from './EmployeeOrganizationHistory.jsx';
import { buhLabel } from './organizationPages.js';

const emptyTransfer = { departmentId: '', effectiveDate: null, reason: '' };

export function EmployeeTransferDialog({ employee, codeLabel, data, onClose, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const stepHeading = useRef(null);
    const pending = useRef(false);
    const heading = useId();
    const dateHint = useId();
    const history = useEmployeeOrganizationHistory(employee.id, handleSessionError);
    const [fields, setFields] = useState(emptyTransfer);
    const [reviewing, setReviewing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const maximumDate = history.data?.currentDate;
    const minimumDate = history.data?.earliestEffectiveDate ?? maximumDate;
    const effectiveDate = fields.effectiveDate ?? maximumDate ?? '';
    const departments = data.departments.filter(department => department.employeeEligible !== false
        && department.buh?.id != null && department.division?.id != null
        && String(department.id) !== String(employee.department?.id));
    const selectedDepartment = departments.find(department => String(department.id) === fields.departmentId);
    const selectedBuh = selectedDepartment?.buh;
    const selectedDivision = selectedDepartment?.division;

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useLayoutEffect(() => {
        if (reviewing) stepHeading.current?.focus({ preventScroll: true });
    }, [reviewing]);

    function close() {
        if (pending.current) return;
        dialog.current.close();
        onClose();
    }

    function change(next) {
        setFields(current => ({ ...current, ...next }));
        setError('');
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current || !history.data) return;
        const reason = fields.reason.trim();
        if (!selectedBuh || !selectedDivision || !selectedDepartment) {
            setError('Choose a different eligible department.');
            return;
        }
        if (!effectiveDate || effectiveDate < minimumDate || effectiveDate > maximumDate || !reason) {
            setError('Enter an effective date in the available range and a transfer reason.');
            return;
        }
        if (!reviewing) {
            setReviewing(true);
            setError('');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            await organizationApi.transferEmployee(employee.id, {
                buhId: Number(selectedBuh.id),
                divisionId: Number(selectedDivision.id),
                departmentId: Number(selectedDepartment.id),
                expectedDepartmentId: employee.department?.id == null ? null : Number(employee.department.id),
                effectiveDate, reason,
            });
            dialog.current.close();
            onSaved();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not transfer the employee.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog className="admin-records-dialog organization-employee-dialog" ref={dialog} aria-labelledby={heading}
        aria-busy={saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close employee transfer"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <form className="organization-form organization-buh-details" onSubmit={submit}>
                <h2 id={heading}>Transfer employee</h2>
                <dl className="organization-buh-facts organization-history-facts">
                    <div><dt>Employee name</dt><dd>{employee.fullName}</dd></div>
                    <div><dt>Employee ID</dt><dd>{codeLabel}</dd></div>
                    <div><dt>Current BUH</dt><dd>{employee.buh?.buhName ?? buhLabel(employee.buh)}</dd></div>
                    <div><dt>Current division</dt><dd>{employee.division?.divisionName ?? 'Unassigned'}</dd></div>
                    <div><dt>Current department</dt><dd>{employee.department?.departmentName ?? 'Unassigned'}</dd></div>
                </dl>
                {history.loading && <p role="status">Loading available transfer dates...</p>}
                {history.error && <div>
                    <p role="alert" className="organization-form-error">{history.error}</p>
                    <button type="button" className="admin-records-button" onClick={history.retry}>Retry dates</button>
                </div>}
                {history.data && (reviewing ? <>
                    <h3 ref={stepHeading} tabIndex={-1}>Confirm destination and effective date</h3>
                    <dl className="organization-buh-facts organization-history-facts">
                        <div><dt>Destination BUH</dt><dd>{selectedBuh.buhName ?? buhLabel(selectedBuh)}</dd></div>
                        <div><dt>Destination division</dt><dd>{selectedDivision.divisionName}</dd></div>
                        <div><dt>Destination department</dt><dd>{selectedDepartment.departmentName}</dd></div>
                        <div><dt>Effective date</dt><dd>{effectiveDate}</dd></div>
                        <div className="organization-history-reason"><dt>Transfer reason</dt><dd>{fields.reason.trim()}</dd></div>
                    </dl>
                    <p>Existing licenses and their assignment history are preserved.</p>
                </> : <fieldset className="organization-form-fields" disabled={saving}>
                    <label className="organization-field">New department
                        <select value={fields.departmentId} required disabled={!departments.length}
                            onChange={event => change({ departmentId: event.target.value })}>
                            <option value="">Choose a department</option>
                            {departments.map(department => <option key={department.id} value={department.id}>
                                {department.departmentName} — {department.division.divisionName}
                            </option>)}
                        </select>
                    </label>
                    {departments.length === 0 && <p>No other eligible departments are available.</p>}
                    <dl className="organization-buh-facts organization-history-facts">
                        <div><dt>New division</dt><dd>{selectedDivision?.divisionName ?? '—'}</dd></div>
                        <div><dt>New BUH</dt><dd>{selectedBuh ? (selectedBuh.buhName ?? buhLabel(selectedBuh)) : '—'}</dd></div>
                    </dl>
                    <label className="organization-field">Effective date
                        <input type="date" value={effectiveDate} min={minimumDate} max={maximumDate} required
                            aria-describedby={dateHint} onChange={event => change({ effectiveDate: event.target.value })}/>
                    </label>
                    <p id={dateHint}>Choose a date from {minimumDate} through {maximumDate}. Future dates are unavailable.</p>
                    <label className="organization-field">Transfer reason
                        <textarea value={fields.reason} required maxLength={400} rows={3}
                            onChange={event => change({ reason: event.target.value })}/>
                    </label>
                </fieldset>)}
                {error && <p role="alert" className="organization-form-error">{error}</p>}
                <div className="admin-records-actions">
                    {history.data && <button type="submit" className="admin-records-button admin-records-primary" disabled={saving}>
                        {saving ? 'Transferring...' : reviewing ? 'Confirm transfer' : 'Review transfer'}
                    </button>}
                    {reviewing && <button type="button" className="admin-records-button" disabled={saving}
                        onClick={() => { setReviewing(false); setError(''); }}>Edit transfer</button>}
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
