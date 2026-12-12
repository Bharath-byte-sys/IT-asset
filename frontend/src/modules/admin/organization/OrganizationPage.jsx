import { Building2, Eye, FolderOpen, LoaderCircle, Pencil, Plus, Power, PowerOff, UserPlus, Users } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../../api/client.js';
import { organizationApi } from '../../../api/organization.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { adminHome } from '../admin-navigation.js';
import { statusLabel } from '../records/subscriptionPresentation.js';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { BuhDetails } from './BuhDetails.jsx';
import { OrganizationEditor } from './OrganizationEditor.jsx';
import { DepartmentStatusDialog } from './DepartmentStatusDialog.jsx';
import { EmployeeDirectory } from './EmployeeDirectory.jsx';
import { DirectorySearch, FilterSelect, matches } from './OrganizationFilters.jsx';
import {
    buhDirectoryLabel, buhHeadEmployeeCodeLabel, buhLabel,
    headEmployeeLabel, organizationCodeLabel, organizationPages,
} from './organizationPages.js';
import './organization.css';

const resourcesForPage = {
    buh: ['buhDirectory', 'employees'],
    divisions: ['buhs', 'divisionDirectory'],
    departments: ['buhs', 'divisions', 'departmentDirectory'],
};
const loaders = {
    buhDirectory: organizationApi.listBuhDirectory,
    divisionDirectory: organizationApi.listDivisionDirectory,
    departmentDirectory: organizationApi.listDepartmentDirectory,
    buhs: organizationApi.listBuhs,
    divisions: organizationApi.listDivisions,
    departments: organizationApi.listDepartments,
    employees: organizationApi.listEmployees,
};
const emptyResources = { buhs: [], divisions: [], departments: [], employees: [] };

function useResources(page, handleSessionError) {
    const [result, setResult] = useState({ status: 'loading', data: emptyResources });
    const [version, setVersion] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const requests = resourcesForPage[page].map(async key => [key, await loaders[key](controller.signal)]);
        void Promise.all(requests).then(entries => {
            if (!controller.signal.aborted) {
                const { buhDirectory, divisionDirectory, departmentDirectory, ...loaded } = Object.fromEntries(entries);
                const data = { ...emptyResources, ...loaded };
                const directory = buhDirectory ?? divisionDirectory ?? departmentDirectory;
                const resource = buhDirectory ? 'buhs' : divisionDirectory ? 'divisions' : 'departments';
                data[resource] = directory.items;
                data.actions = directory.actions;
                setResult({ status: 'ready', data });
            }
        }, error => {
            if (controller.signal.aborted || handleSessionError(error)) return;
            setResult({
                status: 'error',
                data: emptyResources,
                error: error?.message || 'Could not load the directory.',
            });
        });
        return () => controller.abort();
    }, [page, version, handleSessionError]);
    useDataRefresh(() => setVersion(current => current + 1));

    function refresh() {
        setResult(current => ({ ...current, status: 'loading' }));
        setVersion(current => current + 1);
    }

    return { ...result, refresh };
}

const buhStatuses = [{ id: 'Active' }, { id: 'Inactive' }];

function selectRows(page, data, filters, employeeCodesHidden) {
    if (page === 'buh') {
        const query = filters.q.toLowerCase();
        return data.buhs.filter(buh => matches(filters.buhStatus, buh.status)
            && (!query || [buh.headEmployee?.fullName,
                ...(employeeCodesHidden ? [] : [buh.buhCode, buh.headEmployee?.employeeCode])]
                .some(value => value?.toLowerCase().includes(query))));
    }
    if (page === 'divisions') return data.divisions.filter(division => matches(filters.buhId, division.buh?.id));
    return data.departments.filter(department => matches(filters.buhId, department.buh?.id)
        && matches(filters.divisionId, department.division?.id));
}

