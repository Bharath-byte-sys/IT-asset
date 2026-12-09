import { X } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { employeesApi } from '../../../api/employees.api.js';
import { SearchableSelect } from '../../../components/common/SearchableSelect.jsx';
import { EmployeeOrganizationFields, employeeOrganizationDestination, employeeOrganizationIds, initialEmployeeOrganization } from './EmployeeOrganizationFields.jsx';
import { useEmployeeOrganizationHistory } from './EmployeeOrganizationHistory.jsx';
import { buhNameLabel, employeeCodeLabel } from './organizationPages.js';

function managerLabel(manager, employeeCodesHidden) {
    return !employeeCodesHidden && manager.employeeCode ? manager.fullName + ' (' + manager.employeeCode + ')' : manager.fullName;
}

export function ManagerSelect({ employeeId, selected, onChange, handleSessionError, employeeCodesHidden }) {
    const load = useCallback((signal, { q }) =>
        employeesApi.managers(signal, { q, excludeId: employeeId }), [employeeId]);
    return <SearchableSelect label="Reporting Manager" clearOptionLabel="Clear reporting manager"
        placeholder={employeeCodesHidden ? 'Name or official email' : 'Name, employee ID, or official email'}
        emptyMessage="No matching reporting managers."
        selected={selected} onChange={onChange} load={load} maxSearchLength={254}
        optionLabel={manager => managerLabel(manager, employeeCodesHidden)} handleSessionError={handleSessionError}/>;
}

