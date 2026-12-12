import { Archive, CheckCircle2, Eye, Repeat2, Settings2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { physicalAssetApi } from '../../api/physicalAsset.api.js';
import { useDataRefresh } from '../../api/data-changes.js';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection, assetConditions, assetDate, assetMoney } from './AssetRecordDialogs.jsx';
import { DisposalEvidence, missingDisposalEvidence } from './DisposalEvidence.jsx';
import { sentenceLabel, storedValue } from './physicalAssetData.js';

// Phase 2 PRD §5.8 (transfers) and §5.15 (disposal). Requests, decisions and history are stored in MySQL
// (asset_transfers, asset_transfer_history, asset_disposals, asset_disposal_approvals). Only approvers configured by an
// IT Admin can decide, never the requester; nothing is approved automatically.

const methodLabels = { sale: 'Sale', scrap: 'Scrap', donation: 'Donation', e_waste: 'E-waste recycling', vendor_return: 'Vendor return', other: 'Other' };
const statusLabel = status => ({ requested: 'Pending approval', pending_approval: 'Pending approval' })[status] ?? sentenceLabel(status);
const blank = value => value === '' || value == null ? null : value;
const instant = value => value ? value.slice(0, 16).replace('T', ' ') + ' UTC' : '';

function useApprovalData(kind, api) {
    const [state, setState] = useState({ status: 'loading', items: [], overview: null, error: '' });
    const load = useCallback(async signal => {
        try {
            const [items, overview] = await Promise.all([
                kind === 'transfers' ? api.listTransfers(signal) : api.listDisposals(signal), api.approvalOverview(signal),
            ]);
            if (!signal?.aborted) setState({ status: 'ready', items, overview, error: '' });
        } catch (error) {
            if (signal?.aborted || error?.name === 'CanceledError') return;
            setState(previous => ({ ...previous, status: 'error', error: error.message || 'Could not load approvals.' }));
        }
    }, [kind, api]);
    useEffect(() => {
        const controller = new AbortController();
        load(controller.signal);
        return () => controller.abort();
    }, [load]);
    useDataRefresh(() => load());
    return { ...state, reload: () => load() };
}

function FormDialog({ title, action, onClose, onSubmit, disabled, children }) {
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);
    async function submit(event) {
        event.preventDefault();
        setError('');
        setPending(true);
        try {
            await onSubmit(new FormData(event.currentTarget));
            onClose();
        } catch (failure) {
            setError(failure.message || 'Could not save.');
            setPending(false);
        }
    }
    return <AssetDialog title={title} onClose={onClose}>
        <form className="asset-ops-form" onSubmit={submit}>
            {children}
            {error && <p className="asset-ops-error" role="alert">{error}</p>}
            <AssetFormActions action={action} onClose={onClose} disabled={disabled} pending={pending}/>
        </form>
    </AssetDialog>;
}

function AuthorityNotice({ approval, label, canConfigure, onConfigure }) {
    if (!approval) return null;
    const canRequest = approval.canRequest === true;
    const detail = approval.blocker || (!approval.configured
        ? 'No eligible ' + label + ' approver is configured. An IT Admin with settings access must select one.'
        : canRequest ? 'Every ' + label + ' needs a decision from a configured approver other than the requester.'
            + (approval.canApprove ? ' You are a configured approver.' : '')
            : 'Your account is the only configured ' + label + ' approver. Another eligible approver must be configured before you can submit.');
    return <div className={'asset-sample-notice' + (canRequest ? '' : ' asset-approval-blocked')} role="status">
        <strong>{canRequest ? 'APPROVAL REQUIRED' : 'BLOCKED'}</strong>
        <span>{detail}</span>
        {canConfigure && <button type="button" className="asset-button" onClick={onConfigure}><Settings2 size={16} aria-hidden="true"/> Configure approvers</button>}
    </div>;
}

