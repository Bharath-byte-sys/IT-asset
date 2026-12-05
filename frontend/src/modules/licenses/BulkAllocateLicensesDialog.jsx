import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client.js';
import { licenseApi } from '../../api/license.api.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { displayedValue, statusLabel } from '../admin/records/subscriptionPresentation.js';

const columns = ['Select', 'Employee', 'Email', 'Department', 'Division', 'BUH', 'License Type', 'Match Status'];
const matchLabels = { matched: 'Matched', unmatched: 'Unmatched', ambiguous: 'Ambiguous match',
    duplicate: 'Duplicate source match', inactive: 'Inactive employee', already_allocated: 'Already allocated' };
const reasonLimit = 400;

function PreviewTable({ rows, selected, ready, available, onSelect }) {
    const headingId = useId();
    return <>
        <h3 id={headingId}>Source employee matches</h3>
        <AdminDataTable headingId={headingId} columns={columns} className="license-bulk-table">
            {rows.map((row, position) => {
                const checked = selected.has(row.sourceKey);
                const statuses = row.flags?.length ? row.flags : [row.matchStatus];
                return <tr key={row.sourceKey + ':' + position}>
                    <td><input type="checkbox" checked={checked}
                        aria-label={'Select ' + (row.employeeName || row.email || row.sourceKey)}
                        disabled={!ready || !row.selectable || (!checked && selected.size >= available)}
                        onChange={event => onSelect(row.sourceKey, event.currentTarget.checked)}/></td>
                    <td>{displayedValue(row.employeeName)}
                        {(!row.employeeName || statuses.includes('duplicate')) &&
                            <small className="license-reclamation-label">Workbook entry {row.sourceKey}</small>}
                    </td>
                    <td>{displayedValue(row.email)}</td>
                    <td>{displayedValue(row.departmentName)}</td>
                    <td>{displayedValue(row.divisionName)}</td>
                    <td>{displayedValue(row.buhName)}</td>
                    <td>{displayedValue(row.licenseTypeName)}</td>
                    <td><div className="license-bulk-match-flags">
                        {statuses.map(status => <span className="admin-records-status-badge" key={status}>
                            {matchLabels[status] ?? displayedValue(statusLabel(status))}
                        </span>)}
                    </div></td>
                </tr>;
            })}
        </AdminDataTable>
    </>;
}

