import { Eye, FolderOpen, LoaderCircle, Pencil, Plus, Power, PowerOff } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError } from '../../../api/client.js';
import { vendorApi } from '../../../api/vendor.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { dashboardDestination, queryChoice } from '../../dashboard/dashboard-destination.js';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { FilterControls, SearchBar } from '../records/AdminRecordsPage.jsx';
import { recordPages } from '../records/recordPages.js';
import { VendorDialog } from './VendorDialog.jsx';
import { MonthlyCost } from './MonthlyCost.jsx';
import { monthlyCostState, preferredContact, statusLabel, vendorCategories, vendorText } from './vendorValues.js';
import '../records/records.css';
import './vendors.css';

const { columns, description, filter, heading, subject } = recordPages.vendors;
const uncategorized = 'Not provided';
const costColumn = columns.indexOf('Monthly Cost');

function vendorRow(vendor) {
    const contact = preferredContact(vendor.contacts);
    const values = [
        vendor.vendorName, vendor.vendorCategory, contact?.contactName, contact?.contactEmail,
        vendor.subscriptionCount, monthlyCostState(vendor).text,
    ];
    return { vendor, contact, values };
}

export function VendorsPage({ workspace }) {
    const [params, setParams] = useSearchParams();
    const scope = dashboardDestination(params, 'subscriptionStatus');
    const status = queryChoice(params, 'status', ['active', 'inactive']);
    const selection = { ...scope, ...(status && { status }) };
    return <VendorDirectory key={JSON.stringify(selection)} workspace={workspace} selection={selection} setParams={setParams}/>;
}

