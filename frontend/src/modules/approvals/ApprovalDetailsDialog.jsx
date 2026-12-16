import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { approvalsApi } from '../../api/approvals.api.js';
import { SubscriptionDocumentDisclosure } from '../subscription-contract/SubscriptionDocuments.jsx';
import { statusLabel, subscriptionCycles } from '../admin/records/subscriptionPresentation.js';
import { StatusChangeImpact } from '../subscription-contract/SubscriptionStatusChange.jsx';
import { ApprovalTimeline } from './ApprovalHistory.jsx';
import { approvalDate, approvalMoney, approvalStatuses, approvalText, approvalTypes } from './approval-presentation.js';

const options = {
    approve: { label: 'Approve', result: 'Request approved.' },
    reject: { label: 'Reject', result: 'Request rejected.', required: true },
    return: { label: 'Send Back', result: 'Request returned for correction.', required: true },
    withdraw: { label: 'Withdraw', result: 'Request withdrawn.' },
};
const cycles = Object.fromEntries(subscriptionCycles);

function ApprovalFacts({ item }) {
    const snapshot = item.snapshot ?? {};
    const amount = value => approvalMoney(value, snapshot.currency ?? item.currency);
    const renewal = item.requestType === 'renewal';
    const statusChange = item.requestType === 'status_change';
    const purchasedDomain = snapshot.domainPurchase === true;
    const domain = purchasedDomain || snapshot.domainRenewal === true;
    const fields = [
        ['Request ID', item.id], ['Request type', item.amendment ? 'Contract amendment' : approvalTypes[item.requestType]],
        ['Status', approvalStatuses[item.status]], ['Requested by', item.requesterName], ['Submitted date (UTC)', approvalDate(item.submittedAt)],
        [domain ? 'Domain' : 'Subscription', item.subscriptionName], ['Vendor', item.vendorName], ['Product', item.productName],
        ...(statusChange ? [
            ['Subscription ID', item.subscriptionId], ['Current status at submission', statusLabel(snapshot.currentStatus)],
            ['Requested status', statusLabel(snapshot.requestedStatus)], ['Reason', snapshot.reason],
            ['Effective date (UTC)', snapshot.effectiveDate ?? (item.status === 'approved' ? approvalDate(item.decisionAt) : 'On approval')],
        ] : [
            ...(purchasedDomain ? [['Invoice number', snapshot.invoiceNumber], ['Invoice date', snapshot.invoiceDate]]
                : domain ? [] : [['Plan', snapshot.planName], ['License type', snapshot.licenseTypeName], ['Purchased seats', snapshot.purchasedQuantity]]),
            ['Billing cycle', cycles[snapshot.billingCycle] ?? snapshot.billingCycle],
            ...(item.amendment ? [
                ['Amendment reason', snapshot.reason], ['Auto renewal', snapshot.autoRenewal ? 'Yes' : 'No'],
                ['Renewal notice days', snapshot.renewalNoticeDays], ['PO number', snapshot.purchaseOrderNumber],
                ['Maximum allowed users', snapshot.maximumAllowedUsers], ['Billing months', snapshot.billingMonths],
                ['Pricing model', snapshot.pricingModel === 'per_seat' ? 'Per seat' : 'Fixed price'],
                ['Exchange currency', snapshot.exchangeCurrency], ['Exchange rate', snapshot.exchangeRate],
            ] : []),
            [domain ? 'Registration date' : 'Start date', item.amendment && snapshot.effectiveOnApproval ? 'On approval (UTC)' : snapshot.startDate ?? snapshot.effectiveFrom], ['Billing start date', snapshot.billingStartDate],
            [domain ? 'Expiry date' : 'End date', snapshot.endDate], ['Renewal date', snapshot.renewalDate],
            [domain ? 'Base purchase amount' : 'Unit price', amount(snapshot.unitPrice)], ['Discount', amount(snapshot.discountAmount)],
            ['Tax percentage', snapshot.taxPercentage == null ? null : snapshot.taxPercentage + '%'],
            ['Tax amount', amount(snapshot.taxAmount)],
            [renewal ? 'Current contract total' : 'Total contract cost', amount(snapshot.totalAmount ?? (renewal ? null : item.requestedAmount))],
            ['Monthly equivalent cost', amount(snapshot.monthlyEquivalent)],
            [renewal ? 'Current contract currency' : 'Currency', snapshot.currency ?? item.currency],
            ...(renewal ? [
                ['Requested renewal amount', approvalMoney(item.requestedAmount, item.currency)],
                ...(domain ? [] : [['Requested renewal quantity', snapshot.expectedSeats]]),
                ...(snapshot.previousRenewalId ? [['Replaces request', snapshot.previousApprovalRequestId
                    ? '#' + snapshot.previousApprovalRequestId : 'Cancelled renewal review']] : []),
            ] : []),
            [domain ? 'Owner' : 'Subscription owner', snapshot.ownerName], ['Responsible IT Manager', snapshot.responsibleManagerName],
        ]),
        ['BUH', item.buhName], ['Division', item.divisionName], ['Department', item.departmentName],
    ];
    if (item.decisionAt) {
        fields.push(['Decided by', item.decisionActorName], ['Decision date (UTC)', approvalDate(item.decisionAt)],
            ['Decision remarks', item.remarks]);
    }
    return <dl className="admin-records-details approval-facts">
        {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{approvalText(value)}</dd></div>)}
    </dl>;
}

