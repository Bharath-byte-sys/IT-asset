import { useCallback, useRef, useState } from 'react';
import { contractApi } from '../../api/subscription-contract.api.js';
import { statusLabel } from '../admin/records/subscriptionPresentation.js';
import { formatSubscriptionMoney } from '../admin/records/subscriptionPresentation.js';
import { AllocationActionDialog } from '../licenses/AllocationActionDialog.jsx';
import { ContractActionButtons, ContractResourceStatus, stringFields, useContractResource } from './ContractResource.jsx';

const transitions = {
    suspend: ['Suspend', 'New license allocations will stop. Existing assignments and financial history are preserved.'],
    reactivate: ['Reactivate', 'An eligible current term can resume license operations.'],
    cancel: ['Cancel subscription', 'Cancellation stops new allocations. Existing assignments and pending reservations must be revoked separately. The applicable financial period closes and previously closed expenditure is preserved.'],
    expire: ['Expire', 'New license allocations will stop. You can still view the contract and its history.'],
    archive: ['Archive', 'The contract will move to the Archived filter. Its financial and operational history stays available.'],
};

export function ContractLifecycle({ subscriptionId, subscriptionName, domain = false, handleSessionError, onChanged, onBusy }) {
    const load = useCallback(signal => contractApi.lifecycle(subscriptionId, signal), [subscriptionId]);
    const resource = useContractResource(load, handleSessionError);
    const [action, setAction] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [saving, setSaving] = useState(false);
    const [selectedAllocation, setSelectedAllocation] = useState(null);
    const pending = useRef(false);
    const { data } = resource;
    const impact = data?.impact;
    const eligibleActions = Object.keys(transitions).filter(name => data?.actions?.[name] === true);
    const canRevoke = impact?.canRevoke === true && ['cancelled', 'expired'].includes(data.status);
    const outstanding = impact?.openAllocations ?? [];
    const labelFor = name => domain && name === 'cancel' ? 'Cancel domain' : transitions[name][0];

    function selectAction(name) {
        setAction(name);
        setError('');
        setNotice('');
    }

    async function submit(event) {
        event.preventDefault();
        if (!eligibleActions.includes(action) || pending.current) return;
        const value = stringFields(event.currentTarget);
        const reason = value('reason');
        if (!reason) {
            setError('Enter a reason for the status change.');
            return;
        }
        const values = { reason };
        if (action === 'cancel') {
            if (!value('confirmed')) {
                setError('Confirm the cancellation after reviewing its impact.');
                return;
            }
            values.cancellationDate = value('cancellationDate');
            values.confirmed = true;
        }
        pending.current = true;
        setSaving(true);
        onBusy(true);
        setError('');
        try {
            const updated = await contractApi.transition(subscriptionId, action, values);
            resource.replace(updated);
            selectAction('');
            setNotice('Subscription status saved as ' + statusLabel(updated.status) + '.');
            onChanged(updated.status);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not update the subscription status.');
        } finally {
            pending.current = false;
            setSaving(false);
            onBusy(false);
        }
    }

    function closeAllocation() {
        const trigger = selectedAllocation.trigger;
        setSelectedAllocation(null);
        requestAnimationFrame(() => trigger?.focus({ preventScroll: true }));
    }

    return <section className="contract-panel" aria-label="Contract lifecycle">
        <h3>Contract lifecycle</h3>
        <ContractResourceStatus resource={resource} label="contract lifecycle"/>
        {data && <>
            <dl className="admin-records-details">
                <div><dt>Status</dt><dd>{statusLabel(data.status)}</dd></div>
                {!domain && <>
                    <div><dt>Assigned licenses</dt><dd>{impact.assignedSeats ?? 'Unavailable'}</dd></div>
                    <div><dt>Pending reservations</dt><dd>{impact.pendingReservations ?? 'Unavailable'}</dd></div>
                </>}
                {data.cancelledOn && <div><dt>Cancelled on</dt><dd>{data.cancelledOn}</dd></div>}
            </dl>
            {impact.cancellationBlockedReason && <p>{impact.cancellationBlockedReason}</p>}
            {impact.archiveApprovalPending && <p>Resolve the pending renewal approval before archiving.</p>}
            {!eligibleActions.length && !impact.cancellationBlockedReason && !impact.archiveApprovalPending &&
                <p>{data.status === 'draft' ? 'Use the purchase readiness checklist to prepare the contract and submit any required approval.'
                    : data.status === 'archived' ? 'Archived contracts retain their recorded history.'
                        : 'Direct lifecycle changes require an authorized administrator and an eligible contract status.'}</p>}
            {!action && eligibleActions.length > 0 && <div className="admin-records-actions">
                {eligibleActions.map(name => <button key={name} type="button" className="admin-records-button"
                    onClick={() => selectAction(name)}>{labelFor(name)}</button>)}
            </div>}
            {notice && <p role="status">{notice}</p>}
            {(action === 'cancel' || ['cancelled', 'expired'].includes(data.status)) && outstanding.length > 0 &&
                <div className="contract-outstanding">
                    <h4>Outstanding allocations</h4>
                    <p>{action === 'cancel' ? 'Review these assigned and reserved licenses before cancelling.'
                        : 'Reclaim assigned and reserved licenses before archiving.'}</p>
                    <ul className="contract-list">
                        {outstanding.map(item => <li key={item.id}>
                            <span>{item.employeeName ?? 'Employee #' + item.employeeId} · {statusLabel(item.status)}</span>
                            {canRevoke && <button type="button" className="admin-records-button"
                                onClick={event => setSelectedAllocation({ item, trigger: event.currentTarget })}
                                aria-label={'Revoke allocation ' + item.id}>Revoke</button>}
                        </li>)}
                    </ul>
                </div>}
            {action && <form className="subscription-form" onSubmit={submit}>
                <h4>{labelFor(action)}</h4>
                <p>{domain && action === 'cancel'
                    ? 'Cancellation closes the applicable financial period and preserves previously closed expenditure.'
                    : transitions[action][1]}</p>
                {action === 'cancel' && <section aria-label="Cancellation impact" className="contract-panel">
                    <h5>Financial impact</h5>
                    {impact.financialThroughDate && <p>The financial period closes through {impact.financialThroughDate}.</p>}
                    {impact.financialPeriods?.length ? <ul className="contract-list">
                        {impact.financialPeriods.map(period => <li key={period.id}>
                            <span>Period #{period.id} · {period.effectiveFrom}</span>
                            <span>{formatSubscriptionMoney(period.currency, period.monthlyEquivalent, 'monthly') ?? '\u2014'}</span>
                        </li>)}
                    </ul> : <p>No open financial periods were found.</p>}
                    <label>Cancellation date (UTC)
                        <input name="cancellationDate" type="date" defaultValue={impact.cancellationDate} required
                            min={impact.cancellationDate} max={impact.cancellationDate} disabled={saving}/>
                    </label>
                    <label className="subscription-purchase-verification">
                        <input type="checkbox" name="confirmed" required disabled={saving}/>
                        <span>{domain ? 'I reviewed the financial impact.' : 'I reviewed the financial impact and outstanding licenses.'}</span>
                    </label>
                </section>}
                <fieldset className="subscription-form-fields" disabled={saving}>
                    <label>Reason<textarea name="reason" rows={3} required maxLength={255}/></label>
                </fieldset>
                {error && <p role="alert" className="subscription-form-error">{error}</p>}
                <ContractActionButtons saving={saving} submitLabel={'Confirm ' + labelFor(action).toLowerCase()}
                    onCancel={() => selectAction('')}/>
            </form>}
            {selectedAllocation && <AllocationActionDialog mode="revoke"
                item={{ ...selectedAllocation.item, subscriptionName }} onClose={closeAllocation}
                handleSessionError={handleSessionError} onSaved={() => {
                    closeAllocation();
                    setNotice('Outstanding allocation revoked.');
                    resource.refresh();
                }}/>}
        </>}
    </section>;
}