function OrganizationRow({ page, item, edit, view, updateStatus, home, disabled, developmentPreview, employeeCodesHidden }) {
    const name = page === 'buh' ? buhDirectoryLabel(item)
        : item.divisionName ?? item.departmentName;
    const viewButton = view && <ActionIconButton icon={Eye} label="View" aria-haspopup="dialog"
        aria-label={'View ' + name} onClick={event => view(item.id, event.currentTarget)} disabled={disabled}/>;
    const needsOwner = page === 'divisions' && item.buh === null;
    const editButton = edit && <ActionIconButton icon={Pencil} label="Edit" aria-haspopup="dialog"
        aria-label={'Edit ' + name} onClick={event => edit(item, event.currentTarget)} disabled={disabled}/>;
    const assignButton = edit && needsOwner && <ActionIconButton icon={UserPlus} label="Assign BUH" aria-haspopup="dialog"
        aria-label={'Assign BUH to ' + name} onClick={event => edit(item, event.currentTarget, 'assignOwner')} disabled={disabled}/>;
    const statusAction = item.status === 'inactive' ? 'Activate' : 'Deactivate';
    const statusBadge = <span className="organization-status-badge">{statusLabel(item.status) ?? 'Unknown'}</span>;
    const statusButton = updateStatus && ['active', 'inactive'].includes(item.status) && <ActionIconButton
        icon={statusAction === 'Activate' ? Power : PowerOff} label={statusAction} tone={statusAction === 'Deactivate' ? 'danger' : 'default'}
        aria-haspopup="dialog" aria-label={statusAction + ' ' + name} disabled={disabled}
        onClick={event => updateStatus(item, event.currentTarget, 'status')}/>;
    if (page === 'buh') {
        return <tr>
            <td>{employeeCodesHidden
                ? organizationCodeLabel(null, developmentPreview, true)
                : buhHeadEmployeeCodeLabel(item.headEmployee)}</td>
            <td>{item.headEmployee?.fullName ?? '—'}</td>
            <td>{item.headDivision ? (
                <span className="organization-division-badge">{item.headDivision.divisionName}</span>
            ) : '—'}</td>
            <td><span className="organization-status-badge">{item.status}</span></td>
            <td><div className="organization-cell-actions">
                {viewButton}
                {editButton}
            </div></td>
        </tr>;
    }
    if (page === 'divisions') {
        return <tr>
            <td>{item.divisionName}</td>
            <td>{buhLabel(item.buh)}</td>
            <td>{headEmployeeLabel(item.headEmployee)}</td>
            <td>{statusBadge}</td>
            <td><div className="organization-cell-actions">
                <ActionIconButton icon={Building2} label="Departments" to={home + '/organization/departments?divisionId=' + item.id}
                    aria-label={'View departments in ' + item.divisionName}/>
                {editButton}
                {assignButton}
                {statusButton}
            </div></td>
        </tr>;
    }
    if (page === 'departments') {
        return <tr>
            <td>{item.departmentName}</td>
            <td>{item.division?.divisionName ?? '—'}</td>
            <td>{buhLabel(item.buh)}</td>
            <td>{headEmployeeLabel(item.headEmployee)}</td>
            <td>{statusBadge}</td>
            <td><div className="organization-cell-actions">
                <ActionIconButton icon={Users} label="Employees" to={home + '/organization/employees?departmentId=' + item.id}
                    aria-label={'View employees in ' + item.departmentName}/>
                {editButton}
                {statusButton}
            </div></td>
        </tr>;
    }
}

