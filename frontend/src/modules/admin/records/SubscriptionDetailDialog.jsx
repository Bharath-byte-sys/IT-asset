import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { domainsApi, subscriptionApi } from '../../../api/subscription.api.js';
import { costAllocationRoute } from '../../cost-allocation/cost-allocation-route.js';
import { FinancialDetails } from '../../finance/FinancialDetails.jsx';
import { SubscriptionApprovalHistory } from '../../approvals/ApprovalHistory.jsx';
import { SubscriptionSourceEntries } from './SubscriptionSourceEntries.jsx';
import { PurchaseReadiness } from './PurchaseReadiness.jsx';
import { formatBuhLabel } from '../organization/organizationPages.js';
import {
    costCenterLabel, displayedValue, domainValues, formatSubscriptionMoney, monthlyEquivalentCostText, sourceMonthlyEstimateText,
    statusLabel, subscriptionBillingLabel, verifiedMonthlyCostText,
} from './subscriptionPresentation.js';
import { SubscriptionDocuments } from '../../subscription-contract/SubscriptionDocuments.jsx';
import { ContractLifecycle } from '../../subscription-contract/ContractLifecycle.jsx';
import { SubscriptionStatusChange } from '../../subscription-contract/SubscriptionStatusChange.jsx';
import { SubscriptionInvoices } from '../../subscription-contract/SubscriptionInvoices.jsx';
import { SubscriptionAdjustments } from '../../subscription-contract/SubscriptionAdjustments.jsx';

const subscriptionTabs = [['overview', 'Overview'], ['lifecycle', 'Renewals & Lifecycle'], ['financial', 'Financial History'],
    ['invoices', 'Invoices'], ['documents', 'Documents'], ['approval', 'Approval History']];
const domainTabs = [['overview', 'Overview'], ['lifecycle', 'Renewal History'], ['documents', 'Documents']];
const lifecycleStates = new Set(['draft', 'active', 'suspended', 'expired', 'cancelled', 'archived']);
const hiddenReadinessFields = new Set(['owner', 'itManager', 'startDate', 'billingStartDate', 'plan']);

function formatSourceAttribution(attribution) {
    return attribution.replace(/\b(INR|USD) (-?\d+(?:\.\d+)?)(?![\d,]|\.\d)/gu,
        (original, currency, amount) => formatSubscriptionMoney(currency, amount) ?? original);
}

const hasSavedValue = value => value != null && (typeof value !== 'string' || value.trim() !== '');

function OverviewFields({ fields, optional = false }) {
    const visible = optional ? fields.filter(([, value]) => hasSavedValue(value)) : fields;
    return visible.length > 0 && <dl className="admin-records-details subscription-detail-grid">
        {visible.map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd>{hasSavedValue(value) ? value : 'Not set'}</dd>
        </div>)}
    </dl>;
}

function SavedPurchaseInputs({ item, compact = false }) {
    const draft = item.purchaseDraft;
    if (!draft) return null;
    const fixed = draft.pricingModel === 'fixed';
    const price = fixed ? draft.fixedPrice : draft.unitPrice;
    const fields = [
        ['Price source', draft.sourceMode === 'workbook' ? 'Workbook' : draft.sourceMode === 'manual' ? 'Entered price' : null],
        ['Pricing model', draft.pricingModel === 'fixed' ? 'Fixed price' : draft.pricingModel === 'per_seat' ? 'Per seat' : null],
        ['License type', item.purchaseLicenseTypeName ?? (draft.licenseTypeId != null ? 'License type #' + draft.licenseTypeId : null)],
        ['Purchased quantity', item.seatlessPurchase && draft.purchasedQuantity == null ? 'No license seats' : draft.purchasedQuantity],
        ['Purchase currency', draft.currency],
        [fixed ? 'Fixed price' : 'Unit price', formatSubscriptionMoney(draft.currency, price)],
        ['Billing months', draft.billingMonths],
        ['Discount amount', formatSubscriptionMoney(draft.currency, draft.discountAmount)],
        ['Tax rate', draft.taxPercentage != null ? draft.taxPercentage + '%' : null],
        ['Exchange currency', draft.exchangeCurrency],
        ['Recorded exchange rate', draft.exchangeRate],
        ['Effective date', draft.effectiveFrom],
        ['Purchase reason', draft.reason],
    ];
    if (compact && !fields.some(([, value]) => hasSavedValue(value))) return null;
    const content = <>
        <p>{draft.verified === true ? 'Price verification recorded. Approval and posting are tracked separately.'
            : (compact ? 'Unverified purchase price.' : 'Price verification is missing.')
                + ' Check the contract or invoice before submitting the purchase.'}</p>
        {compact ? <OverviewFields fields={fields} optional/> : <dl className="admin-records-details">
            {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? 'Not saved'}</dd></div>)}
        </dl>}
    </>;
    return <details className="financial-details-period">
        <summary>Saved purchase inputs</summary>
        {content}
    </details>;
}

