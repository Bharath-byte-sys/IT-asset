import { X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { organizationApi } from '../../../api/organization.api.js';
import { Pagination } from '../../../components/common/Pagination.jsx';
import { usePagination } from '../../../components/common/usePagination.js';
import { adminHome } from '../admin-navigation.js';
import { buhHeadEmployeeCodeHeading, buhHeadEmployeeCodeLabel, buhNameLabel, organizationCodeLabel } from './organizationPages.js';

function recordCount(count, noun) {
    return count + ' ' + noun + (count === 1 ? '' : 's');
}

function hasImpact(division) {
    return [division.departmentCount, division.employeeCount].every(count => Number.isInteger(count) && count >= 0);
}

function canAssign(division) {
    return division.buh === null && hasImpact(division);
}

function divisionLabel(division) {
    if (division.buh) return division.divisionName + ' (Assigned to ' + division.buh.buhCode + ')';
    if (division.buh !== null || !hasImpact(division)) return division.divisionName + ' (Impact unavailable)';
    return division.divisionName + ' (Unassigned)';
}

function useDirectory(loader, handleSessionError) {
    const [result, setResult] = useState({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        void loader(controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ status: 'ready', data });
        }, error => {
            if (controller.signal.aborted || handleSessionError(error)) return;
            setResult({ status: 'error', message: error?.message || 'Could not load the organization records.' });
        });
        return () => controller.abort();
    }, [loader, attempt, handleSessionError]);

    function reload() {
        setResult({ status: 'loading' });
        setAttempt(current => current + 1);
    }

    return { ...result, reload };
}

function PaginatedBranchRecords({ records, label, children }) {
    const pagination = usePagination(records);
    return <>
        {children(pagination.items, pagination.totalRecords)}
        <Pagination pagination={pagination} label={label}/>
    </>;
}

function BranchRecords({ load, handleSessionError, label, noun, children }) {
    const directory = useDirectory(load, handleSessionError);
    if (directory.status === 'loading') return <p role="status">Loading {noun}...</p>;
    if (directory.status === 'error') return <div>
        <p role="alert">{directory.message}</p>
        <button className="admin-records-button" type="button" onClick={directory.reload}>Retry</button>
    </div>;
    if (!directory.data.length) return <p>No {noun} assigned.</p>;
    return <PaginatedBranchRecords records={directory.data} label={label + ' pagination'}>
        {children}
    </PaginatedBranchRecords>;
}

function DirectoryBranch({ label, ...records }) {
    const [expanded, setExpanded] = useState(false);
    return <details onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>{label}</summary>
        {expanded && <BranchRecords {...records} label={label}/>}
    </details>;
}

function DepartmentBranch({ buhId, divisionId, department, handleSessionError }) {
    const load = useCallback(signal =>
        organizationApi.listEmployees(signal, { buhId, divisionId, departmentId: department.id }),
    [buhId, divisionId, department.id]);
    return <DirectoryBranch label={department.departmentName} load={load}
        handleSessionError={handleSessionError} noun="employees">
        {(employees, total) => <>
            <p>{recordCount(total, 'employee')}</p>
            <ul>{employees.map(employee => <li key={employee.id}>{employee.fullName}</li>)}</ul>
        </>}
    </DirectoryBranch>;
}

function DivisionBranch({ buhId, division, handleSessionError }) {
    const load = useCallback(signal =>
        organizationApi.listDepartments(signal, { buhId, divisionId: division.id }),
    [buhId, division.id]);
    return <DirectoryBranch label={division.divisionName} load={load}
        handleSessionError={handleSessionError} noun="departments">
        {departments => <ul>{departments.map(department => <li key={department.id}>
            <DepartmentBranch buhId={buhId} divisionId={division.id} department={department}
                handleSessionError={handleSessionError}/>
        </li>)}</ul>}
    </DirectoryBranch>;
}

