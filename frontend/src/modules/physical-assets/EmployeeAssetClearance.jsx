import { ClipboardCheck, Eye } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useDataRefresh } from '../../api/data-changes.js';
import { physicalAssetApi } from '../../api/physicalAsset.api.js';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection, assetDate } from './AssetRecordDialogs.jsx';
import { titleLabel } from './physicalAssetData.js';

function useClearanceRead(read, key, revision = 0) {
    const [result, setResult] = useState(null);
    useEffect(() => {
        if (key === null) return undefined;
        const controller = new AbortController();
        const request = key === undefined ? read(controller.signal) : read(key, controller.signal);
        request.then(
            data => { if (!controller.signal.aborted) setResult({ read, key, revision, data }); },
            error => { if (!controller.signal.aborted) setResult({
                read, key, revision, error: error.message || 'Could not load the clearance records.',
            }); },
        );
        return () => controller.abort();
    }, [read, key, revision]);

    if (key === null) return {};
    if (result?.read === read && result.key === key && result.revision === revision) return result;
    return { loading: true };
}

function ReadStatus({ resource, label }) {
    if (resource.error) return <p className="asset-ops-error" role="alert">{resource.error}</p>;
    if (resource.loading) return <p role="status">Loading {label}…</p>;
    return null;
}

const missing = '—';
const outcomeLabel = outcome => outcome === 'pending' || !outcome ? 'Outstanding' : titleLabel(outcome);
const displayDate = value => value?.slice(0, 10) ?? missing;
const employeeLabel = person => [person.name, person.code].filter(Boolean).join(' · ');

function ClearanceItems({ items, canManage, canResolve, onAction }) {
    const heading = useId();
    const hasActions = canManage || canResolve;
    return <section className="asset-ops-group" aria-labelledby={heading}>
        <h3 id={heading}>Return checklist</h3>
        {items.length ? <div className="asset-table-wrap">
            <table className="admin-records-table" aria-labelledby={heading}>
                <thead><tr>
                    {['Asset ID', 'Asset Name', 'Serial Number', 'Assignment', 'Return', 'Outcome', 'Findings']
                        .map(label => <th key={label} scope="col">{label}</th>)}
                    {hasActions && <th scope="col">Actions</th>}
                </tr></thead>
                <tbody>{items.map(item => {
                    const missingItems = (item.missingItems ?? []).map(part => typeof part === 'string' ? part
                        : [part.name ?? part.accessoryName, part.quantityMissing ?? part.quantity].filter(Boolean).join(' × '));
                    const findings = [item.damageDetails, missingItems.length ? 'Missing items · ' + missingItems.join(', ') : null, item.remarks]
                        .filter(Boolean).join(' · ');
                    return <tr key={item.id ?? item.assignmentId}>
                        <td>{item.assetCode}</td><td>{item.assetName}</td><td>{item.serialNumber}</td>
                        <td>{[titleLabel(item.assignmentStatus), item.assignedAt && displayDate(item.assignedAt)].filter(Boolean).join(' · ') || missing}</td>
                        <td>{item.returnId ? [titleLabel(item.returnStatus || 'returned'), item.returnDate, titleLabel(item.condition)]
                            .filter(Boolean).join(' · ') : 'Awaiting return'}</td>
                        <td><span className="asset-badge">{outcomeLabel(item.outcome)}</span></td>
                        <td>{findings || missing}</td>
                        {hasActions && <td>
                            {canManage && item.outcome === 'pending' && <button type="button" className="asset-button"
                                onClick={() => onAction({ type: 'missing', item })}>Record missing</button>}
                            {canResolve && item.returnId && ['missing', 'damaged'].includes(item.outcome)
                                && <button type="button" className="asset-button"
                                    onClick={() => onAction({ type: 'resolve', item })}>Resolve finding</button>}
                        </td>}
                    </tr>;
                })}</tbody>
            </table>
        </div> : <p>No physical returns require clearance.</p>}
    </section>;
}