function CompactSubscriptionOverview({
    item, readiness, onEditDraft, onOpenDocuments, ledgerPath,
}) {
    const organization = item.scopeType === 'organization' ? [['Organization', 'Organization-wide']] : [
        ['BUH', item.buhId != null ? formatBuhLabel({ id: item.buhId, code: item.buhCode, headName: item.buhHeadName }) : null],
        ['Division', item.divisionName],
        ['Department', item.departmentName],
    ];
    const monthly = monthlyEquivalentCostText(item);
    const billed = formatSubscriptionMoney(item.cost?.currency, item.cost?.totalAmount, item.billingCycle, item.cost?.billingMonths);
    const contractCost = billed && (item.costStatus === 'sample' || item.isDemo || item.isDemoLicense) ? billed + ' \u00b7 Sample' : billed;
    const oneTime = item.costStatus === 'one_time' || item.billingCycle === 'one_time';
    const overview = [
        ['Subscription ID', item.id], ['Status', statusLabel(item.status)],
        ['Vendor Name', item.vendorName], ['Product Name', item.productName],
        ...organization,
        ['Billing Cycle', subscriptionBillingLabel(item.billingCycle)], ['Next Renewal Date', item.renewalDate],
        oneTime ? ['Contract cost', contractCost] : ['Monthly equivalent cost', monthly],
    ];
    const metadata = [
        ['License type', item.licenseTypeName ?? item.purchaseLicenseTypeName ?? (item.seatlessPurchase ? 'No license seats' : null)],
        ['Purchased Seats', item.purchasedSeats],
        ['Allocated Seats', item.allocatedSeats],
        ['Available Seats', item.availableSeats],
        ['Finance Terms', item.expenseClassification],
        ['Cost Center', item.costCenterId != null ? costCenterLabel({
            id: item.costCenterId, costCenterCode: item.costCenterCode,
            costCenterName: item.costCenterName, status: item.costCenterStatus, archived: item.costCenterArchived,
        }) : null],
        ['Contract cost', !oneTime && contractCost !== monthly ? contractCost : null],
        ['Unverified source monthly amount', formatSubscriptionMoney(item.sourceCost?.currency, item.sourceCost?.monthlyAmount, 'monthly')],
        ['Unverified equivalent reference', formatSubscriptionMoney(item.sourceMonthlyEstimate?.equivalentCurrency
            ?? item.sourceCost?.equivalentCurrency, item.sourceMonthlyEstimate?.equivalentAmount ?? item.sourceCost?.equivalentAmount, 'monthly')],
        ['Unverified source cost attribution', item.sourceCostAttribution ? formatSourceAttribution(item.sourceCostAttribution) : null],
        ['Record type', { domain_tracking: 'Provisional domain tracking', website_tracking: 'Provisional website tracking' }[item.sourceRecordType]],
        ['Original Domain ID', item.sourceIdentifier],
        ['Source scope', item.sourceScope],
        ['Created by', item.createdByName ?? (item.createdBy != null ? 'User #' + item.createdBy : null)],
        ['Created date', item.createdAt],
    ];
    const sourceEntries = item.sourceEntries ?? [];
    return <>
        <OverviewFields fields={[...overview, ...metadata.filter(([, value]) => hasSavedValue(value))]}/>
        <div className="admin-records-actions">
            {onEditDraft && <button type="button" className="admin-records-button" onClick={() => onEditDraft(item)}>Edit Draft</button>}
            <Link className="admin-records-button" to={ledgerPath}>Open Cost Allocation</Link>
        </div>
        <PurchaseReadiness readiness={readiness} onOpenDocuments={onOpenDocuments} collapsible/>
        <SavedPurchaseInputs item={item} compact/>
        {sourceEntries.length > 0 && <details className="financial-details-period subscription-detail-disclosure">
            <summary>Source entries ({sourceEntries.length})</summary>
            <SubscriptionSourceEntries entries={sourceEntries} scrollable hideHeading/>
        </details>}
    </>;
}