function VendorDirectory({ workspace, selection, setParams }) {
    const { clearSession, checkSession } = useAuth();
    const headingId = useId();
    const feedbackId = useId();
    const searchRef = useRef(null);
    const triggerRef = useRef(null);
    const [state, setState] = useState({ items: [], loading: true, canEdit: false, error: '' });
    const [attempt, setAttempt] = useState(0);
    const [input, setInput] = useState('');
    const [query, setQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState(selection.status ? statusLabel(selection.status) : '');
    const [categoryFilter, setCategoryFilter] = useState('');
    const categoryFilterId = useId();
    const [dialog, setDialog] = useState(null);
    const [notice, setNotice] = useState('');
    const { items, loading, error } = state;
    const canEdit = workspace !== 'manager' && state.canEdit;
    const categoryOptions = [...vendorCategories,
        ...new Set(items.map(vendor => vendor.vendorCategory?.trim()).filter(value => value && !vendorCategories.includes(value))),
        uncategorized];

    const handleSessionError = useCallback(failure => {
        if (!(failure instanceof ApiError)) return false;
        if (failure.status === 401) {
            clearSession('expired');
            return true;
        }
        if (failure.code === 'PASSWORD_CHANGE_REQUIRED') {
            checkSession();
            return true;
        }
        return false;
    }, [checkSession, clearSession]);

    useEffect(() => {
        const controller = new AbortController();
        void vendorApi.listVendorDirectory(controller.signal, selection).then(({ items, actions }) => {
            if (!controller.signal.aborted) {
                setState({ items, loading: false, canEdit: actions?.edit === true, error: '' });
            }
        }, failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) {
                setState({ items: [], loading: false, canEdit: false, error: failure.message });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, selection]);
    useDataRefresh(() => setAttempt(current => current + 1));

    const rows = items.map(vendorRow)
        .filter(({ vendor, contact, values }) => (!statusFilter || statusLabel(vendor.status) === statusFilter)
            && (!categoryFilter || (categoryFilter === uncategorized ? !vendor.vendorCategory?.trim() : vendor.vendorCategory === categoryFilter))
            && (!query || String(vendor.id) === query || [...values, vendor.website, contact?.contactPhone]
                .some(value => String(value ?? '').toLowerCase().includes(query))));

    function reload() {
        setState(current => ({ ...current, loading: true, error: '' }));
        setAttempt(current => current + 1);
    }

    function open(mode, trigger, vendor) {
        triggerRef.current = trigger;
        setNotice('');
        setDialog({ mode, vendor });
    }

    function close() {
        setDialog(null);
        requestAnimationFrame(() => {
            const trigger = triggerRef.current;
            (trigger?.isConnected ? trigger : searchRef.current)?.focus({ preventScroll: true });
        });
    }

    function saved(message) {
        close();
        setNotice(message);
        reload();
    }

    function clear() {
        setInput('');
        setQuery('');
        setStatusFilter('');
        setCategoryFilter('');
        if (Object.keys(selection).length) setParams({});
        searchRef.current?.focus();
    }

    function changeStatus(value) {
        if (selection.status) {
            const next = new URLSearchParams(selection);
            if (value) next.set('status', value.toLowerCase());
            else next.delete('status');
            setParams(next);
        } else setStatusFilter(value);
    }

    return (
        <section className="admin-records-card" aria-labelledby={headingId}>
            <div className="admin-records-header">
                <div><h2 id={headingId}>{heading}</h2><p>{description}</p></div>
                {canEdit && <button type="button" className="admin-records-button admin-records-primary" aria-haspopup="dialog"
                    onClick={event => open('add', event.currentTarget)}>
                    <Plus size={18} aria-hidden="true"/> Add Vendor
                </button>}
            </div>
            <div className="admin-records-toolbar">
                <SearchBar subject={subject} input={input} inputRef={searchRef} onInput={setInput}
                    onSubmit={event => { event.preventDefault(); setQuery(input.trim().toLowerCase()); }}/>
                <FilterControls filter={filter} value={statusFilter} onChange={changeStatus}>
                    <label htmlFor={categoryFilterId}>Vendor Category</label>
                    <select id={categoryFilterId} value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
                        <option value="">All</option>
                        {categoryOptions.map(option => <option key={option}>{option}</option>)}
                    </select>
                </FilterControls>
                {(input || query || statusFilter || categoryFilter || Object.keys(selection).length > 0) &&
                    <button className="admin-records-clear" type="button" onClick={clear}>Clear search and filters</button>}
            </div>
            {Object.keys(selection).length > 0 && <p className="vendor-saved-message">Portfolio filters from the IT Dashboard are applied.</p>}
            {notice && <p className="vendor-saved-message" role="status">{notice}</p>}
            <AdminDataTable headingId={headingId} columns={columns} className="vendor-table" loading={loading}
                paginationKey={JSON.stringify([query, statusFilter, categoryFilter])}
                descriptionId={rows.length ? undefined : feedbackId}>
                {rows.map(({ vendor, values }) => <tr key={vendor.id}>
                    {values.map((value, index) => <td key={columns[index]}>
                        {index === costColumn ? <MonthlyCost vendor={vendor}/> : vendorText(value)}
                    </td>)}
                    <td><span className="admin-records-status-badge" data-status={vendor.status}>{statusLabel(vendor.status)}</span></td>
                    <td><div className="admin-records-actions admin-records-nowrap-actions">
                        <ActionIconButton icon={Eye} label="View" aria-label={'View ' + vendor.vendorName}
                            aria-haspopup="dialog" onClick={event => open('view', event.currentTarget, vendor)}/>
                        {canEdit && <>
                            <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + vendor.vendorName}
                                aria-haspopup="dialog" onClick={event => open('edit', event.currentTarget, vendor)}/>
                            <ActionIconButton icon={vendor.status === 'active' ? PowerOff : Power}
                                label={vendor.status === 'active' ? 'Deactivate' : 'Activate'}
                                tone={vendor.status === 'active' ? 'danger' : 'default'} aria-haspopup="dialog"
                                aria-label={(vendor.status === 'active' ? 'Deactivate ' : 'Activate ') + vendor.vendorName}
                                onClick={event => open('status', event.currentTarget, vendor)}/>
                        </>}
                    </div></td>
                </tr>)}
            </AdminDataTable>
            {error && <div id={feedbackId} className="admin-records-empty">
                <p className="admin-records-empty-title" role="alert">{error}</p>
                <button className="admin-records-button" type="button" onClick={reload}>Retry</button>
            </div>}
            {!error && (loading || !rows.length) && <div id={feedbackId} className="admin-records-empty" role="status">
                <span className="admin-records-empty-icon" aria-hidden="true">
                    {loading ? <LoaderCircle className="admin-records-spinner" size={25}/> : <FolderOpen size={25}/>}
                </span>
                <p className="admin-records-empty-title">
                    {loading ? 'Loading vendors…' : query || statusFilter || categoryFilter ? 'No records match your search or filters.' : 'No vendors found.'}
                </p>
            </div>}
            {dialog && <VendorDialog {...dialog} directoryVendors={Object.keys(selection).length ? undefined : items}
                onClose={close} onSaved={saved} handleSessionError={handleSessionError}/>}
        </section>
    );
}
