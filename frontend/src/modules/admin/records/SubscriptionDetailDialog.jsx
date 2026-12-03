import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { domainsApi, subscriptionApi } from '../../../api/subscription.api.js';
import { FinancialDetails } from '../../finance/FinancialDetails.jsx';
import { SubscriptionApprovalHistory } from '../../approvals/ApprovalHistory.jsx';
import { SubscriptionSourceEntries } from './SubscriptionSourceEntries.jsx';
import { costCenterLabel, displayedValue, domainValues, formatSubscriptionMoney, statusLabel, subscriptionValues } from './subscriptionPresentation.js';
import { SubscriptionDocuments } from '../../subscription-contract/SubscriptionDocuments.jsx';
import { ContractLifecycle } from '../../subscription-contract/ContractLifecycle.jsx';
import { SubscriptionInvoices } from '../../subscription-contract/SubscriptionInvoices.jsx';
import { SubscriptionAdjustments } from '../../subscription-contract/SubscriptionAdjustments.jsx';

const tabs = [['overview', 'Overview'], ['lifecycle', 'Lifecycle'], ['documents', 'Documents'],
    ['invoices', 'Invoices'], ['adjustments', 'Adjustments']];
const domainTabs = [['overview', 'Overview'], ['lifecycle', 'Lifecycle'], ['financial', 'Financial History'],
    ['invoices', 'Invoices'], ['documents', 'Documents'], ['approval', 'Approval History']];
const lifecycleStates = new Set(['draft', 'active', 'suspended', 'expired', 'cancelled', 'archived']);

function formatSourceAttribution(attribution) {
    return attribution.replace(/\b(INR|USD) (-?\d+(?:\.\d+)?)(?![\d,]|\.\d)/gu,
        (original, currency, amount) => formatSubscriptionMoney(currency, amount) ?? original);
}

export function SubscriptionDetailDialog({ record, columns, domain = false, onClose, onLifecycleChanged, handleSessionError, workspace }) {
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
    const details = result?.attempt === attempt ? result : null;
    const item = details?.item;
    const load = domain ? domainsApi.getSubscription : subscriptionApi.getSubscription;

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void load(id, controller.signal).then(({ item }) => {
            if (!controller.signal.aborted) setResult({ attempt, item });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ attempt, error: error.message || 'Could not load the subscription.' });
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, id, load]);

    const valueFor = domain ? domainValues : subscriptionValues;
    const values = item ? [...valueFor(item), statusLabel(item.status)] : null;
    const titleRecord = item ?? record;
    const name = domain ? titleRecord.domainName ?? titleRecord.subscriptionName : titleRecord.subscriptionName;
    const sourceEntries = item?.sourceEntries ?? [];
    const withEntries = Boolean((item ?? record).sourceEntries?.length);
    const visibleTabs = (domain ? domainTabs : tabs).filter(([key]) => key !== 'lifecycle' || lifecycleStates.has(item?.status));
    const selectedTab = visibleTabs.some(([key]) => key === tab) ? tab : 'overview';
    const showTabs = Boolean(item);
    const showOverview = !showTabs || selectedTab === 'overview';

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

    function showPeriodDocuments(periodId) {
        setDocumentContext({ documentType: 'price_revision', relatedRecordId: periodId });
        setTab('documents');
        tabRefs.current.documents?.focus();
    }

    return <dialog ref={dialog} className={'admin-records-dialog subscription-detail-dialog' + (withEntries ? ' subscription-detail-with-entries' : '')}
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
            {values && <div className="contract-stack" hidden={!showOverview} {...(showTabs && {
                role: 'tabpanel', id: titleId + '-panel-overview', 'aria-labelledby': titleId + '-overview',
            })}>
              <dl className="admin-records-details">
                {values.map((value, index) => index !== 1 && <div key={columns[index]}>
                    <dt>{columns[index]}</dt><dd>{displayedValue(value)}</dd>
                </div>)}
                {!domain && item.costCenterId != null && <div>
                    <dt>Cost Center</dt><dd>{costCenterLabel({
                        id: item.costCenterId, costCenterCode: item.costCenterCode,
                        costCenterName: item.costCenterName, status: item.costCenterStatus, archived: item.costCenterArchived,
                    })}</dd>
                </div>}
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
              {!domain && <dl className="admin-records-details">
                {[
                    ['Subscription description', item.description],
                    ['Subscription reference ID', item.subscriptionReferenceId],
                    ['External vendor account ID', item.externalVendorAccountId],
                    ['Responsible IT manager', item.responsibleManagerName],
                    ['License type', item.licenseTypeName],
                    ['Billing start date', item.billingStartDate],
                    ['Subscription start date', item.startDate],
                    ['Subscription end date', item.endDate],
                    ['Auto renewal', item.autoRenewal == null ? null : item.autoRenewal ? 'Yes' : 'No'],
                    ['Renewal notice period (days)', item.renewalNoticeDays],
                    ['Maximum allowed users', item.maximumAllowedUsers],
                    ['Purchase order number', item.purchaseOrderNumber],
                    ['Vendor portal URL', item.vendorPortalUrl],
                    ['Internal notes', item.internalNotes],
                    ['Created by', item.createdByName],
                    ['Created date', item.createdAt],
                ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}
              </dl>}
              {!domain && <FinancialDetails key={financeRevision} subscriptionCurrency subscriptionId={id} handleSessionError={handleSessionError}
                  onOpenPeriodDocuments={showPeriodDocuments}/>}
              {!domain && <SubscriptionApprovalHistory subscriptionId={id} workspace={workspace} handleSessionError={handleSessionError}/>}
              {sourceEntries.length > 0 && <SubscriptionSourceEntries entries={sourceEntries} scrollable/>}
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
                        subscriptionId={id} handleSessionError={handleSessionError} onOpenPeriodDocuments={showPeriodDocuments}/>}
                    {selectedTab === key && key === 'approval' && <SubscriptionApprovalHistory subscriptionId={id}
                        workspace={workspace} handleSessionError={handleSessionError}/>}
                    {selectedTab === key && key === 'documents' && <div className="contract-stack">
                        {documentContext && <div className="admin-records-actions">
                            <p>Price revision documents for financial period #{documentContext.relatedRecordId}</p>
                            <button className="admin-records-button" type="button" disabled={busy}
                                onClick={() => setDocumentContext(null)}>All documents</button>
                        </div>}
                        <SubscriptionDocuments key={documentContext?.relatedRecordId ?? 'all'} subscriptionId={id}
                            {...documentContext} handleSessionError={handleSessionError} onBusy={setBusy}/>
                    </div>}
                    {selectedTab === key && key === 'invoices' && <SubscriptionInvoices subscriptionId={id}
                        handleSessionError={handleSessionError} onBusy={setBusy}
                        onChanged={() => setFinanceRevision(value => value + 1)}/>}
                    {selectedTab === key && key === 'adjustments' && <SubscriptionAdjustments subscriptionId={id}
                        handleSessionError={handleSessionError} onBusy={setBusy}/>}
                </div>
            ))}
            <button className="admin-records-button" type="button" disabled={busy} onClick={onClose}>Close</button>
        </div>
    </dialog>;
}
