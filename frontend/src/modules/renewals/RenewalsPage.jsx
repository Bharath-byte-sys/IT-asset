import { Eye } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { renewalsApi } from '../../api/renewals.api.js';
import { useDataRefresh } from '../../api/data-changes.js';
import { DEFAULT_PAGE_SIZE } from '../../components/common/usePagination.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { dashboardDestination, queryChoice } from '../dashboard/dashboard-destination.js';
import { RenewalDetailsDialog } from './RenewalDetailsDialog.jsx';
import { renewalFields, renewalStatuses, renewalValue } from './renewals-presentation.js';
import './renewals.css';

const windows = [
    ['', 'All renewals'], ['7', 'Due in 7 days', 'dueWithin7'], ['15', 'Due in 15 days', 'dueWithin15'],
    ['30', 'Due in 30 days', 'dueWithin30'], ['60', 'Due in 60 days', 'dueWithin60'],
    ['expired', 'Expired', 'expired'], ['auto', 'Auto-renewal enabled', 'autoRenewal'],
];
const columns = ['Subscription Name', 'Vendor', ...renewalFields.map(([label]) => label), 'Actions'];
const emptyFilters = { q: '', renewalStatus: '', from: '', to: '' };

function filterQuery({ filters, window, page }) {
    const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
    if (window === 'expired') params.renewalStatus = 'expired';
    else if (window === 'auto') params.autoRenewal = 'true';
    else if (window) params.days = window;
    return { ...params, page, pageSize: DEFAULT_PAGE_SIZE };
}

