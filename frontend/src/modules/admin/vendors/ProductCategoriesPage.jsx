import { BadgeCheck, CircleOff, FolderOpen, Layers3, LoaderCircle, Plus, Power, PowerOff } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { productCategoryApi } from '../../../api/product-category.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { DashboardStatCard } from '../overview/AdminOverview.jsx';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { FilterControls, RecordActions, SearchBar, useRecordSessionError } from '../records/AdminRecordsPage.jsx';
import { recordPages } from '../records/recordPages.js';
import { displayedValue, statusLabel } from '../records/subscriptionPresentation.js';
import { ProductCategoryDialog } from './ProductCategoryDialog.jsx';
import './product-categories.css';

const { columns, description, filter, heading, primaryAction, subject } = recordPages['product-categories'];

function CategorySummary({ items }) {
    const counts = [
        ['Total Categories', Layers3, items?.length],
        ['Active Categories', BadgeCheck, items?.filter(item => item.status === 'active').length],
        ['Inactive Categories', CircleOff, items?.filter(item => item.status === 'inactive').length],
    ];
    return <dl className="admin-overview__metrics product-category-summary" aria-label="Product category summary">
        {counts.map(([label, icon, value]) => <DashboardStatCard key={label} label={label} icon={icon} value={value}/>)}
    </dl>;
}

export function ProductCategoriesPage({ workspace }) {
    const headingId = useId();
    const feedbackId = useId();
    const searchRef = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [input, setInput] = useState('');
    const [query, setQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [dialog, setDialog] = useState(null);
    const [notice, setNotice] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        void productCategoryApi.list(controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ error: error.message || 'Could not load product categories.' });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);
    useDataRefresh(() => setAttempt(current => current + 1));

    const items = result?.data?.items;
    const loading = result == null;
    const canEdit = workspace !== 'manager' && result?.data?.actions?.edit === true;
    const rows = (items ?? []).filter(item => {
        const status = statusLabel(item.status);
        return (!statusFilter || status === statusFilter) && (String(item.id) === query || [
            item.categoryName, item.description, item.productCount, status,
        ].some(value => String(value ?? '').toLowerCase().includes(query)));
    });

    function reload() {
        setResult(null);
        setAttempt(current => current + 1);
    }

    function openDialog(mode, trigger, category) {
        setNotice('');
        setDialog({ mode, trigger, category });
    }

    function closeDialog() {
        setDialog(null);
        requestAnimationFrame(() => {
            const trigger = dialog.trigger;
            (trigger.isConnected && !trigger.disabled ? trigger : searchRef.current)?.focus({ preventScroll: true });
        });
    }

    function clearFilters() {
        setInput('');
        setQuery('');
        setStatusFilter('');
        searchRef.current?.focus();
    }

    return <>
        <CategorySummary items={items}/>
        <section className="admin-records-card" aria-labelledby={headingId}>
            <div className="admin-records-header">
                <div><h2 id={headingId}>{heading}</h2><p>{description}</p></div>
                {canEdit && <button type="button" className="admin-records-button admin-records-primary" aria-haspopup="dialog"
                    onClick={event => openDialog('add', event.currentTarget)}>
                    <Plus size={18} aria-hidden="true"/> {primaryAction}
                </button>}
            </div>
            <div className="admin-records-toolbar">
                <SearchBar subject={subject} input={input} inputRef={searchRef} onInput={setInput}
                    onSubmit={event => { event.preventDefault(); setQuery(input.trim().toLowerCase()); }}/>
                <FilterControls filter={filter} value={statusFilter} onChange={setStatusFilter}/>
                {(input || query || statusFilter) && <button type="button" className="admin-records-clear"
                    onClick={clearFilters}>Clear search and filters</button>}
            </div>
            {notice && <p className="admin-records-save-status" role="status">{notice}</p>}
            <AdminDataTable headingId={headingId} columns={columns} loading={loading}
                className="product-category-table" descriptionId={!rows.length ? feedbackId : undefined}
                paginationKey={JSON.stringify([query, statusFilter])}>
                {rows.map(category => {
                    const statusAction = category.status === 'active' ? 'Deactivate' : 'Activate';
                    return <tr key={category.id}>
                        <td>{category.categoryName}</td>
                        <td>{displayedValue(category.description)}</td>
                        <td>{category.productCount ?? '\u2014'}</td>
                        <td><span className="admin-records-status-badge" data-status={category.status}>{statusLabel(category.status)}</span></td>
                        <td><div className="admin-records-actions admin-records-nowrap-actions">
                            <RecordActions name={category.categoryName} showEdit={canEdit} canEdit={canEdit}
                                onView={event => openDialog('view', event.currentTarget, category)}
                                onEdit={event => openDialog('edit', event.currentTarget, category)}/>
                            {canEdit && !category.isProtected && <ActionIconButton icon={statusAction === 'Activate' ? Power : PowerOff}
                                label={statusAction} tone={statusAction === 'Deactivate' ? 'danger' : 'default'}
                                aria-haspopup="dialog" aria-label={statusAction + ' ' + category.categoryName}
                                onClick={event => openDialog('status', event.currentTarget, category)}/>}
                        </div></td>
                    </tr>;
                })}
            </AdminDataTable>
            {result?.error ? <div id={feedbackId} className="admin-records-empty">
                <p className="admin-records-empty-title" role="alert">{result.error}</p>
                <button className="admin-records-button" type="button" onClick={reload}>Retry</button>
            </div> : !rows.length && <div id={feedbackId} className="admin-records-empty" role="status">
                <span className="admin-records-empty-icon" aria-hidden="true">
                    {loading ? <LoaderCircle className="admin-records-spinner" size={25}/> : <FolderOpen size={25}/>}
                </span>
                <p className="admin-records-empty-title">{loading ? 'Loading product categories…' : query || statusFilter
                    ? 'No records match your search or filters.' : 'No product categories found.'}</p>
            </div>}
            {dialog && <ProductCategoryDialog mode={dialog.mode} category={dialog.category}
                onClose={closeDialog} handleSessionError={handleSessionError}
                onSaved={message => { closeDialog(); setNotice(message); reload(); }}/>}
        </section>
    </>;
}
