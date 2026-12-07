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
import { SubscriptionInvoices } from '../../subscription-contract/SubscriptionInvoices.jsx';
import { SubscriptionAdjustments } from '../../subscription-contract/SubscriptionAdjustments.jsx';

const tabs = [['overview', 'Overview'], ['lifecycle', 'Lifecycle'], ['documents', 'Documents'],
    ['invoices', 'Invoices'], ['adjustments', 'Adjustments']];
const domainTabs = [['overview', 'Overview'], ['lifecycle', 'Lifecycle'], ['financial', 'Financial History'],
    ['invoices', 'Invoices'], ['documents', 'Documents'], ['adjustments', 'Adjustments'], ['approval', 'Approval History']];
const lifecycleStates = new Set(['draft', 'active', 'suspended', 'expired', 'cancelled', 'archived']);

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
    return compact ? <section className="contract-stack" aria-label="Saved purchase inputs">
        <h3>Saved purchase inputs</h3>
        {content}
    </section> : <details className="financial-details-period">
        <summary>Saved purchase inputs</summary>
        {content}
    </details>;
}

function CompactSubscriptionOverview({
    item, onEditDraft, onOpenDocuments, onOpenPeriodDocuments, ledgerPath, financeRevision, handleSessionError, workspace,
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
        ['Subscription Owner', item.ownerName], ['Responsible IT manager', item.responsibleManagerName],
        ...organization,
        ['Plan', item.planName], ['Billing Cycle', subscriptionBillingLabel(item.billingCycle)],
        ['Billing start date', item.billingStartDate], ['Subscription start date', item.startDate],
        ['Subscription end date', item.endDate], ['Next Renewal Date', item.renewalDate],
        oneTime ? ['Contract cost', contractCost] : ['Monthly equivalent cost', monthly],
    ];
    const additional = [
        ['Product category', item.productCategoryName],
        ['Subscription description', item.description],
        ['Subscription reference ID', item.subscriptionReferenceId],
        ['External vendor account ID', item.externalVendorAccountId],
        ['License type', item.licenseTypeName ?? item.purchaseLicenseTypeName ?? (item.seatlessPurchase ? 'No license seats' : null)],
        ['Purchased Seats', item.purchasedSeats],
        ['Allocated Seats', item.allocatedSeats],
        ['Available Seats', item.availableSeats],
        ['Maximum allowed users', item.maximumAllowedUsers],
        ['Auto renewal', item.autoRenewal == null ? null : item.autoRenewal ? 'Yes' : 'No'],
        ['Renewal notice period (days)', item.renewalNoticeDays],
        ['Purchase order number', item.purchaseOrderNumber],
        ['Vendor portal URL', item.vendorPortalUrl],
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
        ['Internal notes', item.internalNotes],
        ['Created by', item.createdByName ?? (item.createdBy != null ? 'User #' + item.createdBy : null)],
        ['Created date', item.createdAt],
    ];
    const sourceEntries = item.sourceEntries ?? [];
    return <>
        <OverviewFields fields={overview}/>
        <div className="admin-records-actions">
            {onEditDraft && <button type="button" className="admin-records-button" onClick={() => onEditDraft(item)}>Edit Draft</button>}
            <Link className="admin-records-button" to={ledgerPath}>Open Cost Allocation</Link>
        </div>
        <PurchaseReadiness readiness={item.purchaseReadiness} onOpenDocuments={onOpenDocuments} collapsible/>
        <details className="financial-details-period subscription-detail-disclosure">
            <summary>Additional Details</summary>
            <div className="contract-stack">
                <OverviewFields fields={additional} optional/>
                <SavedPurchaseInputs item={item} compact/>
                <FinancialDetails key={financeRevision} subscriptionCurrency subscriptionId={item.id}
                    handleSessionError={handleSessionError} subscriptionStatus={item.status} onOpenPeriodDocuments={onOpenPeriodDocuments}/>
                <SubscriptionApprovalHistory subscriptionId={item.id} workspace={workspace} handleSessionError={handleSessionError}/>
            </div>
        </details>
        {sourceEntries.length > 0 && <details className="financial-details-period subscription-detail-disclosure">
            <summary>Source entries ({sourceEntries.length})</summary>
            <SubscriptionSourceEntries entries={sourceEntries} scrollable hideHeading/>
        </details>}
    </>;
}

