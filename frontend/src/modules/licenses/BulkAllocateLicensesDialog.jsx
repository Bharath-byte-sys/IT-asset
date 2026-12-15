import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api/client.js';
import { licenseApi } from '../../api/license.api.js';
import { SearchableSelect } from '../../components/common/SearchableSelect.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { displayedValue } from '../admin/records/subscriptionPresentation.js';

// Bulk allocation: choose a license pool, tick one or more departments, then tick the employees who get a seat.
// Every ticked employee is saved in one go; if any one cannot be saved, nothing is saved.

const columns = ['Select', 'Employee', 'Email', 'Department', 'Division', 'Status'];
const statusLabels = { eligible: 'Can allocate', already_allocated: 'Already allocated', inactive: 'Inactive employee' };
const reasonLimit = 400;
const notesLimit = 500;
const utcDate = () => new Date().toISOString().slice(0, 10);

function poolIssue(pool) {
    if (!pool) return '';
    if (pool.eligibility && pool.eligibility.code !== 'eligible') {
        return pool.eligibility.message || 'This license pool is ineligible for allocation.';
    }
    return pool.availableQuantity <= 0 ? 'No available seats.' : '';
}

const loadPools = (signal, request) => licenseApi.lookupAllocations('pools', signal, request);

function poolLabel(item) {
    const label = item.name + ' (' + item.availableQuantity + ' available)';
    const issue = poolIssue(item);
    return issue ? label + ' / ' + issue : label;
}

function DepartmentPicker({ departments, selected, onToggle, onSetAll }) {
    const [search, setSearch] = useState('');
    const text = search.trim().toLowerCase();
    const shown = departments.filter(department => !text
        || [department.name, department.divisionName].some(value => value?.toLowerCase().includes(text)));
    const allShown = shown.length > 0 && shown.every(department => selected.has(department.id));
    return <fieldset className="license-bulk-departments">
        <legend>Departments <span>({selected.size} selected)</span></legend>
        <div className="license-bulk-selection">
            <input type="search" value={search} aria-label="Search departments" placeholder="Search departments"
                onChange={event => setSearch(event.currentTarget.value)}/>
            <button type="button" className="admin-records-button" disabled={!shown.length}
                onClick={() => onSetAll(shown.map(department => department.id), !allShown)}>
                {allShown ? 'Clear shown departments' : 'Select shown departments'}
            </button>
        </div>
        <div className="license-bulk-department-list">
            {shown.map(department => <label key={department.id}>
                <input type="checkbox" checked={selected.has(department.id)}
                    onChange={event => onToggle(department.id, event.currentTarget.checked)}/>
                <span>{department.name}</span>
                <small>{[department.divisionName, department.employeeCount + ' employee' + (department.employeeCount === 1 ? '' : 's')]
                    .filter(Boolean).join(' · ')}</small>
            </label>)}
            {!shown.length && <p role="status">No departments match this search.</p>}
        </div>
    </fieldset>;
}

function EmployeeTable({ rows, selected, available, onSelect }) {
    const headingId = useId();
    return <>
        <h3 id={headingId}>Employees in the selected departments</h3>
        <AdminDataTable headingId={headingId} columns={columns} className="license-bulk-table">
            {rows.map(row => {
                const checked = selected.has(row.id);
                return <tr key={row.id}>
                    <td><input type="checkbox" checked={checked} aria-label={'Select ' + row.name}
                        disabled={!row.selectable || (!checked && selected.size >= available)}
                        onChange={event => onSelect(row.id, event.currentTarget.checked)}/></td>
                    <td>{displayedValue(row.name)}</td>
                    <td>{displayedValue(row.email)}</td>
                    <td>{displayedValue(row.departmentName)}</td>
                    <td>{displayedValue(row.divisionName)}</td>
                    <td><span className="admin-records-status-badge">{statusLabels[row.status] ?? row.status}</span></td>
                </tr>;
            })}
        </AdminDataTable>
    </>;
}