function ApproverSettingsDialog({ api, onClose, onSaved }) {
    const [settings, setSettings] = useState(null);
    const [error, setError] = useState('');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        api.approvalSettings(controller.signal).then(result => {
            if (!controller.signal.aborted) setSettings(result);
        }).catch(failure => {
            if (!controller.signal.aborted) setError(failure.message || 'Could not load approver settings.');
        });
        return () => controller.abort();
    }, [api, attempt]);
    async function submit(form) {
        await api.saveApprovalSettings({
            transferApproverUserIds: form.getAll('transfer').map(Number), disposalApproverUserIds: form.getAll('disposal').map(Number),
            expectedRevision: settings.revision,
        });
        await onSaved();
    }
    if (!settings) {
        return <AssetDialog title="Asset approvers" onClose={onClose}>
            {error ? <>
                <p className="asset-ops-error" role="alert">{error}</p>
                <button type="button" className="asset-button" onClick={() => {
                    setError('');
                    setAttempt(current => current + 1);
                }}>Retry</button>
            </> : <p role="status">Loading&hellip;</p>}
        </AssetDialog>;
    }
    const group = (name, legend, selected) => <fieldset className="asset-ops-section"><legend>{legend}</legend>
        <div className="asset-ops-checks">{settings.eligibleApprovers.map(user => <label key={user.id} className="organization-check">
            <input type="checkbox" name={name} value={user.id} defaultChecked={selected.includes(user.id)}/> {user.name} ({user.employeeCode})
        </label>)}</div></fieldset>;
    const hasEligible = settings.eligibleApprovers.length > 0;
    return <FormDialog title="Asset approvers" action="Save Approvers" onClose={onClose} onSubmit={submit} disabled={!hasEligible}>
        <p className="asset-ops-hint">Only active IT Admin accounts can be approvers. A requester can never decide their own request,
            so a request needs at least one configured approver other than the requester. Changes are audited.</p>
        {hasEligible ? <>
            {group('transfer', 'Transfer approvers', settings.transferApproverUserIds)}
            {group('disposal', 'Disposal approvers', settings.disposalApproverUserIds)}
        </> : <p role="status">No eligible IT Admin accounts can be configured.</p>}
    </FormDialog>;
}

function DecisionDialog({ title, action, remarksRequired, onClose, onSubmit }) {
    return <FormDialog title={title} action={action} onClose={onClose}
        onSubmit={form => onSubmit({ remarks: String(form.get('remarks') ?? '').trim() || null })}>
        <AssetField label={remarksRequired ? 'Reason (required)' : 'Remarks'} name="remarks" as="textarea" maxLength={500} required={remarksRequired}/>
    </FormDialog>;
}

function TransferRequestDialog({ data, api, onClose }) {
    const eligible = data.assets.filter(asset => !['Disposed', 'Retired'].includes(asset.status));
    const [assetId, setAssetId] = useState('');
    const [departmentId, setDepartmentId] = useState('');
    const asset = eligible.find(item => item.id === assetId);
    const employees = data.employees.filter(employee => employee.department && employee.recordId !== asset?.employeeRecordId);
    const locations = data.masters.locations.filter(location => location.status === 'Active' && String(location.id) !== asset?.locationId);
    const centers = data.costCenters.filter(center => String(center.departmentId) === departmentId);
    async function submit(form) {
        if (!asset) throw new Error('Choose an asset.');
        await api.createTransfer({
            assetId: asset.recordId, toEmployeeId: blank(form.get('toEmployeeId')) && Number(form.get('toEmployeeId')),
            toLocationId: blank(form.get('toLocationId')) && Number(form.get('toLocationId')),
            toDepartmentId: blank(departmentId) && Number(departmentId),
            toCostCenterId: blank(form.get('toCostCenterId')) && Number(form.get('toCostCenterId')),
            transferDate: form.get('transferDate'), reason: String(form.get('reason')).trim(),
        });
    }
    return <FormDialog title="Request Asset Transfer" action="Submit for Approval" onClose={onClose} onSubmit={submit} disabled={!eligible.length}>
        <AssetFormSection title="Asset">
            <AssetField label="Asset" name="assetId" required value={assetId} onChange={event => setAssetId(event.target.value)}
                choices={eligible.map(item => ({ id: item.id, name: item.id + ' · ' + item.name }))}/>
        </AssetFormSection>
        {asset && <AssetFacts entries={[['Current employee', asset.employee || 'Unassigned'], ['Current location', asset.location],
            ['Owning department', asset.department], ['Owning BUH', asset.buh]]}/>}
        <AssetFormSection title="Destination (choose at least one)">
            <AssetField label="New employee" name="toEmployeeId" disabled={!asset?.employeeRecordId} placeholder={asset?.employeeRecordId
                ? 'Keep current employee' : 'Assign an available asset from Assignments'}
            choices={employees.map(employee => ({ id: employee.recordId, name: employee.name + ' (' + employee.id + ') · ' + employee.department }))}/>
            <AssetField label="New location" name="toLocationId" placeholder="Keep current location"
                choices={locations.map(location => ({ id: location.id, name: location.name }))}/>
            <AssetField label="New owning department" name="toDepartmentId" placeholder="Keep current owner" value={departmentId}
                onChange={event => setDepartmentId(event.target.value)}
                choices={data.organization.map(row => ({ id: String(row.departmentId), name: row.buh + ' › ' + row.division + ' › ' + row.department }))}/>
            <AssetField label="New cost center" name="toCostCenterId" placeholder="None" disabled={!departmentId}
                choices={centers.map(center => ({ id: center.id, name: center.name }))}/>
            <AssetField label="Transfer date" name="transferDate" type="date" defaultValue={assetDate()} required/>
            <AssetField label="Transfer reason" name="reason" as="textarea" maxLength={500} required/>
        </AssetFormSection>
        <p className="asset-ops-hint">Custody, location and ownership change only after a configured approver approves the transfer.</p>
    </FormDialog>;
}