function NewClearance({ api, onClose, onSaved, onView }) {
    const [employeeId, setEmployeeId] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const employees = useClearanceRead(api.clearanceEmployees);
    const preview = useClearanceRead(api.clearancePreview, employeeId || null);
    const selected = preview.data?.employee;
    const openId = preview.data?.pending?.id ?? preview.data?.pending;
    const close = () => { if (!pending) onClose(); };
    const employeeChoices = (employees.data ?? []).map(person => ({ id: person.id, name: employeeLabel(person) }));

    async function submit(event) {
        event.preventDefault();
        if (pending || !selected || openId) return;
        const form = new FormData(event.currentTarget);
        setPending(true);
        setError('');
        try {
            const item = await api.createClearance({
                employeeId: selected.id, exitDate: form.get('exitDate'), remarks: String(form.get('remarks')).trim(),
            });
            onSaved(item);
        } catch (failure) {
            setError(failure.message || 'Could not save the clearance checklist.');
            setPending(false);
        }
    }

    return <AssetDialog title="Employee Exit Checklist" onClose={close}>
        <form className="asset-ops-form" onSubmit={submit}>
            <AssetFormSection title="Exit details">
                <AssetField label="Employee" choices={employeeChoices} required disabled={pending || employees.loading}
                    value={employeeId} onChange={event => { setEmployeeId(event.currentTarget.value); setError(''); }}/>
                <AssetField label="Exit date" key={selected?.id ?? 'date'} type="date" name="exitDate"
                    defaultValue={selected?.exitDate || assetDate()} readOnly={Boolean(selected?.exitDate)} disabled={pending} required/>
                <AssetField label="Notes" name="remarks" as="textarea" maxLength={500} disabled={pending}/>
            </AssetFormSection>
            <ReadStatus resource={employees} label="employees"/>
            <ReadStatus resource={preview} label="employee assets"/>
            {error && <p className="asset-ops-error" role="alert">{error}</p>}
            {openId ? <div>
                <p role="status">This employee already has a pending clearance.</p>
                <button type="button" className="asset-button" onClick={() => onView(openId)}>Open existing checklist</button>
            </div> : preview.data && <ClearanceItems items={preview.data.assignments ?? []}/>}
            <AssetFormActions action="Save Checklist" onClose={close} pending={pending} disabled={!selected || Boolean(openId)}/>
        </form>
    </AssetDialog>;
}

const commandLabels = {
    edit: 'Update checklist', exception: 'Authorize exception', missing: 'Record missing asset', resolve: 'Resolve finding',
    cancel: 'Cancel clearance',
};

function ClearanceDetails({ api, id, actions, onClose, onUpdated }) {
    const resource = useClearanceRead(api.getClearance, id);
    const [saved, setSaved] = useState(null);
    const [command, setCommand] = useState(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const item = saved ?? resource.data;
    const isPending = item?.status === 'pending';
    const canManage = isPending && actions.manage;
    const canApprove = isPending && actions.approveException;
    const close = () => { if (!pending) onClose(); };

    async function save(operation) {
        if (pending) return;
        setPending(true);
        setError('');
        try {
            setSaved(await operation());
            setCommand(null);
            onUpdated();
        } catch (failure) {
            setError(failure.message || 'Could not update the clearance.');
        } finally {
            setPending(false);
        }
    }

    function submit(event) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (command.type === 'edit') {
            void save(() => api.updateClearance(id, { exitDate: form.get('exitDate'), remarks: String(form.get('remarks')).trim() }));
            return;
        }
        const reason = String(form.get('reason')).trim();
        if (!reason) { setError('Enter the reason for this decision.'); return; }
        if (command.type === 'exception') void save(() => api.approveClearanceException(id, reason));
        else if (command.type === 'cancel') void save(() => api.cancelClearance(id, reason));
        else void save(() => api.changeClearanceItem(id, command.item.id, command.type, reason));
    }

    return <AssetDialog title="Employee Exit Checklist" onClose={close}>
        <ReadStatus resource={resource} label="checklist"/>
        {item && <>
            <AssetFacts entries={[
                ['Employee', employeeLabel({ name: item.employeeName, code: item.employeeCode })], ['Exit date', item.exitDate],
                ['Status', titleLabel(item.status)], ['Outstanding assets', item.outstandingCount], ['Notes', item.remarks],
                ['Started by', item.initiatedBy], ['Cleared by', item.clearedBy], ['Clearance date', displayDate(item.clearedAt)],
                ...(item.exceptionReason ? [['Exception reason', item.exceptionReason], ['Exception approved by', item.exceptionApprovedBy]] : []),
            ]}/>
            <ClearanceItems items={item.items ?? []} canManage={canManage && !command && !pending}
                canResolve={canApprove && !command && !pending} onAction={setCommand}/>
            {item.history?.length > 0 && <section className="asset-ops-group">
                <h3>Clearance history</h3>
                <ul>{item.history.map(event => <li key={event.id}>
                    {[displayDate(event.date), titleLabel(event.action), event.actor, event.remarks]
                        .filter(Boolean).join(' · ')}
                </li>)}</ul>
            </section>}
            {error && <p className="asset-ops-error" role="alert">{error}</p>}
            {canManage && Number(item.outstandingCount) > 0
                && <p role="status">Finalize clearance after outstanding returns and findings are resolved.</p>}
            {command ? <form className="asset-ops-form" onSubmit={submit}>
                <AssetFormSection title={commandLabels[command.type]}>
                    {command.type === 'edit' ? <>
                        <AssetField label="Exit date" name="exitDate" type="date" defaultValue={item.exitDate} required disabled={pending}/>
                        <AssetField label="Notes" name="remarks" as="textarea" maxLength={500} defaultValue={item.remarks ?? ''} disabled={pending}/>
                    </> : <AssetField label="Reason" name="reason" as="textarea" maxLength={500} required disabled={pending}/>}
                </AssetFormSection>
                <AssetFormActions action={commandLabels[command.type]} pending={pending} onClose={() => { setCommand(null); setError(''); }}/>
            </form> : <div className="admin-records-actions">
                {canManage && <>
                    <button type="button" className="asset-button" disabled={pending} onClick={() => setCommand({ type: 'edit' })}>Edit checklist</button>
                    <button type="button" className="asset-button asset-button--primary" disabled={pending || item.outstandingCount !== 0}
                        onClick={() => void save(() => api.finalizeClearance(id))}>Finalize Clearance</button>
                    <button type="button" className="asset-button" disabled={pending}
                        onClick={() => setCommand({ type: 'cancel' })}>Cancel clearance</button>
                </>}
                {canApprove && Number(item.outstandingCount) > 0 && <button type="button" className="asset-button" disabled={pending}
                    onClick={() => setCommand({ type: 'exception' })}>Authorize exception</button>}
                <button type="button" className="asset-button" disabled={pending} onClick={close}>Close</button>
            </div>}
        </>}
    </AssetDialog>;
}