export function BulkAllocateLicensesDialog({ onClose, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const pending = useRef(false);
    const headingId = useId();
    const today = utcDate();
    const [pool, setPool] = useState(null);
    const [departmentsResult, setDepartmentsResult] = useState(null);
    const [departmentAttempt, setDepartmentAttempt] = useState(0);
    const [departmentIds, setDepartmentIds] = useState(() => new Set());
    const [employeesResult, setEmployeesResult] = useState(null);
    const [employeeAttempt, setEmployeeAttempt] = useState(0);
    const [selected, setSelected] = useState(() => new Set());
    const [employeeSearch, setEmployeeSearch] = useState('');
    const [effectiveDate, setEffectiveDate] = useState(utcDate);
    const [expiryDate, setExpiryDate] = useState('');
    const [reason, setReason] = useState('');
    const [notes, setNotes] = useState('');
    const [saveError, setSaveError] = useState(null);
    const [saving, setSaving] = useState(false);

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void licenseApi.listBulkDepartments(controller.signal).then(items => {
            if (!controller.signal.aborted) setDepartmentsResult({ attempt: departmentAttempt, items });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setDepartmentsResult({ attempt: departmentAttempt, error: error.message || 'Could not load departments.' });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, departmentAttempt]);

    const employeeKey = (pool?.id ?? '') + '|' + [...departmentIds].sort((a, b) => a - b).join(',') + '|' + employeeAttempt;
    useEffect(() => {
        if (!departmentIds.size) return;
        const controller = new AbortController();
        void licenseApi.listBulkEmployees(pool?.id, [...departmentIds], controller.signal).then(items => {
            if (!controller.signal.aborted) setEmployeesResult({ key: employeeKey, items });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setEmployeesResult({ key: employeeKey, error: error.message || 'Could not load employees.' });
            }
        });
        return () => controller.abort();
        // employeeKey captures the pool, departments and retries.
    }, [handleSessionError, employeeKey]);

    const departments = departmentsResult?.attempt === departmentAttempt ? departmentsResult : null;
    const employees = departmentIds.size && employeesResult?.key === employeeKey ? employeesResult : null;
    const loadingEmployees = departmentIds.size > 0 && !employees;
    const rows = useMemo(() => employees?.items ?? [], [employees]);
    const searchText = employeeSearch.trim().toLowerCase();
    const shownRows = rows.filter(row => !searchText
        || [row.name, row.email, row.departmentName].some(value => value?.toLowerCase().includes(searchText)));
    const issue = poolIssue(pool);
    const available = pool && !issue ? pool.availableQuantity : 0;
    const eligibleShown = shownRows.filter(row => row.selectable);
    const unselectedEligible = eligibleShown.filter(row => !selected.has(row.id));
    const canSelectShown = unselectedEligible.length > 0 && selected.size + unselectedEligible.length <= available;
    const reasonText = reason.trim();
    const datesValid = Boolean(effectiveDate) && effectiveDate >= today && (!expiryDate || (expiryDate >= effectiveDate && expiryDate >= today));
    const canConfirm = Boolean(pool) && !issue && selected.size > 0 && selected.size <= available && datesValid
        && reasonText.length > 0 && [...reasonText].length <= reasonLimit && [...notes.trim()].length <= notesLimit
        && !saveError?.closed;

    // Keep only employees that are still listed and can take a seat.
    useEffect(() => {
        const allowed = new Set(rows.filter(row => row.selectable).map(row => row.id));
        setSelected(previous => {
            const next = new Set([...previous].filter(id => allowed.has(id)));
            return next.size === previous.size ? previous : next;
        });
    }, [rows]);

    function close() {
        if (!pending.current) onClose();
    }

    function choosePool(next) {
        setSaveError(null);
        setPool(next);
    }

    function setDepartments(ids, checked) {
        setSaveError(null);
        setDepartmentIds(previous => {
            const next = new Set(previous);
            for (const id of ids) {
                if (checked) next.add(id); else next.delete(id);
            }
            return next;
        });
    }

    function selectEmployee(id, checked) {
        setSaveError(null);
        setSelected(previous => {
            const next = new Set(previous);
            if (checked && next.size < available) next.add(id);
            if (!checked) next.delete(id);
            return next;
        });
    }

    function toggleShown() {
        setSelected(previous => {
            const next = new Set(previous);
            if (canSelectShown) unselectedEligible.forEach(row => next.add(row.id));
            else eligibleShown.forEach(row => next.delete(row.id));
            return next;
        });
    }

    async function confirm(event) {
        event.preventDefault();
        if (pending.current || !canConfirm) return;
        pending.current = true;
        setSaving(true);
        setSaveError(null);
        try {
            const optionalNotes = notes.trim();
            const items = await licenseApi.allocateEmployees({
                poolId: pool.id, employeeIds: rows.filter(row => selected.has(row.id)).map(row => row.id),
                effectiveDate, ...(expiryDate && { expiryDate }), reason: reasonText,
                ...(optionalNotes && { notes: optionalNotes }),
            });
            onSaved(items);
        } catch (error) {
            if (handleSessionError(error)) return;
            const status = error instanceof ApiError ? error.status : undefined;
            const outcomeUnknown = status == null || status >= 500;
            setSaveError({ closed: outcomeUnknown || status === 403, message: outcomeUnknown
                ? 'The allocation could not be confirmed. Close this form and check the register before retrying.'
                : error.message || 'Could not save the selected allocations.' });
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialog} className="admin-records-dialog license-allocation-dialog license-bulk-dialog"
        aria-labelledby={headingId} aria-busy={saving || loadingEmployees || undefined}
        onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close bulk allocation"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={headingId}>Bulk Allocate Licenses</h2>
            <p>Choose a license pool, select one or more departments, then tick the employees who should get a seat.
                Each seat is saved against the employee&apos;s department, so cost allocation follows these seats.</p>
            <form className="license-action-form" noValidate onSubmit={confirm}>
                <fieldset disabled={saving || saveError?.closed}>
                    <div className="license-action-lookup">
                        <SearchableSelect label="License pool" required load={loadPools}
                            placeholder="Search or select a license pool" selected={pool} onChange={choosePool}
                            optionLabel={poolLabel} isOptionDisabled={item => Boolean(poolIssue(item))}
                            emptyMessage="No license pools match this search." handleSessionError={handleSessionError}/>
                        {pool && (issue ? <p className="license-action-issues" role="status">{issue}</p>
                            : <p role="status">{available} of {pool.purchasedQuantity} purchased seats available.</p>)}
                    </div>
                    {!departments && <p role="status">Loading departments&hellip;</p>}
                    {departments?.error && <div className="license-action-errors">
                        <p role="alert">{departments.error}</p>
                        <button type="button" className="admin-records-button"
                            onClick={() => setDepartmentAttempt(attempt => attempt + 1)}>Retry departments</button>
                    </div>}
                    {departments?.items && <DepartmentPicker departments={departments.items} selected={departmentIds}
                        onToggle={(id, checked) => setDepartments([id], checked)} onSetAll={setDepartments}/>}
                    {!departmentIds.size && departments?.items && <p role="status">Select at least one department to list its employees.</p>}
                    {loadingEmployees && <p role="status">Loading employees&hellip;</p>}
                    {employees?.error && <div className="license-action-errors">
                        <p role="alert">{employees.error}</p>
                        <button type="button" className="admin-records-button"
                            onClick={() => setEmployeeAttempt(attempt => attempt + 1)}>Retry employees</button>
                    </div>}
                    {employees?.items && (rows.length ? <>
                        <div className="license-bulk-selection">
                            <input type="search" value={employeeSearch} aria-label="Search employees"
                                placeholder="Search employees" onChange={event => setEmployeeSearch(event.currentTarget.value)}/>
                            <p role="status">{selected.size} selected{pool && !issue ? ' of ' + available + ' available seats' : ''}.</p>
                            {pool && !issue && eligibleShown.length > 0 && <button type="button" className="admin-records-button"
                                disabled={!canSelectShown && !eligibleShown.some(row => selected.has(row.id))} onClick={toggleShown}>
                                {canSelectShown ? 'Select all shown' : 'Clear shown'}
                            </button>}
                        </div>
                        {!pool && <p role="status">Choose a license pool to select employees.</p>}
                        {pool && !issue && unselectedEligible.length > 0 && !canSelectShown && selected.size < available &&
                            <p role="status">There are more eligible employees than free seats. Tick employees one by one.</p>}
                        <EmployeeTable rows={shownRows} selected={selected} available={available} onSelect={selectEmployee}/>
                    </> : <p role="status">The selected departments have no employees.</p>)}
                    <div className="license-action-dates">
                        <label>Effective date
                            <input type="date" value={effectiveDate} min={today} required
                                onChange={event => setEffectiveDate(event.currentTarget.value)}/>
                        </label>
                        <label>Expiry date <span>(optional)</span>
                            <input type="date" value={expiryDate} min={effectiveDate > today ? effectiveDate : today}
                                onChange={event => setExpiryDate(event.currentTarget.value)}/>
                        </label>
                    </div>
                    <label>Reason
                        <textarea rows={2} maxLength={reasonLimit} value={reason} required
                            onChange={event => setReason(event.currentTarget.value)}/>
                    </label>
                    <label>Notes <span>(optional)</span>
                        <textarea rows={2} maxLength={notesLimit} value={notes}
                            onChange={event => setNotes(event.currentTarget.value)}/>
                    </label>
                </fieldset>
                {saveError && <p className="license-action-error" role="alert">{saveError.message}</p>}
                {saving && <p role="status">Saving license allocations&hellip;</p>}
                <div className="admin-records-actions">
                    <button type="submit" className="admin-records-button admin-records-primary" disabled={saving || !canConfirm}>
                        {selected.size ? 'Allocate ' + selected.size + ' license' + (selected.size === 1 ? '' : 's') : 'Allocate licenses'}
                    </button>
                    {saveError && !saveError.closed && <button type="button" className="admin-records-button"
                        onClick={() => { setSaveError(null); setEmployeeAttempt(attempt => attempt + 1); }}>Refresh employees</button>}
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