export function ApprovalDetailsDialog({ requestId, onClose, onDecision, handleSessionError }) {
    const modal = useRef(null);
    const pending = useRef(false);
    const heading = useId();
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [mode, setMode] = useState('');
    const [error, setError] = useState(null);
    const [submitting, setSubmitting] = useState(false);
    const [notice, setNotice] = useState('');
    const current = result?.attempt === attempt ? result : null;
    const item = current?.item;
    const option = options[mode];
    const statusChange = item?.requestType === 'status_change';
    const requiresRemarks = option?.required || (statusChange && mode === 'approve');

    useLayoutEffect(() => {
        const element = modal.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void approvalsApi.detail(requestId, controller.signal).then(item => {
            if (!controller.signal.aborted) setResult({ attempt, item });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ attempt, error });
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, requestId]);

    function close() {
        if (!pending.current) onClose();
    }

    function reset() {
        setMode('');
        setError(null);
    }

    async function decide(event) {
        event.preventDefault();
        if (!option || !item?.actions?.[mode] || pending.current) return;
        const remarks = String(new FormData(event.currentTarget).get('remarks') ?? '').trim();
        pending.current = true;
        setSubmitting(true);
        setError(null);
        try {
            const updated = await approvalsApi.decision(requestId, mode, remarks);
            setResult({ attempt, item: updated });
            setNotice(option.result);
            reset();
            onDecision();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure);
        } finally {
            pending.current = false;
            setSubmitting(false);
        }
    }

    return <dialog ref={modal} className="admin-records-dialog approval-detail-dialog" aria-labelledby={heading}
        aria-busy={!current || submitting || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close request details"
                disabled={submitting} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>Approval request #{requestId}</h2>
            {!current && <p role="status">Loading request details…</p>}
            {current?.error && <div role="alert" className="subscription-form-error">
                <p>{current.error.message}</p>
                <button type="button" className="admin-records-button" onClick={() => setAttempt(value => value + 1)}>Retry</button>
            </div>}
            {notice && <p role="status">{notice}</p>}
            {item && <>
                {option ? <form className="subscription-form" onSubmit={decide}>
                    <h3>{option.label} request</h3>
                    <fieldset className="subscription-form-fields" disabled={submitting}>
                        <label>{mode === 'reject' ? 'Rejection reason' : mode === 'return' ? 'Correction remarks' : requiresRemarks ? 'Approval remarks' : 'Remarks (optional)'}
                            <textarea name="remarks" rows={4} maxLength={255} autoFocus/>
                        </label>
                        {mode === 'reject' && item.requestType === 'renewal' &&
                            <p>Rejection is final and cannot be edited. Use Send Back to ask for a corrected quote.</p>}
                    </fieldset>
                    {error && <div role="alert" className="subscription-form-error">
                        <p>{error.message}</p>
                        {error.status === 409 && <button type="button" className="admin-records-button" onClick={() => {
                            reset();
                            setAttempt(value => value + 1);
                        }}>Reload request</button>}
                    </div>}
                    <div className="admin-records-actions">
                        <button type="submit" disabled={submitting || error?.status === 409}
                            className="admin-records-button admin-records-primary">{submitting ? 'Saving…' : 'Confirm ' + option.label}</button>
                        <button type="button" disabled={submitting} className="admin-records-button" onClick={reset}>Back to request</button>
                    </div>
                </form> : <>
                    {item.status === 'pending' && !Object.keys(options).some(action => item.actions?.[action]) &&
                        <p>Waiting for an authorized decision.</p>}
                    <div className="admin-records-actions">
                        {Object.entries(options).filter(([action]) => item.actions?.[action]).map(([action, config]) =>
                            <button type="button" key={action} className={'admin-records-button' + (action === 'approve' ? ' admin-records-primary' : '')}
                                onClick={() => setMode(action)}>{config.label}</button>)}
                        <button type="button" className="admin-records-button" onClick={close}>Close</button>
                    </div>
                </>}
                <ApprovalFacts item={item}/>
                {statusChange && <StatusChangeImpact impact={item.snapshot?.impact} action={item.snapshot?.action}/>}
                {item.isDemo && <p role="status">This approval history is read-only.</p>}
                {item.snapshot?.invoiceDocumentId && <SubscriptionDocumentDisclosure label="Review supplier invoice"
                    subscriptionId={item.subscriptionId} documentType="invoice" relatedRecordId={item.snapshot.invoiceId}
                    documentId={item.snapshot.invoiceDocumentId} disabled={submitting} handleSessionError={handleSessionError}/>}
                {item.snapshot?.domainPurchase && item.status === 'approved' &&
                    <p>Use Verify &amp; Activate in the Domain directory to activate the approved purchase.</p>}
                <section className="approval-history" aria-label="Approval history">
                    <h3>Approval history</h3>
                    <ApprovalTimeline events={item.history}/>
                </section>
            </>}
        </div>
    </dialog>;
}
