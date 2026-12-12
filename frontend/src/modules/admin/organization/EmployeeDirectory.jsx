import { ArrowLeftRight, BadgeCheck, CircleOff, Eye, FolderOpen, LoaderCircle, LogOut, Pencil, Plus, Power, PowerOff, Upload, Users } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { employeesApi } from '../../../api/employees.api.js';
import { organizationApi } from '../../../api/organization.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { DEFAULT_PAGE_SIZE } from '../../../components/common/usePagination.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { DashboardStatCard } from '../overview/AdminOverview.jsx';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { useRecordSessionError } from '../records/AdminRecordsPage.jsx';
import { statusLabel } from '../records/subscriptionPresentation.js';
import { EmployeeDetailsDialog } from './EmployeeDetailsDialog.jsx';
import { EmployeeEditorDialog } from './EmployeeEditorDialog.jsx';
import { EmployeeImportDialog } from './EmployeeImportDialog.jsx';
import { EmployeeStatusDialog } from './EmployeeStatusDialog.jsx';
import { EmployeeTransferDialog } from './EmployeeTransferDialog.jsx';
import { MarkEmployeeExitedDialog } from './MarkEmployeeExitedDialog.jsx';
import { DirectorySearch, FilterSelect, matches } from './OrganizationFilters.jsx';
import { buhLabel, buhNameLabel, employeeCodeLabel } from './organizationPages.js';
import './organization.css';
import './employee-master.css';

// Sort keys the API supports. Designation and Reporting Manager stay sortable although the table no longer shows them.
const columns = [
    ['employeeCode', 'Employee ID'], ['fullName', 'Employee Name'], ['workEmail', 'Official Email'],
    ['buh', 'BUH'], ['division', 'Division'], ['department', 'Department'], ['designation', 'Designation'],
    ['reportingManager', 'Reporting Manager'], ['employmentStatus', 'Employment Status'],
];
const employeeStatusFilters = ['active', 'inactive', 'exited'].map(id => ({ id, label: statusLabel(id) }));
const emptyOrganization = { buhs: [], divisions: [], departments: [] };
const dataColumns = ['Employee', 'BUH', 'Division', 'Department', 'Status', 'Actions'];

function useEmployeeDirectory(query, handleSessionError) {
    const [result, setResult] = useState(null);
    const [directoryVersion, setDirectoryVersion] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        void employeesApi.list(query, controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ query, directoryVersion, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ query, directoryVersion, error: error.message || 'Could not load the employee directory.' });
            }
        });
        return () => controller.abort();
    }, [query, directoryVersion, handleSessionError]);
    useDataRefresh(() => setDirectoryVersion(value => value + 1));

    const loading = result?.query !== query || result?.directoryVersion !== directoryVersion;
    return { data: result?.data, loading, error: !loading && result?.error, refresh: () => setDirectoryVersion(value => value + 1) };
}

