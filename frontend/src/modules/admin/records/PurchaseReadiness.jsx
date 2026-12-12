import { CheckCircle2, CircleAlert } from 'lucide-react';
import { useId } from 'react';

const owners = { requester: 'Requester', finance: 'Finance', admin: 'IT Admin' };
const laterItems = new Set(['approval', 'documents', 'invoice']);

// Read-only checklist of saved records a Draft still needs before an authorized purchase can be submitted,
// approved and activated. It changes nothing; complete the items through Edit Draft and the purchase workflow.
// missingOnly lists just the open items, for the purchase submission form.
export function PurchaseReadiness({ readiness, onEditDraft, onOpenDocuments, missingOnly = false, missingSummary,
    collapsible = false, submissionOnly = false, directActivation = false }) {
    const heading = useId();
    if (!readiness?.items?.length || (missingOnly && !readiness.missing)) return null;
    const applicable = submissionOnly ? readiness.items.filter(item => item.stage ? item.stage === 'submission' : !laterItems.has(item.key))
        : readiness.items;
    const missing = applicable.filter(item => !item.done);
    if (missingOnly && !missing.length) return null;
    const documentAction = onOpenDocuments && readiness.items.some(item => item.key === 'documents' && !item.done);
    const shown = missingOnly ? missing : applicable;
    const checklist = <section className="purchase-readiness" aria-labelledby={heading}>
        <h3 id={heading} className={collapsible ? 'admin-sr-only' : undefined}>
            {submissionOnly ? directActivation ? 'Before activating' : 'Before submitting for approval' : missingOnly ? 'Missing information and evidence' : 'Purchase readiness'}
        </h3>
        <p>{submissionOnly && directActivation ? missing.length + ' of ' + applicable.length + ' saved activation requirements are incomplete. '
            + 'Confirm pricing against the actual contract or invoice before activating.'
            : submissionOnly ? missing.length + ' of ' + applicable.length + ' saved submission requirements are incomplete. '
            + 'Approval is an IT Admin decision after submission. Confirm pricing against the actual contract or invoice before submitting.'
            : missingOnly ? missingSummary ?? (readiness.missing + ' of ' + readiness.total + ' saved items are still missing. Purchase details entered below are checked'
                + ' when you submit; Finance evidence and IT Admin configuration must be completed by their owners. Nothing is'
                + ' estimated or approved automatically.')
            : readiness.missing
            ? (collapsible ? '' : readiness.complete + ' of ' + readiness.total + ' items complete. ')
                + 'Purchase verification and applicable approval are required before activation.'
            : 'The saved checklist is complete. Activation still follows the purchase approval workflow.'}</p>
        <ul>
            {shown.map(item => <li key={item.key} data-done={item.done ? 'true' : 'false'}>
                {item.done ? <CheckCircle2 size={16} aria-hidden="true"/> : <CircleAlert size={16} aria-hidden="true"/>}
                <span className="purchase-readiness__label">{item.label}</span>
                <span className="admin-sr-only">{item.done ? 'Complete' : 'Missing'}</span>
                {item.detail && <span className="purchase-readiness__detail">{item.detail}</span>}
                {!item.done && owners[item.owner] && <span className="purchase-readiness__owner">{owners[item.owner]}</span>}
            </li>)}
        </ul>
        {(onEditDraft || documentAction) &&
            <div className="admin-records-actions">
                {onEditDraft && <button type="button" className="admin-records-button" onClick={onEditDraft}>Edit Draft</button>}
                {documentAction &&
                    <button type="button" className="admin-records-button" onClick={onOpenDocuments}>Open Documents</button>}
            </div>}
    </section>;
    return collapsible ? <details className="financial-details-period subscription-detail-disclosure">
        <summary>Purchase readiness &middot; {readiness.complete} of {readiness.total} complete</summary>
        {checklist}
    </details> : checklist;
}