export function EmployeeAssetClearance({ api = physicalAssetApi }) {
    const heading = useId();
    const [open, setOpen] = useState(null);
    const [revision, setRevision] = useState(0);
    const resource = useClearanceRead(api.listClearances, undefined, revision);
    const report = resource.data;
    const actions = report?.actions ?? {};
    const refresh = () => setRevision(current => current + 1);
    useDataRefresh(refresh);

    return <section className="asset-panel asset-operations-panel" aria-labelledby={heading}>
        <div className="asset-toolbar">
            <h2 id={heading}>Employee Exit Checklists</h2>
            <div className="admin-records-actions">
                <button type="button" className="asset-button" onClick={refresh} disabled={resource.loading}>Refresh</button>
                {actions.manage && <button type="button" className="asset-button asset-button--primary" onClick={() => setOpen({ mode: 'new' })}>
                    <ClipboardCheck size={16} aria-hidden="true"/> Create Exit Checklist
                </button>}
            </div>
        </div>
        <ReadStatus resource={resource} label="clearances"/>
        {report && (report.items.length ? <AdminDataTable headingId={heading}
            columns={['Employee', 'Exit date', 'Outstanding assets', 'Status', 'Actions']}>
            {report.items.map(item => <tr key={item.id}>
                <td>{employeeLabel({ name: item.employeeName, code: item.employeeCode })}</td>
                <td>{item.exitDate}</td><td>{item.outstandingCount}</td><td><span className="asset-badge">{titleLabel(item.status)}</span></td>
                <td><ActionIconButton icon={Eye} label="View" aria-label={'View ' + item.employeeName + ' clearance'}
                    onClick={() => setOpen({ mode: 'view', id: item.id })}/></td>
            </tr>)}
        </AdminDataTable> : <p className="asset-empty">No employee exit checklists have been saved.</p>)}
        {open?.mode === 'new' && <NewClearance api={api} onClose={() => setOpen(null)}
            onView={id => setOpen({ mode: 'view', id })}
            onSaved={item => { refresh(); setOpen({ mode: 'view', id: item.id }); }}/>}
        {open?.mode === 'view' && <ClearanceDetails key={open.id} api={api} id={open.id} actions={actions}
            onClose={() => setOpen(null)} onUpdated={refresh}/>}
    </section>;
}