function DisposalRequestDialog({ data, requests, api, onClose }) {
    const openAssets = new Set(requests.filter(item => ['requested', 'pending_approval', 'approved'].includes(item.status))
        .map(item => String(item.assetId)));
    const eligible = data.assets.filter(asset => !asset.assignmentId && asset.status !== 'Disposed' && !openAssets.has(String(asset.recordId)));
    async function submit(form) {
        const asset = eligible.find(item => item.id === form.get('assetId'));
        if (!asset) throw new Error('Choose an unassigned asset.');
        await api.createDisposal({
            assetId: asset.recordId, reason: String(form.get('reason')).trim(), method: form.get('method'),
            condition: storedValue(form.get('condition')), proposedDate: form.get('proposedDate'),
            expectedSaleValue: blank(form.get('expectedSaleValue')), expectedCharges: blank(form.get('expectedCharges')),
            buyerOrRecipient: blank(String(form.get('buyer') ?? '').trim()), dataSanitizationRequired: Boolean(form.get('sanitization')),
            remarks: blank(String(form.get('remarks') ?? '').trim()),
        });
    }
    return <FormDialog title="Request Asset Disposal" action="Submit for Approval" onClose={onClose} onSubmit={submit} disabled={!eligible.length}>
        <AssetFormSection title="Disposal request">
            <AssetField label="Asset" name="assetId" required
                choices={eligible.map(item => ({ id: item.id, name: item.id + ' · ' + item.name + ' · ' + item.status }))}/>
            <AssetField label="Disposal reason" name="reason" as="textarea" maxLength={500} required/>
            <AssetField label="Disposal method" name="method" required choices={Object.entries(methodLabels).map(([id, name]) => ({ id, name }))}/>
            <AssetField label="Asset condition" name="condition" choices={assetConditions} required/>
            <AssetField label="Proposed disposal date" name="proposedDate" type="date" defaultValue={assetDate()} required/>
            <AssetField label="Expected sale value" name="expectedSaleValue" inputMode="decimal" pattern="\d{1,16}(\.\d{1,2})?"/>
            <AssetField label="Expected disposal charges" name="expectedCharges" inputMode="decimal" pattern="\d{1,16}(\.\d{1,2})?"/>
            <AssetField label="Buyer or recipient" name="buyer" maxLength={200}/>
            <AssetField label="Remarks" name="remarks" as="textarea" maxLength={1000}/>
            <label className="organization-check"><input type="checkbox" name="sanitization"/> Require sanitization for this device</label>
        </AssetFormSection>
        {!eligible.length && <p role="status">No unassigned assets without an open disposal request are eligible.</p>}
        <p className="asset-ops-hint">Storage devices require sanitization evidence before completion.</p>
        <p className="asset-ops-hint">The asset is disposed only after a configured approver approves and the disposal is completed with
            the posted book value or a Finance-confirmed value.</p>
    </FormDialog>;
}

