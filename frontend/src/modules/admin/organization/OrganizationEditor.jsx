import { X } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SearchableSelect } from '../../../components/common/SearchableSelect.jsx';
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

function findHead(employees, currentHead, id) {
    return employees.find(employee => stringId(employee.id) === id)
        ?? (id === stringId(currentHead?.id) ? currentHead : null);
}

function headOptionLabel(employee, employeeCodesHidden) {
    const code = employeeCodesHidden ? null : employeeCodeText(employee.employeeCode);
    return code ? code + ' — ' + employee.fullName : employee.fullName;
}

// Searchable head picker over the already-loaded employees. Active employees are eligible;
// the record's current head stays selectable even when no longer active. Employees who already
// head another BUH are shown but cannot be chosen. Codes are only searchable when they are shown.
function HeadEmployeeSelect({ employees, currentHead, appointedHeadIds, value, update, employeeCodesHidden }) {
    const appointed = employee => appointedHeadIds.has(stringId(employee.id));
    const selected = value ? findHead(employees, currentHead, value) : null;
    const load = useMemo(() => {
        const eligible = employees.filter(employee => employee.isActive);
        const current = currentHead ? findHead(employees, currentHead, stringId(currentHead.id)) : null;
        const options = current && !eligible.some(employee => stringId(employee.id) === stringId(current.id))
            ? [current, ...eligible] : eligible;
        return async (_signal, { q }) => {
            const term = q.toLowerCase();
            const matches = employee => (employee.fullName ?? '').toLowerCase().includes(term)
                || (!employeeCodesHidden && (employeeCodeText(employee.employeeCode) ?? '').toLowerCase().includes(term));
            return { items: term ? options.filter(matches) : options, pagination: { hasNext: false } };
        };
    }, [employees, currentHead, employeeCodesHidden]);

    return (
        <SearchableSelect label="Head employee" placeholder="Search name or employee code" load={load}
            selected={selected} onChange={update} isOptionDisabled={appointed}
            optionLabel={employee => headOptionLabel(employee, employeeCodesHidden)
                + (appointed(employee) ? ' (already heads a BUH)' : '')}
            emptyMessage="No eligible employees match."/>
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
                // True while Add BUH's code was filled from the selected head's employee code.
                codeFromHead: false,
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
                // An existing BUH keeps its saved code so organization references stay intact.
                buhCode: (record?.buhCode ?? fields.buhCode).trim(),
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
    const codeHintId = useId();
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
    const recordId = record?.id;
    const otherBuhs = page === 'buh' ? data.buhs.filter(buh => buh.id !== recordId) : [];
    const appointedHeadIds = useMemo(() => new Set(data.buhs.flatMap(buh =>
        buh.id !== recordId && buh.headEmployee ? [stringId(buh.headEmployee.id)] : [])), [data.buhs, recordId]);
    const savedCode = record ? record.buhCode : null;
    const codeLocked = page === 'buh' && (savedCode != null || fields.codeFromHead);

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog.open) dialog.showModal();
        if (page === 'buh') dialog.querySelector('[role="combobox"]')?.focus();
        return () => { if (dialog.open) dialog.close(); };
    }, [page]);

    function update(name, value) {
        setFields(current => ({ ...current, [name]: value, ...(name === 'buhId' ? { verified: false } : {}) }));
    }

    // In Add BUH, the head's employee code becomes the official BUH code. Clearing the head, or
    // choosing one whose code is unavailable, releases a filled code for manual entry.
    function chooseHead(employee) {
        setFields(current => {
            const next = { ...current, headEmployeeId: employee ? stringId(employee.id) : '' };
            if (record) return next;
            const code = employee && !employeeCodesHidden ? employeeCodeText(employee.employeeCode) : null;
            if (code) return { ...next, buhCode: code.trim(), codeFromHead: true };
            return current.codeFromHead ? { ...next, buhCode: '', codeFromHead: false } : next;
        });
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
        if (page === 'buh' && savedCode == null) {
            // Matches the database's case-insensitive unique BUH code; the server remains the final check.
            const code = fields.buhCode.trim().toLowerCase();
            if (otherBuhs.some(buh => buh.buhCode?.trim().toLowerCase() === code)) {
                setError('That BUH code is already in use.');
                return;
            }
        }
        if (page === 'buh' && fields.headEmployeeId !== stringId(record?.headEmployee?.id)
            && appointedHeadIds.has(fields.headEmployeeId)) {
            setError('The selected employee is already the head of another BUH.');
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
                            <HeadEmployeeSelect employees={data.employees} currentHead={record?.headEmployee} employeeCodesHidden={employeeCodesHidden}
                                appointedHeadIds={appointedHeadIds} value={fields.headEmployeeId} update={chooseHead}/>
                            <label className="organization-field">
                                Official BUH code
                                <input required maxLength={50} value={fields.buhCode} readOnly={codeLocked}
                                    aria-describedby={codeLocked ? codeHintId : undefined}
                                    onChange={event => update('buhCode', event.target.value)}/>
                            </label>
                            {codeLocked && <p id={codeHintId} className="organization-field-hint">
                                {record ? 'Existing BUH codes are kept to protect organization references.'
                                    : 'Filled from the head employee’s employee code.'}
                            </p>}
                            <label className="organization-field">
                                Status
                                <select value={fields.status} onChange={event => update('status', event.target.value)}>
                                    <option value="Active">Active</option>
                                    <option value="Inactive">Inactive</option>
                                </select>
                            </label>
                            <details className="organization-additional-details">
                                <summary>Additional Details</summary>
                                <label className="organization-field">
                                    BUH name (optional)
                                    <input maxLength={150} value={fields.buhName} placeholder="e.g. Power Engineering"
                                        onChange={event => update('buhName', event.target.value)}/>
                                </label>
                            </details>
                        </>}
                        {page === 'divisions' && <>
                            {assignOwner ? <p>{record.divisionName}</p> : <label className="organization-field">
                                Division name
                                <input autoFocus required maxLength={150} value={fields.divisionName}
                                    onChange={event => update('divisionName', event.target.value)}/>
                            </label>}
                            {(!editingDivision || assignOwner) && <RecordSelect label="Parent BUH" value={fields.buhId} update={value => update('buhId', value)}
                                empty={editingDivision ? 'No BUH' : 'Select a BUH'} records={activeBuhs}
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
