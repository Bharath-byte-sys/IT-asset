import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { contractApi } from '../../api/subscription-contract.api.js';
import { statusLabel } from '../admin/records/subscriptionPresentation.js';
import { approvalMoney, approvalPath } from '../approvals/approval-presentation.js';
import { ContractActionButtons, ContractResourceStatus, stringFields, useContractResource } from './ContractResource.jsx';

const choices = {
    suspend: { label: 'Suspend', status: 'suspended',
        effect: 'New license allocations and renewal processing pause. Existing assignments and posted costs are preserved.' },
    reactivate: { label: 'Resume', status: 'active',
        effect: 'License allocations and eligible renewals can resume. Existing assignments and posted costs are preserved.' },
    cancel: { label: 'Cancel', status: 'cancelled',
        effect: 'New license allocations and renewals stop. Any applicable open financial period closes. Existing assignments and posted costs are preserved.' },
};

export function StatusChangeImpact({ impact = {}, action }) {
    return <section className="contract-panel" aria-label="Status change impact">
        <h4>Impact</h4>
        {choices[action] && <p>{choices[action].effect}</p>}
        <dl className="admin-records-details">
            <div><dt>License pools</dt><dd>{impact.licensePools ?? 'Unavailable'}</dd></div>
            <div><dt>Assigned licenses</dt><dd>{impact.assignedSeats ?? 'Unavailable'}</dd></div>
            <div><dt>Pending reservations</dt><dd>{impact.pendingReservations ?? 'Unavailable'}</dd></div>
            <div><dt>Recorded renewal date</dt><dd>{impact.renewalDate ?? 'Unavailable'}</dd></div>
            {action === 'cancel' && impact.financialThroughDate &&
                <div><dt>Financial period closes through</dt><dd>{impact.financialThroughDate}</dd></div>}
        </dl>
        {action === 'cancel' && (impact.financialPeriods?.length ? <ul className="contract-list">
            {impact.financialPeriods.map(period => <li key={period.id}>
                <span>Period #{period.id} from {period.effectiveFrom}</span>
                <span>{period.monthlyEquivalent != null ? 'Monthly equivalent ' : 'Period amount '}
                    {approvalMoney(period.monthlyEquivalent ?? period.totalAmount, period.currency)}</span>
            </li>)}
        </ul> : <p>No open financial periods were identified for closure.</p>)}
    </section>;
}

export function SubscriptionStatusChange({ subscriptionId, handleSessionError, onBusy, disabled = false, showCancellationBlocker = false }) {
    const load = useCallback(async signal => {
        try {
            return await contractApi.statusChangePreview(subscriptionId, signal);
        } catch (error) {
            if ([403, 404].includes(error.status) || error.code === 'STATUS_CHANGE_SCHEMA_UNAVAILABLE') return null;
            throw error;
        }
    }, [subscriptionId]);
    const resource = useContractResource(load, handleSessionError);
    const [open, setOpen] = useState(false);
    const [action, setAction] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [submittedId, setSubmittedId] = useState(null);
    const pending = useRef(false);
    const preview = resource.data;
    const allowed = Object.keys(choices).filter(key => preview?.actions?.[key] === true);

    function close() {
        setOpen(false);
        setAction('');
        setError('');
    }

    async function submit(event) {
        event.preventDefault();
        if (!allowed.includes(action) || pending.current || disabled) return;
        const value = stringFields(event.currentTarget);
        const reason = value('reason');
        if (!reason) {
            setError('Enter a reason for the status change.');
            return;
        }
        const payload = { action, reason, ...(action === 'cancel' && { effectiveDate: preview.effectiveDate }) };
        pending.current = true;
        setSaving(true);
        onBusy?.(true);
        setError('');
        try {
            const item = await contractApi.requestStatusChange(subscriptionId, payload);
            setSubmittedId(item.id);
            close();
            resource.refresh();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not submit the status-change request.');
        } finally {
            pending.current = false;
            setSaving(false);
            onBusy?.(false);
        }
    }

    if (!preview && !resource.loading && !resource.error && !submittedId) return null;
    const pendingId = submittedId ?? preview?.pendingRequestId;
    return <section className="contract-panel" aria-label="Status change requests">
        <h3>Status change requests</h3>
        <ContractResourceStatus resource={resource} label="status change eligibility"/>
        {submittedId && <p role="status">Status change submitted for approval. The current status remains in effect.</p>}
        {pendingId != null && <p><Link to={approvalPath('manager', pendingId)}>View request #{pendingId}</Link></p>}
        {preview?.blockedReason && <p>{preview.blockedReason}</p>}
        {showCancellationBlocker && !preview?.blockedReason && preview?.impact?.cancellationBlockedReason &&
            <p>{preview.impact.cancellationBlockedReason}</p>}
        {!open && allowed.length > 0 && <button type="button" className="admin-records-button" disabled={disabled}
            onClick={() => { setSubmittedId(null); setOpen(true); }}>Request Status Change</button>}
        {open && preview && <form className="subscription-form" onSubmit={submit}>
            <p>Current status <strong>{statusLabel(preview.status)}</strong></p>
            <fieldset className="subscription-form-fields" disabled={saving || disabled}>
                <label>Requested status
                    <select value={action} required onChange={event => { setAction(event.target.value); setError(''); }}>
                        <option value="">Choose a status</option>
                        {allowed.map(key => <option key={key} value={key}>
                            {statusLabel(choices[key].status)} ({choices[key].label})
                        </option>)}
                    </select>
                </label>
                {action === 'cancel' && <label>Effective date (UTC)
                    <input type="date" value={preview.effectiveDate ?? ''} readOnly/>
                </label>}
                {action && action !== 'cancel' && <p>The change takes effect on approval.</p>}
                <label>Reason<textarea name="reason" rows={3} required maxLength={255}/></label>
            </fieldset>
            {action && <StatusChangeImpact impact={preview.impact} action={action}/>}
            {error && <div className="subscription-form-error" role="alert"><p>{error}</p>
                <button className="admin-records-button" type="button" onClick={() => { close(); resource.refresh(); }}>
                    Refresh eligibility
                </button>
            </div>}
            <ContractActionButtons saving={saving} disabled={disabled || !allowed.includes(action)}
                submitLabel="Submit status change request" onCancel={close}/>
        </form>}
    </section>;
}