function CompleteDisposalDialog({ record, api, onClose, onEvidence }) {
    const missing = missingDisposalEvidence(record);
    async function submit(form) {
        await api.disposalAction(record.id, 'complete', {
            disposalDate: form.get('disposalDate'), bookValue: blank(form.get('bookValue')), saleValue: blank(form.get('saleValue')),
            charges: blank(form.get('charges')), buyerOrRecipient: blank(String(form.get('buyer') ?? '').trim()),
            sanitizedDate: blank(form.get('sanitizedDate')), sanitizationMethod: blank(String(form.get('sanitizationMethod') ?? '').trim()),
            sanitizationCertificateRef: blank(String(form.get('certificate') ?? '').trim()),
            remarks: blank(String(form.get('remarks') ?? '').trim()),
        });
    }
    const money = { inputMode: 'decimal', pattern: '\\d{1,16}(\\.\\d{1,2})?' };
    return <FormDialog title={'Complete ' + record.reference} action="Complete Disposal" onClose={onClose} onSubmit={submit} disabled={missing.length > 0}>
        {missing.length > 0 && <div>
            <p role="status">Attach {missing.join(' and ')} before completing disposal.</p>
            <button type="button" className="asset-button" onClick={onEvidence}>View supporting documents</button>
        </div>}
        <AssetFormSection title="Final values">
            <AssetField label="Disposal date" name="disposalDate" type="date" defaultValue={assetDate()} max={assetDate()} required/>
            <AssetField label="Book value at disposal (confirmed by Finance)" name="bookValue" {...money}/>
            <p className="asset-ops-hint">Leave book value blank to use posted depreciation. Enter the Finance-confirmed value if no posted value is available.</p>
            <AssetField label="Final sale value" name="saleValue" defaultValue={record.saleValue ?? ''} {...money}/>
            <AssetField label="Final disposal charges" name="charges" defaultValue={record.charges ?? ''} {...money}/>
            <AssetField label="Buyer or recipient" name="buyer" defaultValue={record.buyerOrRecipient ?? ''} maxLength={200}/>
        </AssetFormSection>
        {record.dataSanitizationRequired && <AssetFormSection title="Data sanitization (required)">
            <AssetField label="Sanitization date" name="sanitizedDate" type="date" max={assetDate()} required/>
            <AssetField label="Sanitization method" name="sanitizationMethod" maxLength={100} required/>
            <AssetField label="Certificate reference" name="certificate" maxLength={100} required/>
        </AssetFormSection>}
        <AssetField label="Remarks" name="remarks" as="textarea" maxLength={1000}/>
    </FormDialog>;
}

const transferColumns = [['Reference', 'reference'], ['Asset', record => record.assetCode + ' · ' + record.assetName],
    ['Type', record => sentenceLabel(record.transferType)], ['From', record => [record.previousEmployee, record.previousLocation].filter(Boolean).join(' · ')],
    ['To', record => [record.newEmployee, record.newLocation, record.newDepartment].filter(Boolean).join(' · ')],
    ['Transfer date', 'transferDate'], ['Requested by', 'requestedBy'], ['Status', record => statusLabel(record.status)]];
const transferDetails = [['Reason', 'reason'], ['Previous department', 'previousDepartment'], ['New department', 'newDepartment'],
    ['Previous division', 'previousDivision'], ['New division', 'newDivision'], ['Previous BUH', 'previousBuh'], ['New BUH', 'newBuh'],
    ['Approved by', 'approvedBy'], ['Decided by', 'decidedBy'], ['Decided at', record => instant(record.decidedAt)],
    ['Completed at', record => instant(record.completedAt)], ['Decision remarks', 'remarks'],
    ['History', record => record.history.map(entry => statusLabel(entry.toStatus) + ' — ' + (entry.actorName ?? 'system') + ', ' + instant(entry.occurredAt)).join('; ')]];