function useOrganizationChoices(handleSessionError) {
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void Promise.all([
            organizationApi.listBuhs(signal), organizationApi.listDivisions(signal), organizationApi.listDepartments(signal),
        ]).then(([buhs, divisions, departments]) => {
            if (!signal.aborted) setResult({ attempt, data: { buhs, divisions, departments } });
        }).catch(error => {
            if (!signal.aborted && !handleSessionError(error)) {
                setResult({ attempt, error: error.message || 'Could not load organization choices.' });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);

    useDataRefresh(() => setAttempt(value => value + 1));

    // Loaded choices stay available while they are read again.
    const current = result?.data || result?.attempt === attempt ? result : null;
    return { data: current?.data ?? emptyOrganization, error: current?.error, ready: Boolean(current?.data),
        retry: () => setAttempt(value => value + 1) };
}

function EmployeeMetrics({ summary }) {
    return <dl className="admin-overview__metrics employee-metrics" aria-label="Employee totals">
        <DashboardStatCard label="Total Employees" icon={Users} value={summary?.total}/>
        <DashboardStatCard label="Active Employees" icon={BadgeCheck} value={summary?.active}/>
        <DashboardStatCard label="Inactive Employees" icon={CircleOff} value={summary?.inactive}/>
        <DashboardStatCard label="Exited Employees" icon={LogOut} value={summary?.exited}/>
    </dl>;
}

function EmployeeRow({ employee, employeeCodesHidden, developmentPreview, actions, open }) {
    const { id, fullName, isActive, exitDate } = employee;
    const allowed = action => actions[action] === true && employee.actions?.[action] !== false;
    const button = (mode, label, icon, tone, name = label + ' ' + fullName) => <ActionIconButton icon={icon} label={label}
        tone={tone} aria-haspopup="dialog" aria-label={name} onClick={event => open(mode, event, employee)}/>;
    return <tr key={id}>
        <td><div className="employee-identity">
            <span className="employee-identity__name">{fullName}</span>
            <span className="employee-identity__code">{employeeCodeLabel(employee.employeeCode, developmentPreview, employeeCodesHidden)}</span>
            <span className="employee-identity__email">{employee.workEmail ?? '—'}</span>
        </div></td>
        <td>{buhNameLabel(employee.buh)}</td>
        <td>{employee.division?.divisionName ?? '—'}</td>
        <td>{employee.department?.departmentName ?? '—'}</td>
        <td><span className="admin-records-status-badge" data-status={employee.employmentStatus}>{statusLabel(employee.employmentStatus)}</span></td>
        <td><div className="organization-cell-actions">
            {button('view', 'View', Eye)}
            {allowed('edit') && button('edit', 'Edit', Pencil)}
            {allowed('transfer') && isActive && !exitDate && button('transfer', 'Transfer', ArrowLeftRight)}
            {allowed('deactivate') && isActive && !exitDate && button('deactivate', 'Deactivate', PowerOff, 'danger')}
            {allowed('activate') && !isActive && !exitDate && button('activate', 'Activate', Power)}
            {allowed('markExited') && !exitDate && button('exit', 'Mark Exited', LogOut, 'danger', 'Mark ' + fullName + ' exited')}
        </div></td>
    </tr>;
}

export function EmployeeDirectory() {
    const { session } = useAuth();
    const developmentPreview = session?.developmentPreview === true;
    const employeeCodesHidden = developmentPreview || session?.employeeCodesHidden === true;
    const handleSessionError = useRecordSessionError();
    const [params, setParams] = useSearchParams();
    const latestParams = useRef(params);
    useLayoutEffect(() => { latestParams.current = params; }, [params]);
    const [notice, setNotice] = useState('');
    const [dialog, setDialog] = useState(null);
    const headingId = useId();
    const headingRef = useRef(null);
    const opener = useRef(null);
    const sortColumns = columns.filter(([key]) => !employeeCodesHidden || key !== 'employeeCode');
    const query = useMemo(() => {
        const read = key => params.get(key) ?? '';
        const requestedSort = read('sort');
        const validSort = columns.some(([key]) => requestedSort === key)
            && (!employeeCodesHidden || requestedSort !== 'employeeCode');
        return {
            q: read('q'), buhId: read('buhId'), divisionId: read('divisionId'), departmentId: read('departmentId'),
            status: read('status'), sort: validSort ? requestedSort : 'fullName', direction: read('direction') === 'desc' ? 'desc' : 'asc',
            page: read('page') || 1, pageSize: DEFAULT_PAGE_SIZE,
        };
    }, [params, employeeCodesHidden]);
    const { data, loading, error, refresh } = useEmployeeDirectory(query, handleSessionError);
    const organization = useOrganizationChoices(handleSessionError);
    const { buhs, departments, divisions } = organization.data;
    const divisionChoices = divisions.filter(division => matches(query.buhId, division.buh?.id));
    const departmentChoices = departments.filter(department => matches(query.buhId, department.buh?.id)
        && matches(query.divisionId, department.division?.id));
    const eligibleDepartments = departments.filter(department => department.employeeEligible === true);
    const actions = !developmentPreview && data?.actions ? data.actions : {};
    const filtered = Boolean(query.q || query.status || query.buhId || query.divisionId || query.departmentId);
    const rows = !loading && !error ? data?.items ?? [] : [];
    const pageInfo = data?.pagination;
    const offset = pageInfo ? (pageInfo.page - 1) * pageInfo.pageSize : 0;
    const pagination = pageInfo && {
        page: pageInfo.page, totalPages: pageInfo.totalPages, totalRecords: pageInfo.total,
        firstRecord: rows.length ? offset + 1 : 0, lastRecord: rows.length ? offset + rows.length : 0,
        setPage: page => changeFilter('page', page),
    };

    useLayoutEffect(() => {
        if (dialog || !opener.current) return;
        const trigger = opener.current;
        (trigger.isConnected && !trigger.disabled ? trigger : headingRef.current)?.focus({ preventScroll: true });
        opener.current = null;
    }, [dialog]);

    function updateParams(next) {
        latestParams.current = next;
        setParams(next);
    }

    function changeFilter(field, value) {
        const next = new URLSearchParams(latestParams.current);
        if (value) next.set(field, value);
        else next.delete(field);
        if (field === 'buhId') next.delete('divisionId');
        if (field === 'buhId' || field === 'divisionId') next.delete('departmentId');
        if (field !== 'page') next.delete('page');
        updateParams(next);
    }

    function open(mode, event, employee) {
        opener.current = event.currentTarget;
        setNotice('');
        setDialog({ mode, employee });
    }

    function close() {
        setDialog(null);
    }

    function saved(message) {
        setNotice(message);
        refresh();
    }

    function closeAfterSave(message) {
        close();
        saved(message);
    }

    return <>
        <EmployeeMetrics summary={data?.summary}/>
        <section className="admin-records-card" aria-labelledby={headingId}>
            <div className="admin-records-header">
                <div>
                    <h2 id={headingId} ref={headingRef} tabIndex={-1}>Employee directory</h2>
                    <p>Search employees and review their current organization assignments.</p>
                </div>
                <div className="admin-records-actions">
                    {actions.import && <button type="button" className="admin-records-button" aria-haspopup="dialog"
                        onClick={event => open('import', event)} disabled={!organization.ready}>
                        <Upload size={17} aria-hidden="true"/> Import employees
                    </button>}
                    {actions.add && <button type="button" className="admin-records-button admin-records-primary" aria-haspopup="dialog"
                        onClick={event => open('add', event)} disabled={!organization.ready}>
                        <Plus size={18} aria-hidden="true"/> Add Employee
                    </button>}
                </div>
            </div>
            {developmentPreview && <p className="organization-message" role="status">
                Development Preview uses Employee Codes as temporary passwords. Viewing codes requires a permanent IT Admin sign-in after development password authentication is disabled.
            </p>}
            {!developmentPreview && employeeCodesHidden && <p className="organization-message" role="status">
                Codes are protected while development passwords are enabled. Confirm your permanent Admin login before disabling development password authentication.
            </p>}
            <div className="admin-records-toolbar employee-directory-filters">
                <DirectorySearch query={query.q} label={employeeCodesHidden ? 'Employee name' : 'Employee name, ID or email'}
                    onSearch={value => changeFilter('q', value)}/>
                <FilterSelect label="Filter by BUH" value={query.buhId} options={buhs} labelFor={buhLabel}
                    onChange={value => changeFilter('buhId', value)}/>
                <FilterSelect label="Filter by division" value={query.divisionId} options={divisionChoices} labelFor={division => division.divisionName}
                    onChange={value => changeFilter('divisionId', value)}/>
                <FilterSelect label="Filter by department" value={query.departmentId} options={departmentChoices}
                    labelFor={department => department.departmentName} onChange={value => changeFilter('departmentId', value)}/>
                <FilterSelect label="Filter by employment status" value={query.status} options={employeeStatusFilters}
                    labelFor={status => status.label} onChange={value => changeFilter('status', value)}/>
                <label className="organization-field organization-filter">Sort by
                    <select value={query.sort} onChange={event => changeFilter('sort', event.target.value)}>
                        {sortColumns.map(([key, label]) => <option value={key} key={key}>{label}</option>)}
                    </select>
                </label>
                <label className="organization-field organization-filter">Sort direction
                    <select value={query.direction} onChange={event => changeFilter('direction', event.target.value)}>
                        <option value="asc">Ascending</option><option value="desc">Descending</option>
                    </select>
                </label>
                {filtered && <button className="admin-records-clear" type="button" onClick={() => updateParams(new URLSearchParams())}>Clear search and filters</button>}
            </div>
            {notice && <p className="organization-message" role="status">{notice}</p>}
            {organization.error && <div className="organization-message">
                <p className="organization-error" role="alert">{organization.error}</p>
                <button type="button" className="admin-records-button" onClick={organization.retry}>Retry organization choices</button>
            </div>}
            {error ? <div className="organization-message">
                <p className="organization-error" role="alert">{error}</p>
                <button type="button" className="admin-records-button" onClick={refresh}>Retry loading records</button>
            </div> : <>
                <AdminDataTable headingId={headingId} columns={dataColumns} className="employee-directory-table"
                    loading={loading} serverPagination={pagination}>
                    {rows.map(employee => <EmployeeRow key={employee.id} employee={employee} actions={actions} open={open}
                        developmentPreview={developmentPreview} employeeCodesHidden={employeeCodesHidden}/>)}
                </AdminDataTable>
                {!rows.length && <div className="admin-records-empty" role="status">
                    <span className="admin-records-empty-icon" aria-hidden="true">
                        {loading ? <LoaderCircle className="admin-records-spinner" size={25}/> : <FolderOpen size={25}/>}
                    </span>
                    <p className="admin-records-empty-title">{loading ? 'Loading records...' : filtered
                        ? 'No records match these filters.' : 'No employees found.'}</p>
                </div>}
            </>}
            {dialog?.mode === 'view' && <EmployeeDetailsDialog id={dialog.employee.id} developmentPreview={developmentPreview}
                employeeCodesHidden={employeeCodesHidden} handleSessionError={handleSessionError} onClose={close}/>}
            {(dialog?.mode === 'add' || dialog?.mode === 'edit') && <EmployeeEditorDialog employee={dialog.employee}
                organization={{ buhs, divisions, departments: eligibleDepartments }} organizationReady={organization.ready}
                organizationError={organization.error} retryOrganization={organization.retry}
                defaults={query} developmentPreview={developmentPreview}
                employeeCodesHidden={employeeCodesHidden} handleSessionError={handleSessionError} onClose={close} onSaved={closeAfterSave}/>}
            {dialog?.mode === 'import' && <EmployeeImportDialog departments={eligibleDepartments} onClose={close}
                onSaved={saved} handleSessionError={handleSessionError}/>}
            {dialog?.mode === 'transfer' && <EmployeeTransferDialog employee={dialog.employee} data={organization.data}
                codeLabel={employeeCodeLabel(dialog.employee.employeeCode, developmentPreview, employeeCodesHidden)}
                handleSessionError={handleSessionError} onClose={close} onSaved={() => closeAfterSave('Employee transfer recorded.')}/>}
            {dialog?.mode === 'exit' && <MarkEmployeeExitedDialog employee={dialog.employee}
                handleSessionError={handleSessionError} onClose={close} onSaved={item => closeAfterSave(item.flaggedAllocations
                    ? 'Employee exit recorded. Outstanding licenses are in Exit Queue.' : 'Employee exit recorded.')}/>}
            {(dialog?.mode === 'activate' || dialog?.mode === 'deactivate') && <EmployeeStatusDialog employee={dialog.employee}
                deactivate={dialog.mode === 'deactivate'} handleSessionError={handleSessionError} onClose={close} onSaved={closeAfterSave}/>}
        </section>
    </>;
}
