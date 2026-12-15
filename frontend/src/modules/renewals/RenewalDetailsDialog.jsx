import { expenseText } from '../finance/expense-text.js';
import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { renewalsApi } from '../../api/renewals.api.js';
import { subscriptionCycles } from '../admin/records/subscriptionPresentation.js';
import { FinancialDetails } from '../finance/FinancialDetails.jsx';
import { SubscriptionDocumentDisclosure } from '../subscription-contract/SubscriptionDocuments.jsx';
import { renewalApprovedTotal, renewalFields, renewalStatuses, renewalValue } from './renewals-presentation.js';
import { RenewalCompletionFields, readRenewalCompletion } from './RenewalCompletionFields.jsx';
import { approvalPath, approvalStatuses } from '../approvals/approval-presentation.js';

const cycles = Object.fromEntries(subscriptionCycles);
const formDetails = {
    review: { capability: 'canReview', title: 'Renewal forecast', button: 'Save renewal review', notice: 'Renewal review saved.' },
    restart: { capability: 'canRestart', title: 'New renewal request', button: 'Save new renewal request', notice: 'New renewal request saved.' },
    cancel: { capability: 'canCancel', title: 'Cancel renewal review', button: 'Confirm review cancellation', notice: 'Renewal review cancelled.' },
    submit: { capability: 'canSubmit', title: 'Submit renewal for approval', button: 'Confirm submission', notice: 'Renewal submitted for approval.' },
    complete: { capability: 'canComplete', title: 'Complete renewal', button: 'Confirm renewal completion', notice: 'Renewal completed and financial period saved.' },
};