const disposalColumns = [['Reference', 'reference'], ['Asset', record => record.assetCode + ' · ' + record.assetName],
    ['Method', record => methodLabels[record.method]], ['Proposed date', 'proposedDate'], ['Requested by', 'requestedBy'],
    ['Book value at disposal', record => record.bookValue == null ? 'N/A' : assetMoney(record.bookValue, record.currency)],
    ['Status', record => statusLabel(record.status)]];
const disposalDetails = [['Serial number', 'serialNumber'], ['Reason', 'reason'], ['Condition', record => sentenceLabel(record.condition)],
    ['Sale value', record => assetMoney(record.saleValue, record.currency)], ['Disposal charges', record => assetMoney(record.charges, record.currency)],
    ['Purchase cost at disposal', record => assetMoney(record.purchaseCost, record.currency)],
    ['Gain / loss', record => record.gainLoss == null ? 'Calculated on completion' : assetMoney(record.gainLoss, record.currency)],
    ['Buyer or recipient', 'buyerOrRecipient'], ['Data sanitization', record => record.dataSanitizationRequired
        ? (record.sanitizedAt ? 'Done ' + record.sanitizedAt.slice(0, 10) + ' · ' + (record.sanitizationMethod ?? '') + (record.sanitizationCertificateRef ? ' · ' + record.sanitizationCertificateRef : '') : 'Required — pending')
        : 'Not required'],
    ['Approval', record => record.approvals.map(entry => sentenceLabel(entry.decision) + ' by ' + entry.approver + ', ' + instant(entry.decidedAt)
        + (entry.remarks ? ' — ' + entry.remarks : '')).join('; ') || 'Awaiting decision'],
    ['Pending reviewers', record => record.pendingApprovers?.map(person => person.name).join(', ')],
    ['Disposal date', 'disposalDate'], ['Completed by', 'completedBy'], ['Remarks', 'remarks']];

const read = (record, field) => typeof field === 'function' ? field(record) : record[field];

