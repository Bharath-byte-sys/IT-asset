import { BadgeCheck, Building2, CircleOff, FolderOpen, LoaderCircle, Plus, Power, PowerOff } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { organizationApi } from '../../../api/organization.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { DEFAULT_PAGE_SIZE } from '../../../components/common/usePagination.js';
import { DashboardStatCard } from '../overview/AdminOverview.jsx';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { FilterControls, RecordActions, SearchBar, useRecordSessionError } from '../records/AdminRecordsPage.jsx';
import { recordPages } from '../records/recordPages.js';
import { displayedValue, statusLabel } from '../records/subscriptionPresentation.js';
import { CostCenterDialog } from './CostCenterDialog.jsx';
import { CostCenterOrganizationFields } from './CostCenterOrganizationFields.jsx';
import { buhNameLabel } from './organizationPages.js';
import './organization.css';
import './cost-centers.css';

const { heading, subject, description, columns, filter, primaryAction } = recordPages['cost-centers'];
const initialQuery = { q: '', status: '', buhId: '', divisionId: '', departmentId: '', page: 1, pageSize: DEFAULT_PAGE_SIZE };

function CostCenterSummary({ summary }) {
    return <dl className="admin-overview__metrics cost-center-summary" aria-label="Cost center totals">
        <DashboardStatCard label="Total Cost Centers" icon={Building2} value={summary?.total}/>
        <DashboardStatCard label="Active Cost Centers" icon={BadgeCheck} value={summary?.active}/>
        <DashboardStatCard label="Inactive Cost Centers" icon={CircleOff} value={summary?.inactive}/>
    </dl>;
}