export function EmployeeEditorDialog({ employee, organization, organizationReady, organizationError, retryOrganization, defaults,
    developmentPreview, employeeCodesHidden, handleSessionError, onClose, onSaved }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const titleId = useId();
    const reviewHeading = useRef(null);
    const [manager, setManager] = useState(employee?.reportingManager ?? null);
    const [selection, setSelection] = useState(() => initialEmployeeOrganization(organization, defaults, employee));
    const [review, setReview] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const editing = Boolean(employee);
    const canEditEmail = employee?.actions?.editWorkEmail !== false;
    const original = employeeOrganizationIds(employee);
    const changingOrganization = editing && Object.keys(original).some(field => original[field] !== selection[field]);
    const canChangeOrganization = !editing || (!employee.exitDate && employee.actions?.transfer !== false
        && (!original.departmentId || employee.isActive !== false));
    const transferring = changingOrganization && Boolean(original.departmentId);
    const destination = employeeOrganizationDestination(organization.departments, selection);
    const history = useEmployeeOrganizationHistory(transferring ? employee.id : null, handleSessionError);
    const maximumDate = history.data?.currentDate;
    const minimumDate = history.data?.earliestEffectiveDate ?? maximumDate;

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);

    useLayoutEffect(() => {
        if (review) reviewHeading.current?.focus({ preventScroll: true });
    }, [review]);

    function close() {
        if (!pending.current) onClose();
    }

    async function save(event) {
        event.preventDefault();
        if (pending.current) return;
        let payload = review;
        if (!payload) {
            const fields = new FormData(event.currentTarget);
            const value = name => String(fields.get(name) ?? '').trim();
            payload = {
                fullName: value('fullName'), workEmail: value('workEmail'), designation: value('designation') || null,
                reportingManagerId: manager?.id ?? null,
            };
            if (!editing) {
                payload.employeeCode = value('employeeCode');
                payload.employmentStatus = value('employmentStatus');
            }
            if (!payload.fullName || (!editing && (!payload.workEmail || !payload.employeeCode))) {
                setError('Enter the required employee information.');
                return;
            }
            if (editing && (!canEditEmail || !payload.workEmail)) delete payload.workEmail;
            if (!editing || changingOrganization) {
                if (!canChangeOrganization || !destination || (transferring && !selection.buhId)) {
                    setError('Choose an eligible department and its valid parent organization.');
                    return;
                }
                Object.assign(payload, {
                    buhId: selection.buhId ? Number(selection.buhId) : null,
                    divisionId: Number(selection.divisionId), departmentId: Number(selection.departmentId),
                });
                if (editing) payload.expectedDepartmentId = original.departmentId ? Number(original.departmentId) : null;
            }
            if (transferring) {
                const effectiveDate = value('effectiveDate');
                const reason = value('reason');
                if (!history.data || !effectiveDate || effectiveDate < minimumDate || effectiveDate > maximumDate || !reason) {
                    setError('Enter an effective date in the available range and a transfer reason.');
                    return;
                }
                setReview({ ...payload, effectiveDate, reason });
                setError('');
                return;
            }
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            if (editing) await employeesApi.edit(employee.id, payload);
            else await employeesApi.add(payload);
            onSaved(editing ? 'Employee details saved.' : 'Employee created.');
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not save the employee.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog className="admin-records-dialog organization-employee-dialog" ref={dialogRef} aria-labelledby={titleId}
        aria-busy={saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close employee editor"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <form className="organization-form" onSubmit={save}>
                <h2 id={titleId}>{editing ? 'Edit employee' : 'Add employee'}</h2>
                <fieldset className="organization-form-fields" hidden={Boolean(review)} disabled={saving || Boolean(review)}>
                    {editing ? <dl className="organization-buh-facts organization-history-facts">
                        <div><dt>Employee ID</dt><dd>{employeeCodeLabel(employee.employeeCode, developmentPreview, employeeCodesHidden)}</dd></div>
                    </dl> : <label className="organization-field">Employee ID
                        <input name="employeeCode" type="text" maxLength={40} required autoFocus/>
                    </label>}
                    <label className="organization-field">Employee Name
                        <input name="fullName" type="text" maxLength={200} defaultValue={employee?.fullName ?? ''} required autoFocus={editing}/>
                    </label>
                    <label className="organization-field">Official Email
                        <input name="workEmail" type="email" maxLength={254} defaultValue={employee?.workEmail ?? ''}
                            readOnly={!canEditEmail} required={canEditEmail && (!editing || Boolean(employee?.workEmail))}/>
                    </label>
                    <EmployeeOrganizationFields organization={organization} employee={employee} selection={selection}
                        disabled={!organizationReady || !canChangeOrganization}
                        onChange={value => { setSelection(value); setError(''); }}/>
                    {organizationError ? <div>
                        <p className="organization-form-error" role="alert">{organizationError}</p>
                        <button type="button" className="admin-records-button" onClick={retryOrganization}>Retry organization choices</button>
                    </div> : !organizationReady && <p role="status">Loading organization choices...</p>}
                    {organizationReady && !canChangeOrganization && <p>Organization changes are available to active employees with transfer access.</p>}
                    {transferring && history.loading && <p role="status">Loading available transfer dates...</p>}
                    {transferring && history.error && <div>
                        <p className="organization-form-error" role="alert">{history.error}</p>
                        <button type="button" className="admin-records-button" onClick={history.retry}>Retry dates</button>
                    </div>}
                    {transferring && history.data && <>
                        <label className="organization-field">Effective date
                            <input name="effectiveDate" type="date" min={minimumDate} max={maximumDate} defaultValue={maximumDate} required/>
                        </label>
                        <label className="organization-field">Transfer reason
                            <textarea name="reason" maxLength={400} rows={3} required/>
                        </label>
                    </>}
                    <label className="organization-field">Designation
                        <input name="designation" type="text" maxLength={150} defaultValue={employee?.designation ?? ''}/>
                    </label>
                    <ManagerSelect selected={manager} onChange={setManager} employeeId={employee?.id}
                        handleSessionError={handleSessionError} employeeCodesHidden={employeeCodesHidden}/>
                    {!editing && <label className="organization-field">Employment Status
                        <select name="employmentStatus" defaultValue="active" required>
                            <option value="active">Active</option><option value="inactive">Inactive</option>
                        </select>
                    </label>}
                </fieldset>
                {review && <section>
                    <h3 ref={reviewHeading} tabIndex={-1}>Review organization change</h3>
                    <dl className="organization-buh-facts organization-history-facts">
                        <div><dt>Destination BUH</dt><dd>{buhNameLabel(destination.buh)}</dd></div>
                        <div><dt>Destination division</dt><dd>{destination.division.divisionName}</dd></div>
                        <div><dt>Destination department</dt><dd>{destination.departmentName}</dd></div>
                        <div><dt>Effective date</dt><dd>{review.effectiveDate}</dd></div>
                        <div><dt>Transfer reason</dt><dd>{review.reason}</dd></div>
                    </dl>
                </section>}
                {error && <p className="organization-form-error" role="alert">{error}</p>}
                <div className="admin-records-actions">
                    <button className="admin-records-button admin-records-primary" type="submit"
                        disabled={saving || (!editing && !organization.departments.length) || (transferring && !history.data)}>
                        {saving ? 'Saving...' : review ? 'Confirm transfer and save' : transferring ? 'Review organization change' : 'Save employee'}
                    </button>
                    {review && <button type="button" className="admin-records-button" disabled={saving}
                        onClick={() => { setReview(null); setError(''); }}>Previous</button>}
                    <button className="admin-records-button" type="button" onClick={close} disabled={saving}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