export function BulkAllocateLicensesDialog({ onClose, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const pending = useRef(false);
    const headingId = useId();
    const [sourceAttempt, setSourceAttempt] = useState(0);
    const [sourceResult, setSourceResult] = useState(null);
    const [target, setTarget] = useState({ subscriptionId: '', poolId: '' });
    const [previewResult, setPreviewResult] = useState(null);
    const [selected, setSelected] = useState(() => new Set());
    const [reason, setReason] = useState('');
    const [saveError, setSaveError] = useState(null);
    const [saving, setSaving] = useState(false);

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void licenseApi.listBulkSources(controller.signal).then(items => {
            if (!controller.signal.aborted) setSourceResult({ attempt: sourceAttempt, items });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setSourceResult({ attempt: sourceAttempt, error: error.message || 'Could not load source subscriptions.' });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, sourceAttempt]);

    useEffect(() => {
        if (!target.subscriptionId) return;
        const controller = new AbortController();
        void licenseApi.previewBulkAllocation(target.subscriptionId, target.poolId, controller.signal).then(data => {
            if (!controller.signal.aborted) setPreviewResult({ target, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setPreviewResult({ target, error: error.message || 'Could not load the allocation preview.' });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, target]);

    const sources = sourceResult?.attempt === sourceAttempt ? sourceResult : null;
    const result = previewResult?.target === target ? previewResult : null;
    const preview = result?.data;
    const loadingPreview = Boolean(target.subscriptionId) && !result;
    const availablePools = previewResult?.target.subscriptionId === target.subscriptionId
        ? previewResult?.data?.pools ?? [] : [];
    const pool = preview?.pool;
    const available = pool?.availableQuantity ?? 0;
    const ready = preview?.subscription.status === 'active' && pool?.eligible === true
        && Number.isSafeInteger(available) && available > 0 && !preview.blocker && !saveError;
    const eligible = (preview?.rows ?? []).filter(row => row.selectable);
    const canSelectAll = ready && eligible.length > 0 && eligible.length <= available;
    const allSelected = canSelectAll && selected.size === eligible.length;
    const reasonText = reason.trim();
    const canConfirm = ready && selected.size > 0 && selected.size <= available
        && reasonText.length > 0 && [...reasonText].length <= reasonLimit;

    function close() {
        if (!pending.current) onClose();
    }

    function changeTarget(next) {
        setSelected(new Set());
        setSaveError(null);
        setTarget(next);
    }

    function selectRow(key, checked) {
        setSelected(previous => {
            const next = new Set(previous);
            if (checked && next.size < available) next.add(key);
            if (!checked) next.delete(key);
            return next;
        });
    }

    async function confirm(event) {
        event.preventDefault();
        if (pending.current || !canConfirm) return;
        pending.current = true;
        setSaving(true);
        try {
            const items = await licenseApi.confirmBulkAllocation({
                subscriptionId: preview.subscription.id, poolId: pool.id,
                sourceKeys: preview.rows.filter(row => row.selectable && selected.has(row.sourceKey)).map(row => row.sourceKey),
                revision: preview.revision, reason: reasonText,
            });
            onSaved(items);
        } catch (error) {
            if (handleSessionError(error)) return;
            const status = error instanceof ApiError ? error.status : undefined;
            const outcomeUnknown = status == null || status >= 500;
            setSaveError({ closed: outcomeUnknown || status === 403, message: outcomeUnknown
                ? 'The allocation could not be confirmed. Close this form and check the register before retrying.'
                : error.message || 'Could not confirm the selected allocations.' });
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialog} className="admin-records-dialog license-allocation-dialog license-bulk-dialog"
        aria-labelledby={headingId} aria-busy={saving || loadingPreview || undefined}
        onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close bulk allocation"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={headingId}>Bulk Allocate Licenses</h2>
            <p>Choose a source subscription and select employees to allocate from its verified seat pool.</p>
            <form className="license-action-form" onSubmit={confirm}>
                <fieldset disabled={saving || saveError?.closed}>
                    {!sources && <p role="status">Loading source subscriptions&hellip;</p>}
                    {sources?.error && <div className="license-action-errors">
                        <p role="alert">{sources.error}</p>
                        <button type="button" className="admin-records-button"
                            onClick={() => setSourceAttempt(attempt => attempt + 1)}>Retry subscriptions</button>
                    </div>}
                    {sources?.items?.length === 0 && <p role="status">No subscriptions have workbook source entries.</p>}
                    {sources?.items?.length > 0 && <div className="license-bulk-options">
                        <label>Source subscription
                            <select value={target.subscriptionId}
                                onChange={event => changeTarget({ subscriptionId: event.currentTarget.value, poolId: '' })}>
                                <option value="">Select a source subscription</option>
                                {sources.items.map(source => <option key={source.id} value={source.id}>
                                    {[source.subscriptionName, source.vendorName, statusLabel(source.status)].filter(Boolean).join(' \u00b7 ')}
                                </option>)}
                            </select>
                        </label>
                        {availablePools.length > 0 && <label>License pool
                            <select value={String(pool?.id ?? target.poolId)}
                                onChange={event => changeTarget({ ...target, poolId: event.currentTarget.value })}>
                                <option value="">Select a license pool</option>
                                {availablePools.map(option => <option key={option.id} value={option.id}>
                                    {option.licenseTypeName} &middot; Pool #{option.id}
                                    {option.eligible ? ' \u00b7 ' + option.availableQuantity + ' available' : ' \u00b7 Unavailable'}
                                </option>)}
                            </select>
                        </label>}
                    </div>}
                    {loadingPreview && <p role="status">Loading allocation preview&hellip;</p>}
                    {result?.error && <div className="license-action-errors">
                        <p role="alert">{result.error}</p>
                        <button type="button" className="admin-records-button"
                            onClick={() => changeTarget({ ...target })}>Retry preview</button>
                    </div>}
                    {preview && <>
                        {preview.blocker && <p className="license-action-issues" role="status">{preview.blocker}</p>}
                        {pool?.eligible && <p>{available} of {pool.purchasedQuantity} purchased seats available.</p>}
                        {preview.rows.length > 0 ? <PreviewTable rows={preview.rows} selected={selected}
                            ready={ready} available={available} onSelect={selectRow}/>
                            : <p role="status">No workbook source rows are available to match.</p>}
                        {ready && eligible.length === 0 && <p>No employees can be selected for this pool.</p>}
                        {ready && eligible.length > 0 && <div className="license-bulk-selection">
                            <p role="status">{selected.size} selected.</p>
                            {canSelectAll && <button type="button" className="admin-records-button"
                                onClick={() => setSelected(new Set(allSelected ? [] : eligible.map(row => row.sourceKey)))}>
                                {allSelected ? 'Clear selection' : 'Select all eligible'}
                            </button>}
                        </div>}
                    </>}
                    {ready && eligible.length > 0 && <label>Reason
                        <textarea rows={2} maxLength={reasonLimit} value={reason} required
                            onChange={event => setReason(event.currentTarget.value)}/>
                    </label>}
                </fieldset>
                {saveError && <p className="license-action-error" role="alert">{saveError.message}</p>}
                {saving && <p role="status">Saving license allocations&hellip;</p>}
                <div className="admin-records-actions">
                    <button type="submit" className="admin-records-button admin-records-primary" disabled={saving || !canConfirm}>
                        Confirm allocations
                    </button>
                    {saveError && !saveError.closed && <button type="button" className="admin-records-button"
                        onClick={() => changeTarget({ ...target })}>Refresh preview</button>}
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