export function AssetApprovalWorkflow({ kind, data, actions, role, canRequest, api = physicalAssetApi, evidenceApi }) {
    const state = useApprovalData(kind, api);
    const [open, setOpen] = useState(null);
    const transfers = kind === 'transfers';
    const isAdmin = role === 'admin';
    const approval = transfers ? state.overview?.transferApproval : state.overview?.disposalApproval;
    const userId = state.overview?.userId;
    const canComplete = transfers ? canRequest : isAdmin && state.overview?.actions?.completeDisposal === true;
    const selected = open?.record && (state.items.find(item => item.id === open.record.id) ?? open.record);
    const mayUpload = selected && canRequest && (isAdmin || selected.requestedById === userId)
        && ['requested', 'pending_approval', 'approved'].includes(selected.status);
    const columns = transfers ? transferColumns : disposalColumns;
    const details = transfers ? transferDetails : disposalDetails;
    const close = () => setOpen(null);
    // Refresh the list and the asset register, since approval can move custody or dispose an asset.
    const refresh = async () => { await state.reload(); await actions.load(); };
    const act = (record, action) => async payload => {
        await (transfers ? api.transferAction(record.id, action, payload) : api.disposalAction(record.id, action, payload));
        await refresh();
    };
    const pendingStatus = transfers ? 'requested' : 'pending_approval';

    function buttons(record) {
        const own = record.requestedById === userId;
        const list = [];
        if (record.status === pendingStatus && approval?.canApprove && !own) {
            list.push(<ActionIconButton key="a" icon={CheckCircle2} label="Approve" aria-label={'Approve ' + record.reference}
                onClick={() => setOpen({ mode: 'approve', record })}/>);
            list.push(<ActionIconButton key="r" icon={XCircle} label="Reject" aria-label={'Reject ' + record.reference}
                onClick={() => setOpen({ mode: 'reject', record })}/>);
        }
        if (record.status === 'approved' && canComplete) {
            list.push(<button key="c" type="button" className="asset-button" onClick={() => setOpen({ mode: 'complete', record })}>Complete</button>);
        }
        const openStatuses = transfers ? ['requested', 'approved'] : ['requested', 'pending_approval', 'approved'];
        if (openStatuses.includes(record.status) && (own || isAdmin) && canRequest) {
            list.push(<button key="x" type="button" className="asset-button" onClick={() => setOpen({ mode: 'cancel', record })}>Cancel</button>);
        }
        return list;
    }

    const Icon = transfers ? Repeat2 : Archive;
    const title = transfers ? 'Transfer Requests' : 'Disposal Requests';
    return <section className="asset-panel asset-operations-panel" aria-label={title}>
        <AuthorityNotice approval={approval} label={transfers ? 'transfer' : 'disposal'}
            canConfigure={state.overview?.actions?.configureApprovers === true} onConfigure={() => setOpen({ mode: 'settings' })}/>
        <div className="asset-toolbar">
            <h2>{title}</h2>
            {canRequest && <button type="button" className="asset-button asset-button--primary"
                disabled={state.status !== 'ready' || approval?.canRequest !== true}
                onClick={() => setOpen({ mode: 'add' })}><Icon size={16} aria-hidden="true"/> {transfers ? 'Request Transfer' : 'Request Disposal'}</button>}
        </div>
        {state.status === 'loading' && <p className="asset-directory-status" role="status">Loading requests…</p>}
        {state.status === 'error' && <div className="asset-directory-status" role="alert"><p>{state.error}</p>
            <button type="button" className="admin-records-button" onClick={state.reload}>Retry</button></div>}
        {state.status === 'ready' && (state.items.length ? <div className="asset-table-wrap">
            <table className="admin-records-table">
                <thead><tr>{columns.map(([label]) => <th key={label} scope="col">{label}</th>)}<th scope="col">Actions</th></tr></thead>
                <tbody>{state.items.map(record => <tr key={record.id}>
                    {columns.map(([label, field]) => {
                        const value = read(record, field);
                        return <td key={label}>{label === 'Status' ? <span className="asset-badge">{value}</span> : value || '—'}</td>;
                    })}
                    <td><div className="asset-row-actions">
                        <ActionIconButton icon={Eye} label="View" aria-label={'View ' + record.reference} onClick={() => setOpen({ mode: 'view', record })}/>
                        {buttons(record)}
                    </div></td>
                </tr>)}</tbody>
            </table>
        </div> : <p className="asset-empty">{transfers ? 'No transfer requests have been recorded.' : 'No disposal requests have been recorded.'}</p>)}
        {open?.mode === 'settings' && <ApproverSettingsDialog api={api} onClose={close} onSaved={state.reload}/>}
        {open?.mode === 'add' && (transfers
            ? <TransferRequestDialog data={data} api={{ createTransfer: async payload => { await api.createTransfer(payload); await refresh(); } }} onClose={close}/>
            : <DisposalRequestDialog data={data} requests={state.items} api={{ createDisposal: async payload => { await api.createDisposal(payload); await refresh(); } }} onClose={close}/>)}
        {open?.mode === 'approve' && <DecisionDialog title={'Approve ' + open.record.reference} action="Approve" onClose={close}
            onSubmit={act(open.record, 'approve')}/>}
        {open?.mode === 'reject' && <DecisionDialog title={'Reject ' + open.record.reference} action="Reject" remarksRequired onClose={close}
            onSubmit={act(open.record, 'reject')}/>}
        {open?.mode === 'cancel' && <DecisionDialog title={'Cancel ' + open.record.reference} action="Cancel Request" onClose={close}
            onSubmit={act(open.record, 'cancel')}/>}
        {open?.mode === 'complete' && (transfers
            ? <DecisionDialog title={'Complete ' + open.record.reference} action="Complete Transfer" onClose={close} onSubmit={act(open.record, 'complete')}/>
            : <CompleteDisposalDialog record={selected} onClose={close} onEvidence={() => setOpen({ mode: 'view', record: selected })}
                api={{ disposalAction: async (id, action, payload) => { await api.disposalAction(id, action, payload); await refresh(); } }}/>)}
        {open?.mode === 'view' && <AssetDialog title={selected.reference + ' · ' + selected.assetCode} onClose={close}>
            <AssetFacts entries={[...columns, ...details].map(([label, field]) => [label, read(selected, field)])}/>
            {!transfers && <DisposalEvidence record={selected} uploadAllowed={mayUpload} reload={state.reload} api={evidenceApi}/>}
            <button className="asset-button" type="button" onClick={close}>Close</button>
        </AssetDialog>}
    </section>;
}
