import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { organizationApi } from '../../../api/organization.api.js';
import { buhLabel, employeeCodeText } from './organizationPages.js';

const stringId = value => value == null ? '' : String(value);
const optionalId = value => value === '' ? null : Number(value);

function RecordSelect({ label, value, update, empty, records, labelFor, required, disabled }) {
    return (
        <label className="organization-field">
            {label}
            <select value={value} onChange={event => update(event.target.value)} required={required} disabled={disabled}>
                <option value="">{empty}</option>
                {records.map(record => <option key={record.id} value={record.id}>{labelFor(record)}</option>)}
            </select>
        </label>
    );
}

function HeadEmployeeSelect({ employees, currentHead, value, update, employeeCodesHidden }) {
    const eligible = employees.filter(employee => employee.isActive);
    const selected = value && (employees.find(employee => stringId(employee.id) === value)
        ?? (value === stringId(currentHead?.id) ? currentHead : null));
    const options = selected && !eligible.some(employee => stringId(employee.id) === value)
        ? [selected, ...eligible] : eligible;

    return (
        <RecordSelect label="Head employee" value={value} update={update} empty="Unassigned"
            records={options} labelFor={employee => {
                const code = employeeCodesHidden ? null : employeeCodeText(employee.employeeCode);
                return code ? code + ' — ' + employee.fullName : employee.fullName;
            }}/>
    );
}

function divisionOwnerLabel(buh) {
    const headName = buh.headEmployee?.fullName;
    if (buh.name) return headName ? buh.name + ' — ' + headName : buh.name;
    if (!headName) return buhLabel(buh);
    return buh.buhCode ? headName + ' — ' + buh.buhCode : headName;
}

function getDivisionImpact(record) {
    const { departmentCount, employeeCount } = record;
    return [departmentCount, employeeCount].every(count => Number.isSafeInteger(count) && count >= 0)
        ? { departmentCount, employeeCount } : null;
}

function initialFields(page, record, defaultDivisionId) {
    switch (page) {
        case 'buh':
            return {
                buhCode: record?.buhCode ?? '',
                buhName: record?.name ?? '',
                headEmployeeId: stringId(record?.headEmployee?.id),
                status: record?.status ?? 'Active',
            };
        case 'divisions':
            return { buhId: stringId(record?.buh?.id), divisionName: record?.divisionName ?? '', verified: false };
        default:
            return {
                divisionId: stringId(record ? record.division?.id : defaultDivisionId),
                departmentName: record?.departmentName ?? '',
            };
    }
}

async function saveRecord(page, record, fields, divisionImpact, assignOwner) {
    switch (page) {
        case 'buh': {
            const payload = {
                buhCode: fields.buhCode.trim(),
                buhName: fields.buhName.trim() || null,
                headEmployeeId: optionalId(fields.headEmployeeId),
                status: fields.status,
            };
            return record ? organizationApi.updateBuh(record.id, payload) : organizationApi.addBuh(payload);
        }
        case 'divisions': {
            const buhId = optionalId(fields.buhId);
            const divisionName = fields.divisionName.trim();
            if (!record) return organizationApi.addDivision({ buhId, divisionName });
            return organizationApi.updateDivision(record.id, assignOwner ? { buhId, expectedImpact: divisionImpact } : { divisionName });
        }
        default: {
            const payload = {
                divisionId: optionalId(fields.divisionId),
                departmentName: fields.departmentName.trim(),
            };
            return record ? organizationApi.updateDepartment(record.id, payload) : organizationApi.addDepartment(payload);
        }
    }
}

