import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { approvalsApi } from '../../api/approvals.api.js';
import { statusLabel } from '../admin/records/subscriptionPresentation.js';
import { approvalActions, approvalDate, approvalMoney, approvalPath, approvalStatuses, approvalText, approvalTypes } from './approval-presentation.js';
import './approvals.css';

export function ApprovalTimeline({ events }) {
    if (!events.length) return <p>No approval history has been recorded.</p>;
    return <ol className="approval-timeline">
        {events.map(event => <li key={event.id}>
            <strong>{approvalActions[event.action] ?? approvalText(event.action)}</strong>
            <p>{approvalText(event.actorName)} · {approvalDate(event.occurredAt)} UTC</p>
            {event.previousStatus && event.newStatus && <p>
                {approvalStatuses[event.previousStatus] ?? event.previousStatus} → {approvalStatuses[event.newStatus] ?? event.newStatus}
            </p>}
            {event.remarks && <p className="approval-remarks">{event.remarks}</p>}
        </li>)}
    </ol>;
}

export function SubscriptionApprovalHistory({ subscriptionId, workspace, handleSessionError }) {
    const heading = useId();
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        void approvalsApi.forSubscription(subscriptionId, controller.signal).then(items => {
            if (!controller.signal.aborted) setResult({ attempt, items });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ attempt, unavailable: [403, 404].includes(error.status), error: error.message });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, subscriptionId]);

    const current = result?.attempt === attempt ? result : null;
    if (current?.unavailable) return null;
    return <section className="approval-history" aria-labelledby={heading}>
        <h3 id={heading}>Approval &amp; History</h3>
        {!current && <p role="status">Loading approval history…</p>}
        {current?.error && <div role="alert" className="subscription-form-error">
            <p>{current.error}</p>
            <button type="button" className="admin-records-button" onClick={() => setAttempt(value => value + 1)}>Retry</button>
        </div>}
        {current?.items?.length === 0 && <p>No approval requests have been recorded.</p>}
        {current?.items?.map(item => <div className="approval-history-request" key={item.id}>
            <div className="approval-history-heading">
                <Link to={approvalPath(workspace, item.id)}>Request #{item.id}</Link>
                <span>{item.amendment ? 'Contract amendment' : approvalTypes[item.requestType]}</span>
                <span className="admin-records-status-badge" data-status={item.status}>{approvalStatuses[item.status]}</span>
            </div>
            <dl className="admin-records-details">
                {item.requestType === 'status_change' ? <>
                    <div><dt>Requested status</dt><dd>{approvalText(statusLabel(item.snapshot?.requestedStatus))}</dd></div>
                    <div><dt>Reason</dt><dd>{approvalText(item.snapshot?.reason)}</dd></div>
                </> : <div><dt>Requested amount</dt><dd>{approvalMoney(item.requestedAmount, item.currency)}</dd></div>}
                <div><dt>Requested by</dt><dd>{approvalText(item.requesterName)}</dd></div>
                <div><dt>Submitted at</dt><dd>{item.submittedAt ? approvalDate(item.submittedAt) + ' UTC' : approvalText(null)}</dd></div>
                {item.decisionActorName && <div><dt>Decision by</dt><dd>{item.decisionActorName}</dd></div>}
                {item.decisionAt && <div><dt>Decision at</dt><dd>{approvalDate(item.decisionAt)} UTC</dd></div>}
                {item.policyRevision != null && <div><dt>Approval policy revision</dt><dd>{item.policyRevision}</dd></div>}
            </dl>
            {item.status === 'pending' && <p>Awaiting a decision from an authorized approver.</p>}
            <ApprovalTimeline events={item.history ?? []}/>
        </div>)}
    </section>;
}
