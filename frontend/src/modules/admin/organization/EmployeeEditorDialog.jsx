import { X } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { employeesApi } from '../../../api/employees.api.js';
import { PagedSelect } from '../../../components/common/PagedSelect.jsx';
import { buhNameLabel, employeeCodeLabel } from './organizationPages.js';

function departmentLabel(department) {
    return [department.departmentName, department.division?.divisionName].filter(Boolean).join(' — ');
}

function managerLabel(manager, employeeCodesHidden) {
    return !employeeCodesHidden && manager.employeeCode ? manager.fullName + ' (' + manager.employeeCode + ')' : manager.fullName;
}

function ManagerSelect({ employeeId, selected, onChange, handleSessionError, employeeCodesHidden }) {
    const load = useCallback((signal, criteria) =>
        employeesApi.managers(signal, { ...criteria, excludeId: employeeId }), [employeeId]);
    return <PagedSelect label="Reporting Manager" searchLabel="Search reporting managers" placeholder="Unassigned"
        selected={selected} onChange={onChange} load={load} maxSearchLength={200} fieldClassName="organization-field"
        optionLabel={manager => managerLabel(manager, employeeCodesHidden)} handleSessionError={handleSessionError}/>;
}

export function EmployeeEditorDialog({ employee, departments, defaultDepartmentId, developmentPreview, employeeCodesHidden, handleSessionError, onClose, onSaved }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const titleId = useId();
    const [manager, setManager] = useState(employee?.reportingManager ?? null);
    const [departmentId, setDepartmentId] = useState(() =>
        departments.some(item => String(item.id) === String(defaultDepartmentId)) ? String(defaultDepartmentId) : '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const department = employee?.department ?? departments.find(item => String(item.id) === departmentId);
    const division = employee?.division ?? department?.division;
    const buh = employee?.buh ?? department?.buh;
    const editing = Boolean(employee);
    const canEditEmail = employee?.actions?.editWorkEmail !== false;

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);

    function close() {
        if (!pending.current) onClose();
    }

    async function save(event) {
        event.preventDefault();
        if (pending.current) return;
        const fields = new FormData(event.currentTarget);
        const value = name => String(fields.get(name) ?? '').trim();
        const payload = {
            fullName: value('fullName'), workEmail: value('workEmail'), designation: value('designation') || null,
            reportingManagerId: manager?.id ?? null,
        };
        if (!editing) {
            payload.employeeCode = value('employeeCode');
            payload.departmentId = Number(departmentId);
            payload.employmentStatus = value('employmentStatus');
        }
        if (!payload.fullName || (!editing && (!payload.workEmail || !department || !payload.employeeCode))) {
            setError('Enter the required employee information and choose a department.');
            return;
        }
        if (editing && (!canEditEmail || !payload.workEmail)) delete payload.workEmail;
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
                <fieldset className="organization-form-fields" disabled={saving}>
                    {editing ? <dl className="organization-buh-facts organization-history-facts">
                        <div><dt>Employee ID</dt><dd>{employeeCodeLabel(employee.employeeCode, developmentPreview, employeeCodesHidden)}</dd></div>
                        <div><dt>Department</dt><dd>{department?.departmentName ?? 'Unassigned'}</dd></div>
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
                    {!editing && <label className="organization-field">Department
                        <select value={departmentId} required disabled={!departments.length} onChange={event => setDepartmentId(event.target.value)}>
                            <option value="">Choose a department</option>
                            {departments.map(option => <option key={option.id} value={option.id}>{departmentLabel(option)}</option>)}
                        </select>
                    </label>}
                    {!editing && !departments.length && <p role="status">No eligible departments are available.</p>}
                    <dl className="organization-buh-facts organization-history-facts">
                        <div><dt>Division</dt><dd>{division?.divisionName ?? 'Unassigned'}</dd></div>
                        <div><dt>BUH</dt><dd>{buhNameLabel(buh)}</dd></div>
                    </dl>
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
                {error && <p className="organization-form-error" role="alert">{error}</p>}
                <div className="admin-records-actions">
                    <button className="admin-records-button admin-records-primary" type="submit" disabled={saving || (!editing && !departments.length)}>
                        {saving ? 'Saving...' : 'Save employee'}
                    </button>
                    <button className="admin-records-button" type="button" onClick={close} disabled={saving}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
