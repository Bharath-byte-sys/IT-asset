import { ChevronDown, CircleCheck, Columns3, Eye, Filter, FolderOpen, LoaderCircle, Pencil, Plus, Search, Send, ShoppingCart, X } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { subscriptionApi } from '../../../api/subscription.api.js';
import { vendorApi } from '../../../api/vendor.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { useRecordSessionError } from '../../auth/use-record-session-error.js';
import { approvalPath } from '../../approvals/approval-presentation.js';
import { dashboardDestination } from '../../dashboard/dashboard-destination.js';
import { AdminDataTable } from "./AdminDataTable.jsx";
import { recordPages } from "./recordPages.js";
import { ProductEditor } from './ProductEditor.jsx';
import { SubscriptionEditor } from './SubscriptionEditor.jsx';
import { SubscriptionDetailDialog } from './SubscriptionDetailDialog.jsx';
import { SubscriptionRegisterFilters } from './SubscriptionRegisterFilters.jsx';
import { SubscriptionSourceEntries } from './SubscriptionSourceEntries.jsx';
import { SubscriptionSourceEntryEditor } from './SubscriptionSourceEntryEditor.jsx';
import { displayedValue, statusLabel, subscriptionBillingLabel, subscriptionValues } from './subscriptionPresentation.js';
import { groupSubscriptionRecords, subscriptionGroupAmounts } from './subscriptionRecordGroups.js';
import './records.css';

function productBillingType(product) {
    return subscriptionBillingLabel(product.defaultBillingType)
        ?? (product.billingCycles?.length > 1 ? 'Multiple billing cycles' : 'Not provided');
}

const connectedPages = {
    products: {
        load: vendorApi.listProducts,
        productEditor: true,
        values: product => [product.productName, product.vendorName, product.categoryName, productBillingType(product)],
    },

};

const registerOrders = [
    ['subscriptionName:asc', 'Subscription name (A to Z)'],
    ['subscriptionName:desc', 'Subscription name (Z to A)'],
    ['id:desc', 'Subscription ID (highest first)'],
    ['vendorName:asc', 'Vendor name (A to Z)'],
    ['productName:asc', 'Product name (A to Z)'],
    ['renewalDate:desc', 'Renewal date (latest first)'],
    ['status:asc', 'Status (A to Z)'],
];
const defaultRegisterOrder = registerOrders[0][0];

const registerRequestPageSize = 100;

async function loadRegister(signal, filters, selection) {
    const [sort, direction] = selection.order.split(':');
    const status = selection.status.toLowerCase().replace(/ /gu, '_') || undefined;
    const loadPage = page => subscriptionApi.listSubscriptions(signal, {
        filters: { ...filters, ...selection.commercial, status },
        register: { q: selection.q || undefined, sort, direction, page, pageSize: registerRequestPageSize },
    });
    const first = await loadPage(1);
    const items = new Map(first.items.map(item => [String(item.id), item]));
    let canEditSourceEntries = first.actions?.editSourceEntries === true;
    for (let page = 2; page <= first.pagination?.totalPages; page++) {
        const next = await loadPage(page);
        for (const item of next.items) items.set(String(item.id), item);
        canEditSourceEntries ||= next.actions?.editSourceEntries === true;
        if (next.pagination?.page !== page) break;
    }
    return { items: [...items.values()], serverFiltered: Boolean(first.pagination), actions: canEditSourceEntries
        ? { ...first.actions, editSourceEntries: true } : first.actions };
}


export { useRecordSessionError };

function SubscriptionRegister({ definition, workspace }) {
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => dashboardDestination(params), [params]);
    const filterKey = JSON.stringify(filters);
    return <SubscriptionRegisterPage key={filterKey} definition={definition} workspace={workspace}
        filters={filters} clearDashboard={Object.keys(filters).length ? () => setParams({}) : undefined}/>;
}