function PreviousRenewals({ items, workspace }) {
    const heading = useId();
    return <section aria-labelledby={heading}>
        <h3 id={heading}>Previous requests for this term</h3>
        <ul className="renewal-previous">{items.map(previous => <li key={previous.renewalId}>
            <strong>{renewalStatuses[previous.renewalStatus]}</strong>{' '}
            {renewalValue(renewalApprovedTotal(previous))}{' \u00b7 '}{renewalValue(previous.expectedSeats)} seats
            {previous.decidedAt && ' \u00b7 ' + previous.decidedAt.slice(0, 10)}
            {previous.decisionReason && ' \u00b7 ' + previous.decisionReason}
            {previous.cancelledAt && ' \u00b7 Cancelled ' + previous.cancelledAt.slice(0, 10)}
            {previous.cancellationReason && ' \u00b7 ' + previous.cancellationReason}
            {previous.approvalRequestId != null && <>{' \u00b7 '}
                <Link to={approvalPath(workspace, previous.approvalRequestId)}>Approval request #{previous.approvalRequestId}</Link></>}
        </li>)}</ul>
    </section>;
}

function ReviewInputs({ item, cancel, restart, disabled }) {
    const seatless = item.purchasedSeats == null;
    if (cancel) {
        return <fieldset className="subscription-form-fields" disabled={disabled}>
            <p>{item.renewalStatus === 'renewal_approved'
                ? 'The approved quote will not be renewed. The subscription stays on its current term and the approval history is kept.'
                : 'Withdraw this review while keeping the subscription on its current term.'}</p>
            <label>Cancellation reason<textarea name="reason" rows={3} maxLength={255}/></label>
        </fieldset>;
    }
    return <fieldset className="subscription-form-fields" disabled={disabled}>
        {restart && <p>The finalized request stays unchanged. This saves a new request linked to it, which needs its own approval.</p>}
        <div className="subscription-form-row">
            <label>Expected renewal cost
                <input name="expectedRenewalCost" inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                    maxLength={15} required defaultValue={item.expectedRenewalCost ?? ''}/>
            </label>
            <label>Expected currency
                <input name="renewalCurrency" pattern="[A-Za-z]{3}" maxLength={3} required
                    defaultValue={item.renewalCurrency ?? item.currency ?? ''}/>
            </label>
        </div>
        <label>Expected seats
            <input name="expectedSeats" type="number" min={seatless ? 0 : 1} max="2147483647" step="1" required
                defaultValue={seatless ? 0 : item.expectedSeats ?? item.purchasedSeats}/>
        </label>
        {seatless && <p>{item.isDomain ? 'A domain has no license seats, so keep the expected seats at 0.'
            : 'No active license pool is recorded for this subscription, so keep the expected seats at 0.'}</p>}
        <label>Review remarks<textarea name="remarks" rows={3} maxLength={1000} defaultValue={restart ? '' : item.remarks ?? ''}/></label>
    </fieldset>;
}

export function RenewalDetailsDialog({ selection, onClose, onSaved, handleSessionError, workspace }) {
    const dialog = useRef(null);
    const pending = useRef(false);
    const heading = useId();
    const [mode, setMode] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    const [saving, setSaving] = useState(false);
    const [uploadingDocument, setUploadingDocument] = useState(false);
    const [saveError, setSaveError] = useState(null);
    const response = result?.attempt === attempt ? result : null;
    const item = response?.item;
    const termId = selection.termId;
    const form = formDetails[mode];
    const stale = saveError?.status === 409;

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void renewalsApi.detail(termId, controller.signal).then(record => {
            if (!controller.signal.aborted) setResult({ attempt, item: record });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ attempt, error });
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, termId]);

    function close() {
        if (pending.current || uploadingDocument) return;
        dialog.current.close();
        onClose();
    }

    function resetMode() {
        setMode('');
        setSaveError(null);
    }

    function reload() {
        resetMode();
        setAttempt(value => value + 1);
    }

    async function submit(event) {
        event.preventDefault();
        if (!item?.revision || stale || pending.current || uploadingDocument || !item[form?.capability]) return;
        const data = new FormData(event.currentTarget);
        const value = field => String(data.get(field) ?? '').trim();
        pending.current = true;
        setSaving(true);
        setSaveError(null);
        try {
            if (mode === 'cancel') {
                await renewalsApi.cancelReview(termId, { revision: item.revision, reason: value('reason') });
            } else if (mode === 'submit') {
                await renewalsApi.submitReview(termId, item.revision);
            } else if (mode === 'complete') {
                await renewalsApi.complete(termId, readRenewalCompletion(data, item.revision, item.isDomain === true));
            } else {
                await renewalsApi.review(termId, {
                    revision: item.revision, expectedRenewalCost: value('expectedRenewalCost'),
                    renewalCurrency: value('renewalCurrency').toUpperCase(),
                    expectedSeats: Number(value('expectedSeats')), remarks: value('remarks'),
                });
            }
            dialog.current?.close();
            onSaved(form.notice);
        } catch (error) {
            if (!handleSessionError(error)) setSaveError(error);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog className="admin-records-dialog renewal-detail-dialog" ref={dialog} aria-labelledby={heading}
        aria-busy={!response || saving || uploadingDocument || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close renewal details"
                disabled={saving || uploadingDocument} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>Renewal details</h2>
            <p>{renewalValue(item?.subscriptionName ?? selection.subscriptionName)}</p>
            {!response && <p role="status">Loading renewal details&hellip;</p>}
            {response?.error && <div role="alert">
                <p>{expenseText(response.error.message)}</p>
                <button className="admin-records-button" type="button" onClick={reload}>Retry</button>
            </div>}
            {item && <>
                <dl className="admin-records-details renewal-details-grid">
                    {[
                        ['Vendor', item.vendorName], ['Product', item.productName],
                        ...renewalFields.map(([label, get]) => [label, get(item)]),
                        ...(item.overdue ? [['Renewal schedule', 'Overdue']] : []),
                        ['Billing cycle', cycles[item.billingCycle]], ['Service start', item.startDate], ['Service end', item.endDate],
                        ['Auto-renewal', item.autoRenewal ? 'Enabled' : 'Disabled'],
                        ['Assigned seats', item.assignedSeats], ['Pending reservations', item.pendingSeats],
                        ['Expected seats', item.expectedSeats], ['Renewal notice days', item.renewalNoticeDays],
                        ['Review remarks', item.remarks], ['Decision reason', item.decisionReason],
                        ...(item.cancellationReason ? [['Cancellation reason', item.cancellationReason]] : []),
                        ...(item.approvalRequestStatus ? [['Approval request status', approvalStatuses[item.approvalRequestStatus]]] : []),
                        ...[['Reviewed at', item.reviewedAt], ['Decided at', item.decidedAt], ['Cancelled at', item.cancelledAt], ['Renewed at', item.completedAt]]
                            .filter(([, value]) => value),
                    ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{renewalValue(value)}</dd></div>)}
                </dl>
                {item.previousRenewals?.length > 0 && <PreviousRenewals items={item.previousRenewals} workspace={workspace}/>}
                {!!item.subscriptionId && <FinancialDetails subscriptionId={item.subscriptionId} handleSessionError={handleSessionError}
                    label="Subscription financial history" showRecognitionPreview={false}/>}
                {!form && item.subscriptionId != null && item.renewalId != null && <SubscriptionDocumentDisclosure
                    label="Renewal documents" subscriptionId={item.subscriptionId} documentType="renewal"
                    relatedRecordId={item.renewalId} handleSessionError={handleSessionError} onBusy={setUploadingDocument}/>}
                {item.approvalRequestId != null && item.canViewApprovalRequest !== false && <p className="approval-history-heading">
                    <Link to={approvalPath(workspace, item.approvalRequestId)}>View approval request #{item.approvalRequestId}</Link>
                </p>}
                {!form ? <>
                    <div className="admin-records-actions">
                        {item.canReview && <button type="button" className="admin-records-button admin-records-primary"
                            disabled={uploadingDocument} onClick={() => setMode('review')}>{item.renewalStatus === 'review_required' ? 'Update review' : 'Start review'}</button>}
                        {item.canRestart && <button type="button" className="admin-records-button admin-records-primary"
                            disabled={uploadingDocument} onClick={() => setMode('restart')}>Start new request</button>}
                        {item.canCancel && <button type="button" className="admin-records-button"
                            disabled={uploadingDocument} onClick={() => setMode('cancel')}>{item.renewalStatus === 'renewal_approved'
                                ? 'Cancel approved renewal' : 'Cancel renewal review'}</button>}
                        {item.canSubmit && <button type="button" className="admin-records-button admin-records-primary"
                            disabled={uploadingDocument} onClick={() => setMode('submit')}>Submit renewal for approval</button>}
                        {item.canComplete && <button type="button" className="admin-records-button admin-records-primary"
                            disabled={uploadingDocument} onClick={() => setMode('complete')}>Complete renewal</button>}
                        <button type="button" className="admin-records-button" disabled={uploadingDocument} onClick={close}>Close</button>
                    </div>
                    {item.renewalStatus === 'review_required' && !item.canSubmit && item.approvalRequestId == null &&
                        <p>Approval requires a configured renewal approver.</p>}
                </> : <form className="subscription-form" onSubmit={submit}>
                    <h3>{mode === 'cancel' && item.renewalStatus === 'renewal_approved' ? 'Cancel approved renewal' : form.title}</h3>
                    {['review', 'restart', 'cancel'].includes(mode) && <ReviewInputs item={item}
                        cancel={mode === 'cancel'} restart={mode === 'restart'} disabled={saving || stale}/>}
                    {mode === 'submit' && <p>The saved quote will be locked until this request is decided or withdrawn.</p>}
                    {mode === 'complete' && <RenewalCompletionFields item={item} disabled={saving || stale}/>}
                    {saveError && <div className="subscription-form-error" role="alert">
                        <p>{expenseText(saveError.message)}</p>
                        {stale && <button type="button" className="admin-records-button" onClick={reload}>Reload renewal</button>}
                    </div>}
                    <div className="admin-records-actions">
                        <button type="submit" className="admin-records-button admin-records-primary" disabled={saving || stale}>
                            {saving ? 'Saving\u2026' : form.button}
                        </button>
                        <button type="button" className="admin-records-button" disabled={saving} onClick={resetMode}>Back to details</button>
                    </div>
                </form>}
            </>}
        </div>
    </dialog>;
}