export function CostCenterPage() {
    const headingId = useId();
    const feedbackId = useId();
    const searchRef = useRef(null);
    const opener = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [query, setQuery] = useState(initialQuery);
    const [input, setInput] = useState('');
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [organization, setOrganization] = useState(null);
    const [organizationAttempt, setOrganizationAttempt] = useState(0);
    const [dialog, setDialog] = useState(null);
    const [notice, setNotice] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        void organizationApi.listCostCenters(controller.signal, query).then(data => {
            if (!controller.signal.aborted) setResult({ query, attempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ query, attempt, error: error.message || 'Could not load cost centers.' });
            }
        });
        return () => controller.abort();
    }, [query, attempt, handleSessionError]);

    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        void Promise.all([
            organizationApi.listBuhs(signal), organizationApi.listDivisions(signal), organizationApi.listDepartments(signal),
        ]).then(([buhs, divisions, departments]) => {
            if (!signal.aborted) setOrganization({ data: { buhs, divisions, departments } });
        }).catch(error => {
            if (!signal.aborted && !handleSessionError(error)) {
                setOrganization({ error: error.message || 'Could not load organization choices.' });
            }
        });
        return () => controller.abort();
    }, [organizationAttempt, handleSessionError]);
    useDataRefresh(() => {
        setAttempt(current => current + 1);
        setOrganizationAttempt(current => current + 1);
    });

    const loading = result?.query !== query || result?.attempt !== attempt;
    const error = !loading && result?.error;
    const data = result?.data;
    const canEdit = data?.actions?.edit === true;
    const rows = loading || error ? [] : data?.items ?? [];
    const hasFilters = Boolean(query.q || query.status || query.buhId || query.divisionId || query.departmentId);
    const pageInfo = data?.pagination;
    const pagination = pageInfo ? {
        page: pageInfo.page, totalPages: pageInfo.totalPages, totalRecords: pageInfo.total,
        firstRecord: rows.length ? (pageInfo.page - 1) * pageInfo.pageSize + 1 : 0,
        lastRecord: rows.length ? (pageInfo.page - 1) * pageInfo.pageSize + rows.length : 0,
        setPage: page => setQuery(current => ({ ...current, page })),
    } : undefined;

    function updateFilters(next) {
        setQuery(current => ({ ...current, ...next, page: 1 }));
    }
    function retryOrganization() {
        setOrganization(null);
        setOrganizationAttempt(current => current + 1);
    }
    function open(mode, event, center) {
        opener.current = event.currentTarget;
        setNotice('');
        setDialog({ mode, center });
    }
    function close() {
        setDialog(null);
        const trigger = opener.current;
        (trigger?.isConnected ? trigger : searchRef.current)?.focus({ preventScroll: true });
    }
    function saved(message) {
        close();
        setNotice(message);
        setAttempt(current => current + 1);
    }

    return <>
        <CostCenterSummary summary={data?.summary}/>
        <section className="admin-records-card" aria-labelledby={headingId}>
            <div className="admin-records-header">
                <div><h2 id={headingId}>{heading}</h2><p>{description}</p></div>
                {canEdit && <button type="button" className="admin-records-button admin-records-primary" aria-haspopup="dialog"
                    onClick={event => open('add', event)}>
                    <Plus size={18} aria-hidden="true"/> {primaryAction}
                </button>}
            </div>
            <div className="admin-records-toolbar">
                <SearchBar subject={subject} input={input} inputRef={searchRef} onInput={setInput}
                    onSubmit={event => { event.preventDefault(); updateFilters({ q: input.trim() }); }}/>
                <FilterControls filter={filter} value={statusLabel(query.status) ?? ''}
                    onChange={status => updateFilters({ status: status.toLowerCase() })}>
                    <CostCenterOrganizationFields value={query} onChange={updateFilters} organization={organization?.data}/>
                    {organization?.error && <div>
                        <p role="alert">{organization.error}</p>
                        <button type="button" className="admin-records-button" onClick={retryOrganization}>Retry organization choices</button>
                    </div>}
                </FilterControls>
                {(input || hasFilters) && <button type="button" className="admin-records-clear" onClick={() => {
                    setInput('');
                    setQuery(initialQuery);
                    searchRef.current?.focus();
                }}>Clear search and filters</button>}
            </div>
            {notice && <p className="admin-records-save-status" role="status">{notice}</p>}
            <AdminDataTable headingId={headingId} columns={columns} className="cost-center-table" loading={loading}
                descriptionId={rows.length ? undefined : feedbackId} serverPagination={pagination}>
                {rows.map(center => {
                    const action = center.status === 'active' ? 'Deactivate' : 'Activate';
                    return <tr key={center.id}>
                        <td>{center.costCenterCode}</td>
                        <td>{center.costCenterName}</td>
                        <td>{buhNameLabel(center.buh)}</td>
                        <td>{displayedValue(center.division?.divisionName)}</td>
                        <td>{displayedValue(center.department?.departmentName)}</td>
                        <td><span className="admin-records-status-badge" data-status={center.status}>{statusLabel(center.status)}</span></td>
                        <td><div className="admin-records-actions admin-records-nowrap-actions">
                            <RecordActions name={center.costCenterName} canEdit={canEdit} showEdit={canEdit}
                                onView={event => open('view', event, center)} onEdit={event => open('edit', event, center)}/>
                            {canEdit && <ActionIconButton icon={action === 'Activate' ? Power : PowerOff} label={action}
                                tone={action === 'Deactivate' ? 'danger' : 'default'} aria-haspopup="dialog"
                                aria-label={action + ' ' + center.costCenterName} onClick={event => open('status', event, center)}/>}
                        </div></td>
                    </tr>;
                })}
            </AdminDataTable>
            {error ? <div className="admin-records-empty" id={feedbackId}>
                <p className="admin-records-empty-title" role="alert">{error}</p>
                <button type="button" className="admin-records-button" onClick={() => setAttempt(current => current + 1)}>Retry</button>
            </div> : !rows.length && <div className="admin-records-empty" id={feedbackId} role="status">
                <span className="admin-records-empty-icon" aria-hidden="true">
                    {loading ? <LoaderCircle className="admin-records-spinner" size={25}/> : <FolderOpen size={25}/>}
                </span>
                <p className="admin-records-empty-title">{loading ? 'Loading cost centers...' : hasFilters
                    ? 'No records match your search or filters.' : 'No company cost centers added yet'}</p>
                {!loading && !hasFilters && <>
                    <p className="cost-center-empty-text">Cost centers link departments to subscription spend. Archived sample centers are hidden.</p>
                    {canEdit && <button type="button" className="admin-records-button admin-records-primary" aria-haspopup="dialog"
                        onClick={event => open('add', event)}>
                        <Plus size={18} aria-hidden="true"/> {primaryAction}
                    </button>}
                </>}
            </div>}
            {dialog && <CostCenterDialog {...dialog} organization={organization} retryOrganization={retryOrganization}
                onClose={close} onSaved={saved} handleSessionError={handleSessionError}/>}
        </section>
    </>;
}