function SubscriptionRegisterPage({ definition, workspace, filters, clearDashboard }) {
    const handleSessionError = useRecordSessionError();
    const [selection, setSelection] = useState({ q: '', status: statusLabel(filters.status), order: defaultRegisterOrder });
    const [result, setResult] = useState(null);
    const [refreshCount, setRefreshCount] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        void loadRegister(controller.signal, filters, selection).then(data => {
            if (!controller.signal.aborted) setResult({ selection, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult(current => ({ selection, data: current?.data, error: error.message || 'Could not load subscriptions.' }));
            }
        });
        return () => controller.abort();
    }, [filters, selection, handleSessionError, refreshCount]);
    useDataRefresh(refresh);

    const loading = result?.selection !== selection;
    const error = loading ? null : result?.error;
    const data = result?.data;
    const records = (loading || error ? [] : data?.items ?? []).map(item => ({
        item, id: item.id, values: [...subscriptionValues(item), statusLabel(item.status)],
    }));
    function change(field, value) {
        setSelection(current => current[field] === value ? current : { ...current, [field]: value });
    }
    function refresh() {
        setRefreshCount(value => value + 1);
    }
    function refreshSourceEntries(item) {
        setResult(current => {
            if (current?.selection !== selection || !current.data) return current;
            const items = current.data.items.map(record => String(record.id) === String(item.id)
                ? { ...record, sourceEntries: item.sourceEntries, revision: item.revision } : record);
            return { ...current, data: { ...current.data, items } };
        });
        refresh();
    }
    function clear() {
        if (clearDashboard) clearDashboard();
        else setSelection({ q: '', status: '', order: defaultRegisterOrder });
    }

    return <RecordsPanel definition={definition} loading={loading} records={records} actions={error ? undefined : data?.actions}
        handleSessionError={handleSessionError} onDraftSaved={refresh} onSourceEntriesSaved={refreshSourceEntries} error={error} retry={refresh}
        workspace={workspace} clearDashboard={clearDashboard}
        register={{ selection, change, clear, filters, serverFiltered: data?.serverFiltered, apply: commercial =>
            setSelection(current => ({ ...current, commercial })) }}/>;
}