function OrganizationDirectory({ page, home }) {
    const { clearSession, checkSession, session } = useAuth();
    const developmentPreview = session?.developmentPreview === true;
    const employeeCodesHidden = developmentPreview || session?.employeeCodesHidden === true;
    const handleSessionError = useCallback(error => {
        if (!(error instanceof ApiError)) return false;
        if (error.status === 401) {
            clearSession('expired');
            return true;
        }
        if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
            checkSession();
            return true;
        }
        return false;
    }, [clearSession, checkSession]);

    const { data, status, error, refresh } = useResources(page, handleSessionError);
    const [params, setParams] = useSearchParams();
    const { pathname } = useLocation();
    const [editing, setEditing] = useState(null);
    const [viewingId, setViewingId] = useState(null);
    const [notice, setNotice] = useState('');
    const opener = useRef(null);
    const headingId = useId();
    const headingRef = useRef(null);
    const definition = organizationPages[page];
    const canEdit = !developmentPreview && data.actions?.edit === true;
    const showPrimary = definition.primaryAction && canEdit;
    const filters = {
        buhId: params.get('buhId') ?? '',
        divisionId: params.get('divisionId') ?? '',
        q: params.get('q') ?? '',
        buhStatus: page === 'buh' && buhStatuses.some(option => option.id === params.get('status')) ? params.get('status') : '',
    };
    const filtered = Object.values(filters).some(Boolean);
    const rows = selectRows(page, data, filters, employeeCodesHidden);
    const divisions = data.divisions.filter(division => matches(filters.buhId, division.buh?.id));

    useLayoutEffect(() => {
        if (!editing && viewingId === null && opener.current) {
            const trigger = opener.current;
            (trigger.isConnected && !trigger.disabled ? trigger : headingRef.current)?.focus();
            opener.current = null;
        }
    }, [editing, viewingId]);

    function changeFilter(name, value) {
        // Browser history can advance before the router finishes rendering a filter change.
        const current = window.location.pathname === pathname ? window.location.search : params;
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        if (name === 'buhId') next.delete('divisionId');
        setParams(next);
    }

    function openEditor(record, trigger, mode = 'edit') {
        opener.current = trigger;
        setNotice('');
        setEditing({ record, mode });
    }

    function viewRecord(id, trigger) {
        opener.current = trigger;
        setViewingId(id);
    }

    function recordSaved(message) {
        setEditing(null);
        setNotice(message);
        refresh();
    }

    return (
        <section className="admin-records-card" aria-labelledby={headingId}>
            <div className="admin-records-header">
                <div>
                    <h2 id={headingId} ref={headingRef} tabIndex={-1}>{definition.heading}</h2>
                    <p>{definition.description}</p>
                    {definition.helper && <p>{definition.helper}</p>}
                </div>
                {showPrimary && (
                    <button className="admin-records-button admin-records-primary" type="button" aria-haspopup="dialog"
                        disabled={status !== 'ready' || (page === 'departments' && !data.divisions.length)}
                        onClick={event => openEditor(null, event.currentTarget)}>
                        <Plus size={18} aria-hidden="true"/> {definition.primaryAction}
                    </button>
                )}
            </div>

            {!developmentPreview && employeeCodesHidden && <p className="organization-message" role="status">
                Codes are protected while development passwords are enabled. Confirm your permanent Admin login before disabling development password authentication.
            </p>}
            <div className="admin-records-toolbar">
                {page === 'buh' ? <>
                    <DirectorySearch label={employeeCodesHidden ? 'Assigned BUH head' : 'BUH code, head name or employee code'}
                        query={filters.q} onSearch={value => changeFilter('q', value)}/>
                    <FilterSelect label="Filter by status" value={filters.buhStatus} options={buhStatuses}
                        labelFor={status => status.id} onChange={value => changeFilter('status', value)}/>
                </> : <>
                    <FilterSelect label="Filter by BUH" value={filters.buhId} options={data.buhs}
                        labelFor={buhLabel} onChange={value => changeFilter('buhId', value)}/>
                    {page !== 'divisions' && <FilterSelect label="Filter by division"
                        value={filters.divisionId} options={divisions} labelFor={division => division.divisionName}
                        onChange={value => changeFilter('divisionId', value)}/>}
                </>}
                {filtered && <button className="admin-records-clear" type="button" onClick={() => setParams({})}>
                    Clear search and filters
                </button>}
            </div>

            {notice && <p className="organization-message" role="status">{notice}</p>}
            {status === 'error' && <div className="organization-message">
                <p className="organization-error" role="alert">{error}</p>
                <button type="button" className="admin-records-button" onClick={refresh}>Retry loading records</button>
            </div>}

            {status !== 'error' && <AdminDataTable headingId={headingId} columns={definition.columns}
                className={page === 'buh' ? 'organization-buh-table' : undefined}
                loading={status === 'loading'} paginationKey={JSON.stringify(filters)}>
                {rows.map(item => <OrganizationRow key={item.id} item={item} page={page} edit={canEdit ? openEditor : undefined}
                    view={page === 'buh' ? viewRecord : undefined} home={home}
                    updateStatus={canEdit && page !== 'buh' ? openEditor : undefined} disabled={status !== 'ready'} developmentPreview={developmentPreview} employeeCodesHidden={employeeCodesHidden}/>)}
            </AdminDataTable>}
            {status === 'loading' && !rows.length && (
                <div className="admin-records-empty" role="status">
                    <span className="admin-records-empty-icon" aria-hidden="true"><LoaderCircle className="admin-records-spinner" size={25}/></span>
                    <p className="admin-records-empty-title">Loading records...</p>
                </div>
            )}
            {status === 'ready' && !rows.length && (
                <div className="admin-records-empty" role="status">
                    <span className="admin-records-empty-icon" aria-hidden="true"><FolderOpen size={25}/></span>
                    <p className="admin-records-empty-title">{filtered ? 'No records match these filters.' : definition.empty}</p>
                </div>
            )}

            {page === 'buh' && viewingId !== null && <BuhDetails key={viewingId} id={viewingId} handleSessionError={handleSessionError}
                onClose={() => setViewingId(null)} onAssigned={refresh} home={home} readOnly={!canEdit} developmentPreview={developmentPreview} employeeCodesHidden={employeeCodesHidden}/>}
            {canEdit && editing?.mode === 'status' && <DepartmentStatusDialog page={page} record={editing.record}
                onClose={() => setEditing(null)} onSaved={recordSaved} handleSessionError={handleSessionError}/>}
            {canEdit && editing && editing.mode !== 'status' && <OrganizationEditor employeeCodesHidden={employeeCodesHidden}
                page={page} record={editing.record} mode={editing.mode} data={data} defaultDivisionId={filters.divisionId}
                onClose={() => setEditing(null)} onSaved={recordSaved} handleSessionError={handleSessionError}/>}
        </section>
    );
}

export function OrganizationPage({ page, home = adminHome }) {
    return page === 'employees' ? <EmployeeDirectory/> : <OrganizationDirectory page={page} home={home}/>;
}