function RenewalFilters({ draft, window, onChange, onApply }) {
    const invalid = Boolean(draft.from && draft.to && draft.to < draft.from);
    return <form className="subscription-form renewal-filters" onSubmit={event => {
        event.preventDefault();
        if (!invalid) onApply();
    }}>
        <div className="renewal-filter-grid">
            <label>Search renewals
                <input type="search" value={draft.q} maxLength={255} onChange={event => onChange('q', event.target.value)}/>
            </label>
            <label>Renewal status
                <select value={window === 'expired' ? 'expired' : draft.renewalStatus} disabled={window === 'expired'}
                    onChange={event => onChange('renewalStatus', event.target.value)}>
                    <option value="">All statuses</option>
                    {Object.entries(renewalStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
            </label>
            <label>From date
                <input type="date" value={draft.from} max={draft.to || undefined} aria-invalid={invalid || undefined}
                    onChange={event => onChange('from', event.target.value)}/>
            </label>
            <label>Through date
                <input type="date" value={draft.to} min={draft.from || undefined} aria-invalid={invalid || undefined}
                    onChange={event => onChange('to', event.target.value)}/>
            </label>
        </div>
        {invalid && <p role="alert">Through date must be on or after From date.</p>}
        <button type="submit" className="admin-records-button admin-records-primary" disabled={invalid}>Apply filters</button>
    </form>;
}

function RenewalForecast({ amounts }) {
    return <div className="renewal-forecast">
        <strong>Expected renewal expenditure</strong>
        {amounts?.length ? <ul>{amounts.map(({ currency, amount }) =>
            <li key={currency}>{formatFinanceMoney(currency, amount) ?? 'Unavailable'}</li>)}</ul>
            : <p>No expected renewal costs recorded for this selection.</p>}
    </div>;
}

function RenewalRow({ item, onView }) {
    return <tr>
        <td>{renewalValue(item.subscriptionName)}</td>
        <td>{renewalValue(item.vendorName)}</td>
        {renewalFields.map(([label, value]) => <td key={label}>
            {label === 'Renewal Status' ? <span className="admin-records-status-badge">{renewalValue(value(item))}</span>
                : renewalValue(value(item))}
            {label === 'Renewal Date' && item.overdue && <small className="renewal-row-note renewal-row-overdue">Overdue</small>}
            {label === 'Renewal Date' && item.reminderDue && <small className="renewal-row-note">Reminder due</small>}
            {label === 'Renewal Status' && item.expired && item.renewalStatus !== 'expired' &&
                <small className="renewal-row-note">Contract expired</small>}
        </td>)}
        <td><ActionIconButton icon={Eye} label="View" aria-haspopup="dialog"
            aria-label={'View renewal for ' + item.subscriptionName} onClick={event => onView(item, event.currentTarget)}/></td>
    </tr>;
}

export function RenewalsPage({ workspace }) {
    const [params, setParams] = useSearchParams();
    const scope = dashboardDestination(params);
    const query = (params.get('q') ?? '').trim().slice(0, 255);
    const window = queryChoice(params, 'days', ['7', '15', '30', '60']) ||
        queryChoice(params, 'renewalStatus', ['expired']);
    return <RenewalSelection key={JSON.stringify([scope, window, query])} workspace={workspace} scope={scope} window={window}
        query={query} onClear={() => setParams(query ? { q: query } : {})}/>;
}

function RenewalSelection({ workspace, scope, window, query, onClear }) {
    const heading = useId();
    const headingElement = useRef(null);
    const opener = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [draft, setDraft] = useState(() => ({ ...emptyFilters, ...scope, q: query }));
    const [request, setRequest] = useState(() => ({ page: 1, window, filters: draft }));
    const [result, setResult] = useState(null);
    const [selection, setSelection] = useState(null);
    const [notice, setNotice] = useState('');
    const response = result?.request === request ? result : null;
    const data = response?.data;
    const pagination = data?.pagination;
    const denied = response?.error?.status === 403;

    useEffect(() => {
        const controller = new AbortController();
        void renewalsApi.list(filterQuery(request), controller.signal).then(schedule => {
            if (!controller.signal.aborted) setResult({ request, data: schedule });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ request, error });
        });
        return () => controller.abort();
    }, [handleSessionError, request]);
    useDataRefresh(() => setRequest(current => ({ ...current })));

    function closeDetails() {
        setSelection(null);
        const target = opener.current?.isConnected ? opener.current : headingElement.current;
        target?.focus({ preventScroll: true });
    }

    function saved(message) {
        closeDetails();
        requestAnimationFrame(() => headingElement.current?.focus({ preventScroll: true }));
        setNotice(message);
        setRequest(current => ({ ...current }));
    }

    const serverPagination = pagination && {
        page: pagination.page, totalPages: pagination.totalPages, totalRecords: pagination.total,
        firstRecord: data.items.length ? (pagination.page - 1) * pagination.pageSize + 1 : 0,
        lastRecord: (pagination.page - 1) * pagination.pageSize + data.items.length,
        setPage: page => setRequest(current => ({ ...current, page })),
    };

    return <section className="admin-records-card renewal-schedule" aria-labelledby={heading} aria-busy={!response || undefined}>
        <div className="admin-records-header">
            <div><h2 id={heading} ref={headingElement} tabIndex={-1}>Renewal schedule</h2>
                <p>Expected renewal costs are forecasts in recorded currencies{data?.asOf ? ' \u00b7 ' + data.asOf + ' UTC' : ''}.</p>
            </div>
        </div>
        {!denied && <>
            {(Object.keys(scope).length > 0 || window) && <p className="admin-records-save-status">
                Portfolio filters from the IT Dashboard are applied.{' '}
                <button className="admin-records-clear" type="button" onClick={onClear}>Clear dashboard filters</button>
            </p>}
            <div className="renewal-windows" role="group" aria-label="Renewal windows">
                {windows.map(([value, label, count]) => <button className="admin-records-button" type="button" key={value}
                    aria-pressed={request.window === value}
                    aria-describedby={count && data ? heading + '-' + count : undefined}
                    onClick={() => setRequest(current => ({ ...current, page: 1, window: value }))}>
                    {label}{count && <small id={heading + '-' + count} aria-hidden="true">{data?.summary[count] ?? '\u2014'}</small>}
                </button>)}
            </div>
            <RenewalFilters draft={draft} window={request.window}
                onChange={(key, value) => setDraft(current => ({ ...current, [key]: value }))}
                onApply={() => setRequest(current => ({ ...current, page: 1, filters: { ...draft, q: draft.q.trim() } }))}/>
        </>}
        {notice && <p className="admin-records-save-status" role="status">{notice}</p>}
        {response?.error && <div className="admin-records-empty" role="alert">
            <p>{denied ? 'You do not have permission to view renewals.' : response.error.message}</p>
            {!denied && <button type="button" className="admin-records-button"
                onClick={() => setRequest(current => ({ ...current }))}>Retry</button>}
        </div>}
        {!response?.error && <AdminDataTable headingId={heading} columns={columns} className="renewal-table"
            loading={!response} serverPagination={serverPagination}>
            {(data?.items ?? []).map(item => <RenewalRow key={item.termId} item={item} onView={(record, button) => {
                opener.current = button;
                setSelection(record);
            }}/>)}
        </AdminDataTable>}
        {!response && <p className="admin-records-empty" role="status">Loading renewals&hellip;</p>}
        {data && !data.items.length && <p className="admin-records-empty">No renewals match the selected filters.</p>}
        {data && <RenewalForecast amounts={data.summary.expectedByCurrency}/>}
        {selection && <RenewalDetailsDialog selection={selection} onClose={closeDetails} onSaved={saved}
            handleSessionError={handleSessionError} workspace={workspace}/>}
    </section>;
}