function ConnectedRecordSelection({ definition, page, workspace }) {
    const handleSessionError = useRecordSessionError();
    const [result, setResult] = useState({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const { load, values } = page;
    const { subject } = definition;

    useEffect(() => {
        const controller = new AbortController();
        void load(controller.signal).then(response => {
            if (controller.signal.aborted) return;
            setResult({ status: 'ready', items: response.items ?? response, actions: response.actions });
        }).catch(error => {
            if (controller.signal.aborted || handleSessionError(error)) return;
            setResult({ status: 'error', error: error.message || 'Could not load ' + subject + '.' });
        });
        return () => controller.abort();
    }, [load, subject, attempt, handleSessionError]);
    useDataRefresh(() => setAttempt(value => value + 1));

    function retry() {
        setResult({ status: 'loading' });
        setAttempt(value => value + 1);
    }

    const records = (result.items ?? []).map(item => ({ item, id: item.id, values: [...values(item), statusLabel(item.status)] }));
    return <RecordsPanel definition={definition} loading={result.status === 'loading'} records={records}
        actions={result.actions} handleSessionError={handleSessionError}
        error={result.error} retry={retry} workspace={workspace} productEditor={page.productEditor}/>;
}

export function SearchBar({ subject, input, inputRef, onInput, onSubmit, maxLength, placeholder = 'Enter a keyword' }) {
    const id = useId();
    const label = 'Search ' + subject;
    return (<form className="admin-records-search" role="search" onSubmit={onSubmit}>
      <label htmlFor={id}>{label}</label>
      <div className="admin-records-search-fields">
        <input id={id} ref={inputRef} type="search" autoComplete="off" placeholder={placeholder} maxLength={maxLength}
            value={input} onChange={(event) => onInput(event.target.value)}/>
        <button className="admin-records-button" type="submit"><Search size={16} aria-hidden="true"/> Search</button>
      </div>
    </form>);
}
export function FilterControls({ filter, value, onChange, children }) {
    const [open, setOpen] = useState(false);
    const id = useId();
    const buttonRef = useRef(null);
    const selectRef = useRef(null);
    useLayoutEffect(() => {
        if (open)
            selectRef.current?.focus();
    }, [open]);
    return (<div className="admin-records-filter" onKeyDown={(event) => {
            if (!open || event.key !== 'Escape')
                return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            buttonRef.current?.focus();
        }}>
      <button ref={buttonRef} className="admin-records-button" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((current) => !current)}>
        <Filter size={16} aria-hidden="true"/> Filter
      </button>
      <div id={id} className="admin-records-filter-fields" hidden={!open}>
        <label htmlFor={id + '-value'}>{filter.label}</label>
        <select ref={selectRef} id={id + '-value'} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">All</option>
          {filter.options.map((option) => <option key={option}>{option}</option>)}
        </select>
        {open && children}
      </div>
    </div>);
}
function ColumnVisibility({ columns, shown, onChange }) {
    const [open, setOpen] = useState(false);
    const id = useId();
    const buttonRef = useRef(null);
    return <div className="admin-records-filter" onKeyDown={event => {
            if (!open || event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            buttonRef.current?.focus();
        }}>
      <button ref={buttonRef} className="admin-records-button" type="button" aria-expanded={open} aria-controls={id}
          onClick={() => setOpen(current => !current)}>
        <Columns3 size={16} aria-hidden="true"/> Columns
      </button>
      <fieldset id={id} className="admin-records-filter-fields admin-records-column-options" hidden={!open}>
        <legend>Show more columns</legend>
        {open && columns.map(column => <label key={column}>
          <input type="checkbox" checked={shown.includes(column)}
              onChange={event => onChange(event.target.checked ? [...shown, column] : shown.filter(item => item !== column))}/>
          {column}
        </label>)}
      </fieldset>
    </div>;
}
export function RecordActions({ name, canEdit, onView, onEdit, showEdit = true, onActivate, onSubmit, onPrepare,
    activateLabel = 'Save & Activate',
}) {
    return <div className="admin-records-actions admin-records-nowrap-actions">
        <ActionIconButton icon={Eye} label="View" aria-haspopup="dialog" aria-label={'View ' + name} onClick={onView}/>
        {showEdit && <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + name}
            aria-haspopup={canEdit ? 'dialog' : undefined} disabled={!canEdit} onClick={onEdit}/>}
        {onPrepare && <ActionIconButton icon={ShoppingCart} label="Opening Purchase" aria-haspopup="dialog"
            aria-label={'Opening Purchase for ' + name} onClick={onPrepare}/>}
        {onActivate && <ActionIconButton icon={CircleCheck} label={activateLabel} aria-haspopup="dialog"
            aria-label={activateLabel + ' ' + name} onClick={onActivate}/>}
        {onSubmit && <ActionIconButton icon={Send} label="Submit for Approval" aria-haspopup="dialog"
            aria-label={'Submit ' + name + ' for approval'} onClick={onSubmit}/>}
    </div>;
}


const groupedRecordColumns = ['Subscription ID', 'BUH', 'Division', 'Department', 'Subscription Cost', 'Status'];

function recordCell(column, value) {
    return column === 'Status'
        ? <span className="admin-records-status-badge">{displayedValue(value)}</span>
        : displayedValue(value);
}

function SubscriptionRecordGroup({ records, columns, visibleIndexes, nameIndex, canEditRecord, onView, onEdit }) {
    const [expanded, setExpanded] = useState(false);
    const tableId = useId();
    const headingId = useId();
    const { values } = records[0];
    const name = values[nameIndex];
    const heading = 'Subscription records (' + records.length + ')';
    const { amounts, missing } = subscriptionGroupAmounts(records);

    function summaryCell(column, index) {
        if (column === 'Subscription Cost') return amounts.length ? <>
            {amounts.map(amount => <div key={amount.key}>
                {amount.equation}<strong>{amount.sum}</strong>
                {amount.note && <small className="subscription-source-reference">{amount.note}</small>}
            </div>)}
            {missing > 0 && <small className="subscription-source-reference">Amount unavailable for {missing}</small>}
        </> : 'Not available';
        if (['Subscription Name', 'Vendor Name', 'Product Name'].includes(column)
            || (['Billing Cycle', 'Status'].includes(column) && records.every(record => record.values[index] === values[index]))) {
            return recordCell(column, values[index]);
        }
        return displayedValue(null);
    }

    return <>
        <tr>
            {visibleIndexes.map(index => <td key={columns[index]}>
                {summaryCell(columns[index], index)}
                {index === nameIndex && <button className="admin-records-button subscription-source-toggle" type="button"
                    aria-expanded={expanded} aria-controls={expanded ? tableId : undefined} aria-label={heading + ' for ' + name}
                    onClick={() => setExpanded(value => !value)}>
                    <ChevronDown size={16} aria-hidden="true"/> {heading}
                </button>}
            </td>)}
            <td/>
        </tr>
        {expanded && <tr className="subscription-source-row">
            <td colSpan={visibleIndexes.length + 1} className="subscription-record-group-content">
                <section id={tableId} aria-labelledby={headingId}>
                    <h3 id={headingId} className="admin-sr-only">{heading}</h3>
                    <table className="admin-data-table subscription-source-table" aria-labelledby={headingId}>
                        <thead><tr>{[...groupedRecordColumns, 'Actions'].map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
                        <tbody>{records.map(record => {
                            const actionName = record.item.subscriptionName + ' (#' + record.id + ')';
                            const canEdit = canEditRecord(record.item);
                            return <tr key={record.id}>
                                {groupedRecordColumns.map(column => <td key={column}>
                                    {recordCell(column, record.values[columns.indexOf(column)])}
                                </td>)}
                                <td><RecordActions name={actionName} canEdit={canEdit} showEdit={canEdit}
                                    onView={event => onView(actionName, event.currentTarget, record.values, record.item)}
                                    onEdit={event => onEdit(event.currentTarget, record.item)}/></td>
                            </tr>;
                        })}</tbody>
                    </table>
                </section>
            </td>
        </tr>}
    </>;
}

function RecordRow({ columns, visibleIndexes, sourceColumnIndexes, record, searchTerm, nameIndex, canEdit, onView, onEdit, showEdit,
    canCorrectSourceEntries, onSourceEntriesSaved, handleSessionError, workspace }) {
    const { values, entries, autoExpand } = record;
    const name = values[nameIndex];
    const accountListId = useId();
    const [expansion, setExpansion] = useState(null);
    const [sourceEdit, setSourceEdit] = useState(null);
    const toggleRef = useRef(null);
    const expanded = entries.length > 0 && (expansion?.searchTerm === searchTerm ? expansion.expanded : autoExpand);

    function closeSourceEditor() {
        setSourceEdit(null);
        requestAnimationFrame(() => (sourceEdit.trigger.isConnected ? sourceEdit.trigger : toggleRef.current)
            ?.focus({ preventScroll: true }));
    }

    return <>
        <tr>
            {values.map((value, index) => visibleIndexes.includes(index) && <td key={columns[index]}>
                {recordCell(columns[index], value)}
                {index === nameIndex && entries.length > 0 && <button className="admin-records-button subscription-source-toggle"
                    type="button" ref={toggleRef} aria-expanded={expanded} aria-controls={expanded ? accountListId : undefined}
                    aria-label={'Source entries (' + entries.length + ') for ' + name}
                    onClick={() => setExpansion({ searchTerm, expanded: !expanded })}>
                    <ChevronDown size={16} aria-hidden="true"/> Source entries ({entries.length})
                </button>}
            </td>)}
            <td><RecordActions name={name} canEdit={canEdit} showEdit={showEdit}
                onView={event => onView(name, event.currentTarget, values, record.item)}
                onEdit={event => onEdit(event.currentTarget, record.item)}/></td>
        </tr>
        {expanded && <tr className="subscription-source-row">
            <td colSpan={visibleIndexes.length + 1}>
                <SubscriptionSourceEntries id={accountListId} entries={entries}
                    subscriptionFields={sourceColumnIndexes.map(index => [columns[index], values[index]])}
                    onEdit={canCorrectSourceEntries ? (trigger, entry) => setSourceEdit({
                        trigger, subscription: record.item, entries: entry ? [entry] : record.item.sourceEntries, bulk: !entry,
                    }) : undefined}/>
                {sourceEdit && <SubscriptionSourceEntryEditor subscription={sourceEdit.subscription} workspace={workspace}
                    entries={sourceEdit.entries} bulk={sourceEdit.bulk} onClose={closeSourceEditor} handleSessionError={handleSessionError}
                    onSaved={item => { closeSourceEditor(); onSourceEntriesSaved(item); }}/>}
            </td>
        </tr>}
    </>;
}

function RecordsPanel({ definition, loading, records, actions, error, retry, handleSessionError, onDraftSaved, workspace, productEditor,
    clearDashboard, register, onSourceEntriesSaved }) {
    const [input, setInput] = useState('');
    const [localQuery, setQuery] = useState('');
    const [localFilter, setFilter] = useState('');
    const [billingFilter, setBillingFilter] = useState('');
    const query = register?.selection.q ?? localQuery;
    const filter = register?.selection.status ?? localFilter;
    const [action, setAction] = useState(null);
    const [subscriptionView, setSubscriptionView] = useState(null);
    const [editor, setEditor] = useState(null);
    const [savedStatus, setSavedStatus] = useState('');
    const searchRef = useRef(null);
    const dialogRef = useRef(null);
    const previewTriggerRef = useRef(null);
    const headingId = useId();
    const statusId = useId();
    const actionNoteId = useId();
    const dialogTitleId = useId();
    const dialogBodyId = useId();
    const orderId = useId();
    const billingFilterId = useId();
    const { heading, subject, description, columns, primaryAction, previewAction, recordActions, draftEditor, nameIndex = 0, tableClassName = '', optionalColumns = [] } = definition;
    const [shownOptional, setShownOptional] = useState([]);
    const visibleIndexes = columns.flatMap((column, index) =>
        column !== 'Actions' && (!optionalColumns.includes(column) || shownOptional.includes(column)) ? [index] : []);
    const tableColumns = [...visibleIndexes.map(index => columns[index]), ...columns.filter(column => column === 'Actions')];
    const sourceColumnIndexes = visibleIndexes.filter(index => optionalColumns.includes(columns[index]));
    const connected = records !== undefined;
    const managerCatalog = workspace === 'manager' && !draftEditor;
    const canEditProducts = productEditor && !managerCatalog && actions?.edit === true;
    const searchTerm = query.toLowerCase();
    const matchesSearch = value => value != null && String(value).toLowerCase().includes(searchTerm);
    const billingTypes = productEditor ? [...new Set(records?.map(record => productBillingType(record.item)))].sort() : [];
    const visibleRecords = records?.flatMap(record => {
        if (!register?.serverFiltered && filter && record.values.at(-1) !== filter) return [];
        if (billingFilter && productBillingType(record.item) !== billingFilter) return [];
        const entries = record.item.sourceEntries ?? [];
        const matchingEntries = searchTerm ? entries.filter(entry => Object.values(entry).some(matchesSearch)) : [];
        if (!searchTerm || record.values.some(matchesSearch) || (productEditor && (matchesSearch(record.item.defaultBillingType) || String(record.item.id) === searchTerm.trim()))
            || (register?.serverFiltered && !matchingEntries.length)) {
            return [{ ...record, entries, autoExpand: matchingEntries.length > 0 }];
        }
        return matchingEntries.length > 0 ? [{ ...record, entries: matchingEntries, autoExpand: true }] : [];
    }) ?? [];
    const groups = register ? groupSubscriptionRecords(visibleRecords) : new Map(visibleRecords.map(record => [record.id, [record]]));
    const hasCommercial = Object.values(register?.selection.commercial ?? {}).some(Boolean);
    const emptyTitle = loading ? 'Loading ' + subject + '\u2026'
        : !connected ? 'No data connected yet'
        : query || filter || billingFilter || hasCommercial ? 'No records match your search or filters.'
        : 'No ' + subject + ' found.';
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (action && dialog && !dialog.open)
            dialog.showModal();
    }, [action]);

    function showAction(label, trigger, values, item) {
        if (draftEditor && item) {
            setSubscriptionView({ item, trigger });
            return;
        }
        previewTriggerRef.current = trigger;
        const details = productEditor && item ? [
            ['Product ID', item.id], ['Vendor', item.vendorName], ['Product Category', item.categoryName],
            ['Description', item.description], ['Website', item.productWebsite],
            ['Default Billing Type', productBillingType(item)], ['Default License Type', item.defaultLicenseTypeName],
            ...(item.billingCycles?.length > 1 ? [['Verified Subscription Cycles', item.billingCycles.map(subscriptionBillingLabel).join(', ')]] : []),
            ['Status', statusLabel(item.status)],
        ] : values?.flatMap((value, index) => index === nameIndex ? [] : [[columns[index], value]]);
        setAction({ label, details });
    }
    function closeSubscriptionView() {
        const trigger = subscriptionView.trigger;
        setSubscriptionView(null);
        requestAnimationFrame(() => (trigger.isConnected ? trigger : searchRef.current)?.focus({ preventScroll: true }));
    }
    function showEditor(trigger, record = null, mode = 'edit') {
        setSavedStatus('');
        setEditor({ trigger, record, mode });
    }
    function closeEditor() {
        const { trigger } = editor;
        setEditor(null);
        requestAnimationFrame(() => (trigger.isConnected ? trigger : searchRef.current)?.focus({ preventScroll: true }));
    }
    function search(event) {
        event.preventDefault();
        if (register) register.change('q', input.trim());
        else setQuery(input.trim());
    }
    function selectFilter(value) {
        if (register) register.change('status', value);
        else setFilter(value);
    }
    function clear() {
        setInput('');
        if (register) register.clear();
        else {
            setQuery('');
            setFilter('');
            setBillingFilter('');
        }
        searchRef.current?.focus();
    }
    function canEditRecord({ status, isDemo, isDemoLicense }) {
        return Boolean(canEditProducts || (draftEditor && (status === 'draft' ? actions?.edit === true
            : status === 'active' && isDemo !== true && isDemoLicense !== true && actions?.editActive === true)));
    }
    return (<section className="admin-records-card" aria-labelledby={headingId}>
      <div className="admin-records-header">
        <div>
          <h2 id={headingId}>{heading}</h2>
          <p>{description}</p>
        </div>
        {primaryAction && !managerCatalog && (!productEditor || canEditProducts) && (!draftEditor || actions?.create === true)
            && (<button className="admin-records-button admin-records-primary" type="button" aria-haspopup="dialog"
            onClick={event => draftEditor || productEditor
                ? showEditor(event.currentTarget) : showAction(primaryAction, event.currentTarget)}>
            <Plus size={18} aria-hidden="true"/> {primaryAction}
          </button>)}
      </div>
      <div className="admin-records-toolbar">
        <SearchBar subject={subject} input={input} inputRef={searchRef} onInput={setInput} onSubmit={search} maxLength={register ? 255 : undefined}
          placeholder={draftEditor ? 'Name, vendor, or account identifier' : undefined}/>
        <FilterControls filter={definition.filter} value={filter} onChange={selectFilter}>
          {productEditor && <>
            <label htmlFor={billingFilterId}>Billing Type</label>
            <select id={billingFilterId} value={billingFilter} onChange={event => setBillingFilter(event.target.value)}>
              <option value="">All</option>
              {billingTypes.map(type => <option key={type}>{type}</option>)}
            </select>
          </>}
          {register && <>
            <label htmlFor={orderId}>Sort by</label>
            <select id={orderId} value={register.selection.order} onChange={event => register.change('order', event.target.value)}>
              {registerOrders.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <SubscriptionRegisterFilters key={JSON.stringify(register.selection.commercial ?? register.filters)}
                applied={register.selection.commercial ?? register.filters} onApply={register.apply}
                handleSessionError={handleSessionError}/>
          </>}
        </FilterControls>
        {optionalColumns.length > 0 && <ColumnVisibility columns={optionalColumns} shown={shownOptional} onChange={setShownOptional}/>}
        {(input || query || filter || billingFilter || hasCommercial || clearDashboard || (register && register.selection.order !== defaultRegisterOrder)) &&
          <button className="admin-records-clear" type="button" onClick={clear}>Clear search and filters</button>}
      </div>
      {clearDashboard && <p className="admin-records-save-status">Portfolio filters from the IT Dashboard are applied.</p>}


      {savedStatus && <p className="admin-records-save-status" role="status">{savedStatus}</p>}
      <AdminDataTable headingId={headingId} columns={tableColumns} loading={loading}
          paginationKey={JSON.stringify([query, filter, billingFilter, register?.selection.order, register?.selection.commercial])}
          descriptionId={visibleRecords.length ? undefined : statusId} className={('admin-records-table ' + tableClassName).trim()} scrollClassName="admin-records-table-scroll">
        {[...groups].map(([key, members]) => {
            if (members.length > 1) return <SubscriptionRecordGroup key={key} records={members} columns={columns}
                visibleIndexes={visibleIndexes} nameIndex={nameIndex} canEditRecord={canEditRecord} onView={showAction} onEdit={showEditor}/>;
            const [record] = members;
            const canEdit = canEditRecord(record.item);
            return <RecordRow key={record.id} columns={columns} visibleIndexes={visibleIndexes} record={record}
                sourceColumnIndexes={sourceColumnIndexes} nameIndex={nameIndex} searchTerm={searchTerm} onView={showAction} onEdit={showEditor}
                showEdit={productEditor || draftEditor ? canEdit : !managerCatalog} canEdit={canEdit}
                canCorrectSourceEntries={Boolean(register && actions?.editSourceEntries === true
                    && record.item.canCorrectSourceEntries === true)}
                workspace={workspace} handleSessionError={handleSessionError} onSourceEntriesSaved={item => {
                    onSourceEntriesSaved(item);
                    setSavedStatus('Source entries saved.');
                }}/>;
        })}
      </AdminDataTable>
      {error ? (
        <div id={statusId} className="admin-records-empty">
          <p className="admin-records-empty-title" role="alert">{error}</p>
          <button className="admin-records-button" type="button" onClick={retry}>Retry</button>
        </div>
      ) : !visibleRecords.length && (
        <div id={statusId} className="admin-records-empty" role="status">
          <span className="admin-records-empty-icon" aria-hidden="true">
            {loading ? <LoaderCircle className="admin-records-spinner" size={25}/> : <FolderOpen size={25}/>}
          </span>
          <p className="admin-records-empty-title">{emptyTitle}</p>
          {!connected && !loading && (query || filter) && (<p>
              Preview: {query && <>search for <strong>{query}</strong>{filter ? ', ' : ''}</>}
              {filter && <>{definition.filter.label.toLowerCase()} <strong>{filter}</strong></>}.
            </p>)}
        </div>
      )}

      {!connected && (recordActions || previewAction) && (<div className="admin-records-footer" role="group" aria-label="Record actions" aria-describedby={recordActions ? actionNoteId : undefined}>
          {recordActions && <p id={actionNoteId}>Record actions become available when data is connected.</p>}
          <div className="admin-records-actions">
            {recordActions?.map((label) => (<button className="admin-records-button" key={label} type="button" disabled>{label}</button>))}
            {previewAction && (<button className="admin-records-button" type="button" aria-haspopup="dialog" onClick={(event) => showAction(previewAction, event.currentTarget)}>
                {previewAction}
              </button>)}
          </div>
        </div>)}

      <dialog className="admin-records-dialog" ref={dialogRef} aria-labelledby={dialogTitleId}
          aria-describedby={!action?.details ? dialogBodyId : undefined} onClose={() => {
            setAction(null);
            previewTriggerRef.current?.focus({ preventScroll: true });
        }}>
        <div className="admin-records-dialog-content">
          <button className="admin-records-dialog-dismiss" type="button" aria-label={action?.details ? 'Close details' : 'Close preview'}
              onClick={() => dialogRef.current?.close()}><X size={20} aria-hidden="true"/></button>
          {!action?.details && <p className="admin-records-preview-label">Coming soon</p>}
          <h2 id={dialogTitleId}>{action?.label}</h2>
          {action?.details ? <dl className="admin-records-details">
              {action.details.map(([field, value]) => <div key={field}>
                <dt>{field}</dt><dd>{displayedValue(value)}</dd>
              </div>)}
          </dl> : <p id={dialogBodyId}>{action?.label === previewAction
            ? 'Approver reminders will be available when notifications are connected.'
            : 'This action will be available when its record workflow is connected.'}</p>}
          <button className="admin-records-button" type="button" onClick={() => dialogRef.current?.close()}>Close</button>
        </div>
      </dialog>
      {subscriptionView && <SubscriptionDetailDialog record={subscriptionView.item} columns={columns}
          onClose={closeSubscriptionView} onLifecycleChanged={retry}
          onEditDraft={item => { showEditor(subscriptionView.trigger, item); setSubscriptionView(null); }}
          handleSessionError={handleSessionError} workspace={workspace}/>}
      {editor && productEditor && <ProductEditor record={editor.record} onClose={closeEditor}
          handleSessionError={handleSessionError} onSaved={() => {
              retry();
              setSavedStatus('Product saved.');
              closeEditor();
          }}/>}
      {editor && draftEditor && <SubscriptionEditor record={editor.record} onClose={closeEditor} handleSessionError={handleSessionError}
          workspace={workspace} listActions={actions} onDraftPersisted={onDraftSaved}
          onSaved={(item, intent) => {
              if (intent === 'activate') {
                  retry();
                  setSavedStatus(item?.poolId == null ? 'Subscription activated.' : 'Subscription activated and license pool created.');
              } else if (intent === 'amendment') {
                  retry();
                  setSavedStatus(<>Contract amendment submitted. <Link to={approvalPath(workspace, item.item.id)}>
                      Request #{item.item.id} &mdash; Pending Approval</Link></>);
              } else if (intent === 'submit') {
                  retry();
                  setSavedStatus(item.subscriptionStatus === 'active' ? 'Subscription activated under the configured policy.'
                      : <>Subscription submitted for approval. <Link to={approvalPath(workspace, item.item.id)}>
                          Request #{item.item.id} &mdash; Pending Approval</Link></>);
              } else {
                  onDraftSaved(item);
                  setSavedStatus(intent === 'active-unavailable'
                      ? 'Saved as a Draft, not Active. The approval settings do not let you activate it yourself.'
                      : (item.item ?? item).status === 'active' ? 'Subscription details saved.' : 'Subscription draft saved.');
              }
              closeEditor();
          }}/>}
    </section>);
}
export function AdminRecordsPage({ page, loading = false, workspace }) {
    const definition = recordPages[page];
    if (page === 'subscriptions') return <SubscriptionRegister definition={definition} workspace={workspace}/>;
    return Object.hasOwn(connectedPages, page)
        ? <ConnectedRecordSelection key={page} page={connectedPages[page]} definition={definition} workspace={workspace}/>
        : <RecordsPanel key={page} definition={definition} loading={loading}/>;
}