function DivisionAssignment({ buh, onAssigned, onSaving, handleSessionError }) {
    const directory = useDirectory(organizationApi.listDivisions, handleSessionError);
    const [divisionId, setDivisionId] = useState('');
    const [confirmed, setConfirmed] = useState(false);
    const [feedback, setFeedback] = useState({});
    const pending = useRef(false);
    const choiceId = useId();
    const divisions = directory.data ?? [];
    const selected = divisions.find(division => String(division.id) === divisionId && canAssign(division));
    const isActive = buh.status === 'Active';
    const saving = feedback.status === 'saving';

    function selectDivision(value) {
        setDivisionId(value);
        setConfirmed(false);
        setFeedback({});
    }

    async function assignDivision(event) {
        event.preventDefault();
        if (!selected || !confirmed || pending.current || !isActive) return;
        pending.current = true;
        onSaving(true);
        setFeedback({ status: 'saving' });

        try {
            await organizationApi.updateDivision(selected.id, {
                buhId: buh.id,
                expectedImpact: {
                    departmentCount: selected.departmentCount,
                    employeeCount: selected.employeeCount,
                },
            });
            selectDivision('');
            directory.reload();
            onAssigned(selected.divisionName + ' is now assigned to ' + buh.buhCode + '.');
        } catch (error) {
            if (!handleSessionError(error)) {
                setConfirmed(false);
                if (error?.status === 409 || error?.status === 404) directory.reload();
                setFeedback({ status: 'error', message: error?.message || 'Could not assign this division.' });
            }
        } finally {
            pending.current = false;
            onSaving(false);
        }
    }

    return (
        <form className="organization-form" onSubmit={assignDivision}>
            <h3>Link a division</h3>
            {directory.status === 'loading' && <p role="status">Loading divisions...</p>}
            {directory.status === 'error' && <>
                <p className="organization-form-error" role="alert">{directory.message}</p>
                <div><button className="admin-records-button" type="button" onClick={directory.reload}>Retry divisions</button></div>
            </>}
            {directory.status === 'ready' && <>
                {!isActive && <p>Activate this BUH before assigning a division.</p>}
                {isActive && !divisions.some(canAssign) && <p>No unassigned divisions with verified impact are available.</p>}
                <label className="organization-field" htmlFor={choiceId}>Division to assign
                    <select id={choiceId} value={selected ? divisionId : ''} disabled={saving}
                        onChange={event => selectDivision(event.target.value)}>
                        <option value="">Select a division</option>
                        {divisions.map(division => (
                            <option key={division.id} value={division.id} disabled={!isActive || !canAssign(division)}>
                                {divisionLabel(division)}
                            </option>
                        ))}
                    </select>
                </label>
                {selected && <>
                    <dl className="organization-buh-facts">
                        <div><dt>Division</dt><dd>{selected.divisionName}</dd></div>
                        <div><dt>Departments affected</dt><dd>{selected.departmentCount}</dd></div>
                        <div><dt>Employees affected</dt><dd>{selected.employeeCount}</dd></div>
                    </dl>
                    <label className="organization-check">
                        <input type="checkbox" checked={confirmed} disabled={saving}
                            onChange={event => setConfirmed(event.target.checked)}/>
                        <span>I confirm assigning {selected.divisionName} to {buh.buhCode} after reviewing the impact.</span>
                    </label>
                </>}
                <div>
                    <button className="admin-records-button admin-records-primary" type="submit"
                        disabled={!selected || !confirmed || saving || !isActive}>
                        {saving ? 'Assigning division...' : 'Assign division'}
                    </button>
                </div>
            </>}
            {feedback.status === 'error' && <p className="organization-form-error" role="alert">{feedback.message}</p>}
        </form>
    );
}