function monthlyCostExplanation(item) {
    if (item.verifiedMonthlyCost) return null;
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
    const [busy, setBusy] = useState(false);
    const { id } = record;
    const details = result?.id === id && (result?.attempt === attempt || result?.item) ? result : null;
    const item = details?.item;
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
    const editDraft = item?.status === 'draft' && details?.actions?.edit === true ? onEditDraft : null;
    const titleRecord = item ?? record;
    const name = domain ? titleRecord.domainName ?? titleRecord.subscriptionName : titleRecord.subscriptionName;
    const sourceEntries = item?.sourceEntries ?? [];
    const withEntries = Boolean((item ?? record).sourceEntries?.length);
    const visibleTabs = (domain ? domainTabs : tabs).filter(([key]) => key !== 'lifecycle' || lifecycleStates.has(item?.status));
    const selectedTab = visibleTabs.some(([key]) => key === tab) ? tab : 'overview';
    const showTabs = Boolean(item);
    const showOverview = !showTabs || selectedTab === 'overview';
    const costExplanation = item ? monthlyCostExplanation(item) : null;
    const ledgerPath = '/dashboard/' + (workspace === 'manager' ? 'it-manager' : 'admin')
        + '/' + costAllocationRoute.segment + '?subscriptionId=' + encodeURIComponent(id);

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
            {showTabs && <div className="contract-tabs" role="tablist" aria-label="Subscription details">
                {visibleTabs.map(([key, label]) => <button key={key} role="tab" type="button"
                    className="admin-records-button" id={titleId + '-' + key}
                    aria-controls={titleId + '-panel-' + key} aria-selected={key === selectedTab}
                    ref={element => { tabRefs.current[key] = element; }}
                    disabled={busy} tabIndex={key === selectedTab ? 0 : -1}
                    onKeyDown={event => moveTab(event, key)} onClick={() => setTab(key)}>{label}</button>)}
            </div>}
            {item && <div className="contract-stack" hidden={!showOverview}
                role="tabpanel" id={titleId + '-panel-overview'} aria-labelledby={titleId + '-overview'}>
              {!domain ? <CompactSubscriptionOverview item={item} onEditDraft={editDraft} onOpenDocuments={() => openDocuments()}
                  onOpenPeriodDocuments={showPeriodDocuments} ledgerPath={ledgerPath} financeRevision={financeRevision}
                  handleSessionError={handleSessionError} workspace={workspace}/> : <>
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
                    ['Product', item.productName], ['Plan name', item.planName], ['Subscription owner', item.ownerName],
                    ...(item.productCategoryName ? [['Product category', item.productCategoryName]] : []),
                    ['Subscription description', item.description],
                    ['Subscription reference ID', item.subscriptionReferenceId],
                    ['External vendor account ID', item.externalVendorAccountId],
                    ['Responsible IT manager', item.responsibleManagerName],
                    ['Billing start date', item.billingStartDate],
                    ['Subscription start date', item.startDate],
                    ['Subscription end date', item.endDate],
                    ['Auto renewal', item.autoRenewal == null ? null : item.autoRenewal ? 'Yes' : 'No'],
                    ['Renewal notice period (days)', item.renewalNoticeDays],
                    ['Maximum allowed users', item.maximumAllowedUsers],
                    ['Purchase order number', item.purchaseOrderNumber],
                    ['Vendor portal URL', item.vendorPortalUrl],
                    ...(Object.hasOwn(item, 'internalNotes') ? [['Internal notes', item.internalNotes]] : []),
                    ['Created by', item.createdByName ?? (item.createdBy != null ? 'User #' + item.createdBy : null)],
                    ['Created date', item.createdAt],
                ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}
              </dl>
              {item?.purchaseReadiness && <PurchaseReadiness readiness={item.purchaseReadiness}
                  onEditDraft={editDraft ? () => editDraft(item) : undefined}
                  onOpenDocuments={() => openDocuments()}/>}
              <SavedPurchaseInputs item={item}/>
              <div className="admin-records-actions">
                  <Link className="admin-records-button" to={ledgerPath}>Open Cost Allocation</Link>
              </div>
              {sourceEntries.length > 0 && <SubscriptionSourceEntries entries={sourceEntries} scrollable/>}
              </>}
            </div>}
            {showTabs && visibleTabs.filter(([key]) => key !== 'overview').map(([key]) => (
                <div key={key} role="tabpanel" id={titleId + '-panel-' + key} aria-labelledby={titleId + '-' + key}
                    hidden={selectedTab !== key}>
                    {selectedTab === key && key === 'lifecycle' && <ContractLifecycle subscriptionId={id} domain={domain}
                        subscriptionName={name} handleSessionError={handleSessionError} onBusy={setBusy}
                        onChanged={status => {
                            setResult(current => ({ ...current, item: { ...current.item, status } }));
                            setFinanceRevision(value => value + 1);
                            onLifecycleChanged?.();
                        }}/>}
                    {selectedTab === key && key === 'financial' && <FinancialDetails key={financeRevision} subscriptionCurrency
                        subscriptionId={id} handleSessionError={handleSessionError} subscriptionStatus={item.status}
                        onOpenPeriodDocuments={showPeriodDocuments}/>}
                    {selectedTab === key && key === 'approval' && <SubscriptionApprovalHistory subscriptionId={id}
                        workspace={workspace} handleSessionError={handleSessionError}/>}
                    {selectedTab === key && key === 'documents' && <div className="contract-stack">
                        {documentContext && <div className="admin-records-actions">
                            <p>{documentContext.documentType === 'financial_adjustment' ? 'Financial adjustment evidence'
                                : 'Price revision documents'} for financial period #{documentContext.relatedRecordId}</p>
                            <button className="admin-records-button" type="button" disabled={busy}
                                onClick={() => setDocumentContext(null)}>All documents</button>
                        </div>}
                        <SubscriptionDocuments key={documentContext
                            ? [documentContext.documentType, documentContext.relatedRecordId, documentContext.documentId].join('/') : 'all'}
                            subscriptionId={id} {...documentContext} handleSessionError={handleSessionError} onBusy={setBusy}
                            onUploaded={() => setAttempt(value => value + 1)}/>
                    </div>}
                    {selectedTab === key && key === 'invoices' && <SubscriptionInvoices subscriptionId={id}
                        handleSessionError={handleSessionError} onBusy={setBusy}
                        onChanged={() => setFinanceRevision(value => value + 1)}/>}
                    {selectedTab === key && key === 'adjustments' && <SubscriptionAdjustments subscriptionId={id}
                        handleSessionError={handleSessionError} onBusy={setBusy} onOpenEvidence={showAdjustmentEvidence}/>}
                </div>
            ))}
            <button className="admin-records-button" type="button" disabled={busy} onClick={onClose}>Close</button>
        </div>
    </dialog>;
}