function ViewDisclosure({ label, disabled, children }) {
    const [visited, setVisited] = useState(false);
    return <details className="financial-details-period subscription-detail-disclosure" inert={disabled}
        onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
        <summary>{label}</summary>
        {visited && children}
    </details>;
}

function monthlyCostExplanation(item) {
    if (item.verifiedMonthlyCost) return null;
    if (item.verifiedDomainPurchase) return 'Verified purchase. Official costs are handled through Finance.';
    if (item.domainId != null && item.status === 'draft') return 'Verify the supplier invoice through Opening Purchase.';
    if (item.purchaseApprovalStatus === 'approved') return 'Purchase approved. Verify & Activate is available to authorized staff.';
    if (item.costStatus === 'one_time' || item.billingCycle === 'one_time') return 'This purchase has a one-time cost.';
    if (item.status === 'draft') return 'Verify and confirm the purchase to record a priced period.';
    if (item.status === 'pending_approval') return 'The purchase is awaiting a decision.';
    return 'Review the saved price and effective dates in Financial Details.';
}

export function SubscriptionDetailDialog({ record, columns, domain = false, onClose, onEditDraft,
    onLifecycleChanged, handleSessionError, workspace }) {
    const dialog = useRef(null);
    const titleId = useId();
    const tabRefs = useRef({});
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [tab, setTab] = useState('overview');
    const [documentContext, setDocumentContext] = useState(null);
    const [financeRevision, setFinanceRevision] = useState(0);
    const [busySection, setBusySection] = useState(null);
    const busy = busySection !== null;
    const { id } = record;
    const details = result?.id === id && (result?.attempt === attempt || result?.item) ? result : null;
    const item = details?.item;
    const readiness = item?.purchaseReadiness;
    const viewReadiness = readiness && {
        ...readiness,
        items: domain ? readiness.items : readiness.items?.filter(({ key }) => !hiddenReadinessFields.has(key)),
    };
    const load = domain ? domainsApi.getSubscription : subscriptionApi.getSubscription;

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void load(id, controller.signal).then(({ item, actions }) => {
            if (!controller.signal.aborted) setResult({ id, attempt, item, actions });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ id, attempt, error: error.message || 'Could not load the subscription.' });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, id, load]);

    const values = domain && item ? [...domainValues(item), statusLabel(item.status)] : null;
    const editDraft = !busy && item?.status === 'draft' && details?.actions?.edit === true ? onEditDraft : null;
    const titleRecord = item ?? record;
    const name = domain ? titleRecord.domainName ?? titleRecord.subscriptionName : titleRecord.subscriptionName;
    const sourceEntries = item?.sourceEntries ?? [];
    const withEntries = Boolean((item ?? record).sourceEntries?.length);
    const visibleTabs = domain ? domainTabs : subscriptionTabs;
    const showTabs = Boolean(item);
    const costExplanation = item ? monthlyCostExplanation(item) : null;
    const workspacePath = '/dashboard/' + (workspace === 'manager' ? 'it-manager' : 'admin');
    const ledgerPath = workspacePath + '/' + costAllocationRoute.segment + '?subscriptionId=' + encodeURIComponent(id);
    const renewalPath = workspacePath + '/subscriptions/renewals?q=' + encodeURIComponent(titleRecord.subscriptionName ?? name ?? '');

    function moveTab(event, key) {
        const index = visibleTabs.findIndex(([value]) => value === key);
        const offsets = { ArrowLeft: -1, ArrowRight: 1 };
        let next;
        if (Object.hasOwn(offsets, event.key)) {
            next = (index + offsets[event.key] + visibleTabs.length) % visibleTabs.length;
        } else if (event.key === 'Home' || event.key === 'End') {
            next = event.key === 'Home' ? 0 : visibleTabs.length - 1;
        } else return;
        event.preventDefault();
        const target = visibleTabs[next][0];
        setTab(target);
        tabRefs.current[target]?.focus();
    }

    function openDocuments(context = null) {
        if (busy) return;
        setDocumentContext(context);
        setTab('documents');
        tabRefs.current.documents?.focus();
    }

    function showPeriodDocuments(periodId) {
        openDocuments({ documentType: 'price_revision', relatedRecordId: periodId });
    }

    function showAdjustmentEvidence({ originalPeriodId, documentId }) {
        openDocuments({ documentType: 'financial_adjustment', relatedRecordId: originalPeriodId, documentId });
    }

    const financialDetails = <FinancialDetails key={financeRevision} subscriptionCurrency hideSubscriptionFields
        subscriptionId={id} handleSessionError={handleSessionError} subscriptionStatus={item?.status}
        onOpenPeriodDocuments={showPeriodDocuments}/>;
    const invoices = <SubscriptionInvoices subscriptionId={id} handleSessionError={handleSessionError}
        onBusy={value => setBusySection(value ? 'invoices' : null)}
        onChanged={() => setFinanceRevision(value => value + 1)}/>;
    const adjustments = <SubscriptionAdjustments subscriptionId={id} handleSessionError={handleSessionError}
        onBusy={value => setBusySection(value ? 'adjustments' : null)} onOpenEvidence={showAdjustmentEvidence}/>;
    const approvalHistory = <SubscriptionApprovalHistory subscriptionId={id} workspace={workspace}
        handleSessionError={handleSessionError}/>;

    return <dialog ref={dialog} className={'admin-records-dialog subscription-detail-dialog' + (withEntries ? ' subscription-detail-with-entries' : '')
        + (domain ? '' : ' subscription-detail-compact')}
        aria-labelledby={titleId} aria-busy={!details || busy || undefined}
        onCancel={event => {
            if (event.target !== event.currentTarget) return;
            event.preventDefault();
            if (!busy) onClose();
        }}>
        <div className="admin-records-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close details"
                disabled={busy} onClick={onClose}><X size={20} aria-hidden="true"/></button>
            <h2 id={titleId}>{name}</h2>
            {!details && <p role="status">Loading subscription details&hellip;</p>}
            {details?.error && <div className="subscription-form-error" role="alert">
                <p>{details.error}</p>
                <button type="button" className="admin-records-button" onClick={() => setAttempt(value => value + 1)}>Retry</button>
            </div>}
            {showTabs && <div className="contract-tabs" role="tablist" aria-label={domain ? 'Domain details' : 'Subscription details'}>
                {visibleTabs.map(([key, label]) => <button key={key} role="tab" type="button"
                    className="admin-records-button" id={titleId + '-' + key}
                    aria-controls={titleId + '-panel-' + key} aria-selected={key === tab}
                    ref={element => { tabRefs.current[key] = element; }}
                    disabled={busy} tabIndex={key === tab ? 0 : -1}
                    onKeyDown={event => moveTab(event, key)} onClick={() => setTab(key)}>{label}</button>)}
            </div>}
            {item && <div className="contract-stack" hidden={tab !== 'overview'}
                role="tabpanel" id={titleId + '-panel-overview'} aria-labelledby={titleId + '-overview'}>
              {!domain ? <CompactSubscriptionOverview item={item} readiness={viewReadiness} onEditDraft={editDraft}
                  onOpenDocuments={() => openDocuments()} ledgerPath={ledgerPath}/> : <>
              <dl className="admin-records-details">
                {values.map((value, index) => index !== 1 && <div key={columns[index]}>
                    <dt>{columns[index]}</dt><dd>{displayedValue(value)}</dd>
                </div>)}
                {Object.hasOwn(item, 'costStatus') && <>
                    <div><dt>Verified Monthly Cost</dt><dd>{verifiedMonthlyCostText(item)}
                        {costExplanation && <small className="financial-details-note"> {costExplanation}</small>}
                    </dd></div>
                    <div><dt>Source Monthly Estimate</dt><dd>{sourceMonthlyEstimateText(item)}
                        {item.costStatus === 'ambiguous' && <small className="financial-details-note">
                            Check the imported amounts, currency and billing cycle against the purchase evidence.
                        </small>}
                    </dd></div>
                </>}
                {item.sourceCostAttribution && <div>
                    <dt>Source cost attribution</dt><dd>{formatSourceAttribution(item.sourceCostAttribution)}</dd>
                </div>}
                {['domain_tracking', 'website_tracking'].includes(item.sourceRecordType) && <div>
                    <dt>Record type</dt><dd>{item.sourceRecordType === 'domain_tracking'
                        ? 'Provisional domain tracking' : 'Provisional website tracking'}</dd>
                </div>}
                {item.sourceIdentifier && <div>
                    <dt>Original Domain ID</dt><dd>{item.sourceIdentifier}</dd>
                </div>}
                {item.sourceScope && <div>
                    <dt>Source scope</dt><dd>{item.sourceScope}</dd>
                </div>}
              </dl>
              <dl className="admin-records-details">
                {[
                    ['Product', item.productName],
                    ['Created by', item.createdByName ?? (item.createdBy != null ? 'User #' + item.createdBy : null)],
                    ['Created date', item.createdAt],
                ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}
              </dl>
              <PurchaseReadiness readiness={viewReadiness} onEditDraft={editDraft ? () => editDraft(item) : undefined}
                  onOpenDocuments={() => openDocuments()}/>
              <SavedPurchaseInputs item={item}/>
              <div className="admin-records-actions">
                  <Link className="admin-records-button" to={ledgerPath}>Open Cost Allocation</Link>
              </div>
              {sourceEntries.length > 0 && <SubscriptionSourceEntries entries={sourceEntries} scrollable/>}
              <div inert={busy}>{financialDetails}</div>
              <ViewDisclosure label="Invoices" disabled={busy && busySection !== 'invoices'}>{invoices}</ViewDisclosure>
              <ViewDisclosure label="Financial adjustments" disabled={busy && busySection !== 'adjustments'}>{adjustments}</ViewDisclosure>
              </>}
            </div>}
            {showTabs && visibleTabs.filter(([key]) => key !== 'overview').map(([key]) => (
                <div key={key} role="tabpanel" id={titleId + '-panel-' + key} aria-labelledby={titleId + '-' + key}
                    hidden={tab !== key}>
                    {tab === key && key === 'lifecycle' && <div className="contract-stack">
                        <div className="admin-records-actions" inert={busy}>
                            <Link className="admin-records-button" to={renewalPath}>Open renewal history</Link>
                        </div>
                        {lifecycleStates.has(item.status) && <ContractLifecycle subscriptionId={id} domain={domain}
                            subscriptionName={name} handleSessionError={handleSessionError}
                            onBusy={value => setBusySection(value ? 'lifecycle' : null)}
                            onChanged={status => {
                                setResult(current => ({ ...current, item: { ...current.item, status } }));
                                setFinanceRevision(value => value + 1);
                                onLifecycleChanged?.();
                            }}/>}
                        {!domain && workspace === 'manager' && ['draft', 'active', 'suspended', 'cancelled'].includes(item.status) &&
                            <SubscriptionStatusChange subscriptionId={id} handleSessionError={handleSessionError}
                                disabled={busy && busySection !== 'status-change'}
                                onBusy={value => setBusySection(value ? 'status-change' : null)}/>}
                        {domain && <div inert={busy}>{approvalHistory}</div>}
                    </div>}
                    {tab === key && key === 'financial' && <div className="contract-stack">
                        <div inert={busy}>{financialDetails}</div>
                        {adjustments}
                    </div>}
                    {tab === key && key === 'approval' && approvalHistory}
                    {tab === key && key === 'documents' && <div className="contract-stack">
                        {documentContext && <div className="admin-records-actions">
                            <p>{documentContext.documentType === 'financial_adjustment' ? 'Financial adjustment evidence'
                                : 'Price revision documents'} for financial period #{documentContext.relatedRecordId}</p>
                            <button className="admin-records-button" type="button" disabled={busy}
                                onClick={() => setDocumentContext(null)}>All documents</button>
                        </div>}
                        <SubscriptionDocuments key={documentContext
                            ? [documentContext.documentType, documentContext.relatedRecordId, documentContext.documentId].join('/') : 'all'}
                            subscriptionId={id} {...documentContext} handleSessionError={handleSessionError}
                            onBusy={value => setBusySection(value ? 'documents' : null)}
                            onUploaded={() => setAttempt(value => value + 1)}/>
                    </div>}
                    {tab === key && key === 'invoices' && invoices}
                </div>
            ))}
            <button className="admin-records-button" type="button" disabled={busy} onClick={onClose}>Close</button>
        </div>
    </dialog>;
}