export function BuhDetails({ id, onClose, onAssigned, handleSessionError, home = adminHome, readOnly = false, developmentPreview = false, employeeCodesHidden = false }) {
    const dialogRef = useRef(null);
    const titleId = useId();
    const [saving, setSaving] = useState(false);
    const [assignmentNotice, setAssignmentNotice] = useState('');
    const [result, setResult] = useState({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog.open) dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void organizationApi.getBuh(id, controller.signal).then(item => {
            if (!controller.signal.aborted) setResult({ status: 'ready', item });
        }, error => {
            if (controller.signal.aborted || handleSessionError(error)) return;
            setResult({ status: 'error', message: error?.message || 'Could not load BUH details.' });
        });
        return () => controller.abort();
    }, [id, attempt, handleSessionError]);

    function retry() {
        setResult({ status: 'loading' });
        setAttempt(current => current + 1);
    }

    function divisionAssigned(message) {
        setAssignmentNotice(message);
        setAttempt(current => current + 1);
        onAssigned();
    }

    const organization = home + '/organization/';
    const buhFilter = '?buhId=' + encodeURIComponent(id);
    const { status, item, message } = result;

    return (
        <dialog className="admin-records-dialog" ref={dialogRef} aria-labelledby={titleId}
            onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
            <div className="admin-records-dialog-content">
                <button autoFocus className="admin-records-dialog-dismiss" type="button" aria-label="Close BUH details"
                    disabled={saving} onClick={onClose}>
                    <X size={20} aria-hidden="true"/>
                </button>
                <div className="organization-form organization-buh-details">
                    <h2 id={titleId}>BUH details</h2>
                    {assignmentNotice && <p role="status">{assignmentNotice}</p>}
                    {status === 'loading' && <p role="status">Loading BUH details...</p>}
                    {status === 'error' && <>
                        <p className="organization-form-error" role="alert">{message}</p>
                        <div><button className="admin-records-button" type="button" onClick={retry}>Retry</button></div>
                    </>}
                    {status === 'ready' && <>
                        <dl className="organization-buh-facts">
                            <div><dt>BUH Code</dt><dd>{organizationCodeLabel(item.buhCode, developmentPreview, employeeCodesHidden)}</dd></div>
                            <div><dt>BUH Name</dt><dd>{buhNameLabel(item)}</dd></div>
                            <div><dt>Assigned BUH Head</dt><dd>{item.headEmployee?.fullName ?? 'Unassigned'}</dd></div>
                            {!employeeCodesHidden && <div>
                                <dt>{buhHeadEmployeeCodeHeading}</dt>
                                <dd>{buhHeadEmployeeCodeLabel(item.headEmployee)}</dd>
                            </div>}
                            <div><dt>Head’s Division</dt><dd>{item.headDivision?.divisionName ?? 'Unassigned'}</dd></div>
                            <div><dt>Status</dt><dd>{item.status}</dd></div>
                            <div><dt>Owned Divisions</dt><dd>{item.divisions.length}</dd></div>
                        </dl>
                        <div>
                            <h3>Assigned Divisions</h3>
                            {item.divisions.length ? (
                                <PaginatedBranchRecords records={item.divisions} label="Assigned divisions pagination">
                                    {divisions => <ul>
                                        {divisions.map(division => (
                                            <li key={division.id}>
                                                <DivisionBranch buhId={id} division={division} handleSessionError={handleSessionError}/>
                                                {hasImpact(division) && <div>
                                                    {recordCount(division.departmentCount, 'department')}, {recordCount(division.employeeCount, 'employee')}
                                                </div>}
                                                <Link className="organization-link"
                                                    to={organization + 'departments' + buhFilter + '&divisionId=' + encodeURIComponent(division.id)}
                                                    aria-label={'View departments in ' + division.divisionName}>Department directory</Link>
                                            </li>
                                        ))}
                                    </ul>}
                                </PaginatedBranchRecords>
                            ) : <p>No divisions assigned.</p>}
                        </div>
                        <div className="organization-cell-actions">
                            <Link className="organization-link" to={organization + 'departments' + buhFilter}>View all departments</Link>
                            <Link className="organization-link" to={organization + 'employees' + buhFilter}>View all employees</Link>
                        </div>
                        {!readOnly && item.actions?.edit === true && <DivisionAssignment buh={item} onAssigned={divisionAssigned} onSaving={setSaving}
                            handleSessionError={handleSessionError}/>}
                    </>}
                </div>
            </div>
        </dialog>
    );
}