export function OrganizationEditor({ page, record, mode, data, defaultDivisionId, onClose, onSaved, handleSessionError, employeeCodesHidden }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const titleId = useId();
    const [fields, setFields] = useState(() => initialFields(page, record, defaultDivisionId));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const editingDivision = page === 'divisions' && Boolean(record);
    const divisionOwned = editingDivision && record.buh != null;
    const divisionImpact = editingDivision ? getDivisionImpact(record) : null;
    const assignOwner = editingDivision && mode === 'assignOwner';
    const divisionReady = page !== 'divisions' || (assignOwner
        ? !divisionOwned && divisionImpact && fields.buhId !== '' && fields.verified
        : Boolean(fields.divisionName.trim()) && (editingDivision || fields.buhId !== ''));
    const activeBuhs = page === 'divisions' ? data.buhs.filter(buh => buh.status === 'Active' || buh.id === record?.buh?.id) : [];
    // Inactive divisions cannot receive departments; keep a department's current division selectable.
    const activeDivisions = page === 'departments'
        ? data.divisions.filter(division => division.status !== 'inactive' || division.id === record?.division?.id) : [];
    const label = page === 'buh' ? 'BUH' : page === 'divisions' ? 'Division' : 'Department';
    const title = (record ? 'Edit ' : 'Add ') + label;

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog.open) dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);

    function update(name, value) {
        setFields(current => ({ ...current, [name]: value, ...(name === 'buhId' ? { verified: false } : {}) }));
    }

    function close() {
        if (!pending.current) onClose();
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current || !divisionReady) return;
        setError('');
        if (page === 'buh' && !fields.buhCode.trim()) {
            setError('Enter the official BUH code.');
            return;
        }
        if (page === 'buh' && fields.status !== 'Active' && fields.status !== 'Inactive') {
            setError('Choose Active or Inactive.');
            return;
        }
        if (page === 'departments' && !fields.departmentName.trim()) {
            setError('Enter a department name.');
            return;
        }

        pending.current = true;
        setSaving(true);
        try {
            await saveRecord(page, record, fields, divisionImpact, assignOwner);
            onSaved(label + ' saved.');
        } catch (failure) {
            if (!handleSessionError(failure)) {
                setError(failure instanceof Error ? failure.message : 'Could not save the record. Try again.');
            }
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return (
        <dialog className="admin-records-dialog" aria-labelledby={titleId} aria-busy={saving} ref={dialogRef}
            onCancel={event => { event.preventDefault(); close(); }}>
            <div className="admin-records-dialog-content">
                <button className="admin-records-dialog-dismiss" type="button" aria-label="Close editor" onClick={close} disabled={saving}>
                    <X size={20} aria-hidden="true"/>
                </button>
                <form className="organization-form" onSubmit={submit}>
                    <h2 id={titleId}>{title}</h2>
                    <fieldset className="organization-form-fields" disabled={saving}>
                        {page === 'buh' && <>
                            <label className="organization-field">
                                Official BUH code
                                <input autoFocus required maxLength={50} value={fields.buhCode}
                                    onChange={event => update('buhCode', event.target.value)}/>
                            </label>
                            <label className="organization-field">
                                BUH name (optional)
                                <input maxLength={150} value={fields.buhName} placeholder="e.g. Power Engineering"
                                    onChange={event => update('buhName', event.target.value)}/>
                            </label>
                            <HeadEmployeeSelect employees={data.employees} currentHead={record?.headEmployee} employeeCodesHidden={employeeCodesHidden}
                                value={fields.headEmployeeId} update={value => update('headEmployeeId', value)}/>
                            <label className="organization-field">
                                Status
                                <select value={fields.status} onChange={event => update('status', event.target.value)}>
                                    <option value="Active">Active</option>
                                    <option value="Inactive">Inactive</option>
                                </select>
                            </label>
                        </>}
                        {page === 'divisions' && <>
                            {assignOwner ? <p>{record.divisionName}</p> : <label className="organization-field">
                                Division name
                                <input autoFocus required maxLength={150} value={fields.divisionName}
                                    onChange={event => update('divisionName', event.target.value)}/>
                            </label>}
                            {(!editingDivision || assignOwner) && <RecordSelect label="Parent BUH" value={fields.buhId} update={value => update('buhId', value)}
                                empty={editingDivision ? 'Unassigned' : 'Select a BUH'} records={activeBuhs}
                                disabled={divisionOwned || (assignOwner && !divisionImpact) || !activeBuhs.length}
                                labelFor={divisionOwnerLabel} required={!editingDivision}/>}
                            {assignOwner && divisionImpact && <p>
                                {divisionImpact.departmentCount} {divisionImpact.departmentCount === 1 ? 'department' : 'departments'}
                                {' and '}{divisionImpact.employeeCount} {divisionImpact.employeeCount === 1 ? 'employee' : 'employees'}
                                {' in this division.'}
                            </p>}
                            {assignOwner && !divisionOwned && !divisionImpact && <p>Department and employee counts are unavailable. Refresh the directory before assigning this division.</p>}
                            {divisionOwned && <p>This division already has a BUH. Changing its ownership needs a separate review.</p>}
                            {(!editingDivision || assignOwner) && !divisionOwned && !activeBuhs.length && <p>Add an active BUH before assigning a division.</p>}
                            {assignOwner && !divisionOwned && divisionImpact && fields.buhId && <label className="organization-field organization-check">
                                <input type="checkbox" required checked={fields.verified}
                                    onChange={event => update('verified', event.target.checked)}/>
                                I have verified this division's BUH assignment.
                            </label>}
                        </>}
                        {page === 'departments' && <>
                            <label className="organization-field">
                                Department name
                                <input autoFocus required maxLength={150} value={fields.departmentName}
                                    onChange={event => update('departmentName', event.target.value)}/>
                            </label>
                            <RecordSelect label="Division" value={fields.divisionId} update={value => update('divisionId', value)}
                                empty="Select a division" records={activeDivisions} labelFor={division => division.divisionName} required/>
                        </>}
                    </fieldset>
                    {error && <p className="organization-form-error" role="alert">{error}</p>}
                    <div className="admin-records-actions">
                        <button className="admin-records-button admin-records-primary" type="submit"
                            disabled={saving || !divisionReady}>
                            {saving ? 'Saving...' : 'Save ' + label}
                        </button>
                        <button className="admin-records-button" type="button" onClick={close} disabled={saving}>Cancel</button>
                    </div>
                </form>
            </div>
        </dialog>
    );
}
