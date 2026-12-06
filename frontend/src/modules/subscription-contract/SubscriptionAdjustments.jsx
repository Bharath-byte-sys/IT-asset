import { SampleBadge } from '../finance/SampleBadge.jsx';
import { useCallback, useRef, useState } from 'react';
import { contractApi } from '../../api/subscription-contract.api.js';
import { getFinancialDetails } from '../../api/financial.api.js';
import { SubscriptionMoneyInput } from '../admin/records/SubscriptionMoneyInput.jsx';
import { formatSubscriptionMoney, subscriptionBillingLabel } from '../admin/records/subscriptionPresentation.js';
import { ContractResourceStatus, RecordedAt, stringFields, useContractResource } from './ContractResource.jsx';
import { SubscriptionDocumentDisclosure } from './SubscriptionDocuments.jsx';

const pricePattern = '[0-9]{1,12}([.][0-9]{1,2})?';
const models = new Set(['fixed', 'per_seat']);

function adjustmentValues(values) {
    const priceModel = values?.pricingModel;
    return [
        ['Pricing model', priceModel === 'per_seat' ? 'Per seat' : priceModel === 'fixed' ? 'Fixed' : priceModel],
        ['Currency', values?.currency],
        ['Billing cycle', values?.billingCycle ? subscriptionBillingLabel(values.billingCycle) ?? values.billingCycle : null],
        ...(values?.billingMonths != null ? [['Billing months', values.billingMonths]] : []),
        ...(values?.exchangeCurrency || values?.exchangeRate != null
            ? [['Exchange currency', values.exchangeCurrency], ['Exchange rate', values.exchangeRate]] : []),
        ['Quantity', values?.quantity],
        [values?.pricingModel === 'fixed' ? 'Fixed price' : 'Unit price',
            formatSubscriptionMoney(values?.currency, values?.unitPrice, values?.billingCycle, values?.billingMonths) ?? '\u2014'],
        ['Discount', formatSubscriptionMoney(values?.currency, values?.discountAmount) ?? '\u2014'],
        ['Tax rate', values?.taxPercentage != null ? values.taxPercentage + '%' : null],
        ['Tax amount', formatSubscriptionMoney(values?.currency, values?.taxAmount) ?? '\u2014'],
        ['Total', formatSubscriptionMoney(values?.currency, values?.totalAmount, values?.billingCycle, values?.billingMonths) ?? '\u2014'],
        ['Monthly equivalent', formatSubscriptionMoney(values?.currency, values?.monthlyEquivalent, 'monthly') ?? '\u2014'],
    ];
}

function AdjustmentHistory({ items, onOpenEvidence }) {
    if (!items.length) return <p>No financial adjustments recorded.</p>;
    return <div className="contract-stack">
        {items.map(item => <details key={item.id} className="financial-details-period">
            <summary>{item.isSample && <><SampleBadge/> </>}Adjustment #{item.id} · {item.effectiveDate} · {item.status === 'pending_policy' ? 'Pending accounting policy' : item.status}</summary>
            <dl className="admin-records-details">
                <div><dt>Original financial period</dt><dd>
                    {['Financial period #' + item.originalPeriodId, item.originalPeriodFrom && 'from ' + item.originalPeriodFrom].filter(Boolean).join(' · ')}
                </dd></div>
                {Object.hasOwn(item.originalValues ?? {}, 'effectiveTo') && <div><dt>Original period end</dt>
                    <dd>{item.originalValues.effectiveTo ?? 'Open-ended'}</dd></div>}
                <div><dt>Supporting document</dt><dd>{item.documentFilename ? item.documentFilename + ' (#' + item.documentId + ')' : '#' + item.documentId}</dd></div>
                <div><dt>Recorded by</dt><dd>{item.createdByName || (item.createdBy == null ? 'Unavailable' : 'User #' + item.createdBy)}</dd></div>
                <div><dt>Created at</dt><dd><RecordedAt value={item.createdAt}/></dd></div>
                <div><dt>Reason</dt><dd>{item.reason}</dd></div>
            </dl>
            {onOpenEvidence && item.originalPeriodId != null && item.documentId != null &&
                <button className="admin-records-button" type="button"
                    onClick={() => onOpenEvidence({ originalPeriodId: item.originalPeriodId, documentId: item.documentId })}>
                    Open supporting document
                </button>}
            <div className="subscription-form-row contract-value-comparison">
                {[['Original values', item.originalValues], ['Corrected values', item.correctedValues]].map(([title, values]) =>
                    <section key={title}>
                        <h4>{title}</h4>
                        <dl className="admin-records-details">
                            {adjustmentValues(values).map(([label, value]) =>
                                <div key={label}><dt>{label}</dt><dd>{value ?? 'Unavailable'}</dd></div>)}
                        </dl>
                    </section>)}
            </div>
        </details>)}
    </div>;
}

function AdjustmentForm({ subscriptionId, period, handleSessionError, onBusy, onSave, onCancel }) {
    const relation = { documentType: 'financial_adjustment', relatedRecordId: period.id };
    const loadDocuments = useCallback(signal => contractApi.documents(subscriptionId, signal, {
        documentType: 'financial_adjustment', relatedRecordId: period.id,
    }), [subscriptionId, period.id]);
    const documents = useContractResource(loadDocuments, handleSessionError);
    const [selectedDocumentId, selectDocument] = useState('');
    const [saving, setSaving] = useState(false);
    const [documentBusy, setDocumentBusy] = useState(false);
    const [error, setError] = useState('');
    const pending = useRef(false);
    const fixed = period.pricingModel === 'fixed';
    // SAMPLE documents can never support a genuine adjustment.
    const items = (documents.data?.items ?? []).filter(item => !item.isSample);

    async function submit(event) {
        event.preventDefault();
        if (pending.current || documentBusy || !items.some(item => String(item.id) === selectedDocumentId)) return;
        const value = stringFields(event.currentTarget);
        pending.current = true;
        setSaving(true);
        onBusy(true);
        setError('');
        try {
            await contractApi.recordAdjustment(subscriptionId, {
                originalPeriodId: period.id,
                documentId: selectedDocumentId,
                effectiveDate: value('effectiveDate'),
                reason: value('reason'),
                quantity: Number(value('quantity')),
                [fixed ? 'fixedPrice' : 'unitPrice']: value('price'),
                discountAmount: value('discountAmount') || undefined,
                taxPercentage: value('taxPercentage') || undefined,
            });
            onSave();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not record the financial adjustment.');
        } finally {
            pending.current = false;
            setSaving(false);
            onBusy(false);
        }
    }

    return <div className="contract-stack">
        <SubscriptionDocumentDisclosure label="Manage supporting documents" subscriptionId={subscriptionId}
            {...relation} handleSessionError={handleSessionError}
            onBusy={value => { setDocumentBusy(value); onBusy(value); }}
            onUploaded={item => {
                selectDocument(String(item.id));
                documents.refresh();
            }}/>
        <form className="subscription-form" onSubmit={submit}>
            <fieldset className="subscription-form-fields" disabled={saving || documentBusy}>
                <div className="subscription-form-row">
                    <label>Effective date<input type="date" name="effectiveDate" min={period.effectiveFrom ?? undefined} defaultValue={period.effectiveFrom} required/></label>
                    <label>Corrected quantity<input type="number" name="quantity" min="0" max="2147483647" step="1"
                        defaultValue={period.quantity ?? ''} required/></label>
                </div>
                <div className="subscription-form-row">
                    <SubscriptionMoneyInput label={(fixed ? 'Corrected fixed price' : 'Corrected unit price') + ' (' + period.currency + ')'}
                        currency={period.currency} billingCycle={period.billingCycle} billingMonths={period.billingMonths}
                        name="price" pattern={pricePattern}
                        defaultValue={(fixed ? period.fixedPrice ?? period.unitPrice : period.unitPrice) ?? ''} required/>
                    <SubscriptionMoneyInput label="Discount amount" currency={period.currency} name="discountAmount"
                        pattern={pricePattern} defaultValue={period.discountAmount ?? ''}/>
                </div>
                <label>Tax rate (%)<input name="taxPercentage" inputMode="decimal" pattern="[0-9]{1,3}([.][0-9]{1,4})?"
                    maxLength={8} defaultValue={period.taxPercentage ?? ''}/></label>
                <label>Reason<textarea name="reason" rows={3} maxLength={255} required/></label>
                <ContractResourceStatus resource={documents} label="supporting documents"/>
                <label>Supporting document
                    <select required disabled={!items.length} value={selectedDocumentId}
                        onChange={event => selectDocument(event.target.value)}>
                        <option value="">Select a supporting document</option>
                        {items.map(item => <option key={item.id} value={item.id}>{item.originalFilename}</option>)}
                    </select>
                </label>
                {documents.data && !items.length && <p>Upload a supporting document for the selected financial period.</p>}
            </fieldset>
            {error && <p className="subscription-form-error" role="alert">{error}</p>}
            <div className="admin-records-actions">
                <button type="submit" className="admin-records-button admin-records-primary"
                    disabled={saving || documentBusy || documents.loading || !selectedDocumentId}>
                    {saving ? 'Saving\u2026' : 'Save pending adjustment'}
                </button>
                <button type="button" className="admin-records-button" disabled={saving || documentBusy} onClick={onCancel}>Back</button>
            </div>
        </form>
    </div>;
}

function AdjustmentEditor({ subscriptionId, handleSessionError, onBusy, onSave, onCancel }) {
    const load = useCallback(signal => getFinancialDetails({ subscriptionId, signal }), [subscriptionId]);
    const resource = useContractResource(load, handleSessionError);
    const [periodId, setPeriodId] = useState('');
    const [saving, setSaving] = useState(false);
    const periods = (resource.data?.history ?? []).filter(period => models.has(period.pricingModel));
    const period = periods.find(item => String(item.id) === periodId);
    return <div className="contract-stack">
        <h4>Record financial adjustment</h4>
        <p>A correction keeps the original financial period and records proposed corrected values separately.</p>
        <ContractResourceStatus resource={resource} label="financial periods"/>
        {!!periods.length && <div className="subscription-form">
            <label>Original financial period
                <select value={periodId} disabled={saving} onChange={event => setPeriodId(event.target.value)}>
                    <option value="">Select a financial period</option>
                    {periods.map(item => <option key={item.id} value={item.id}>
                        {item.effectiveFrom} · {formatSubscriptionMoney(item.currency, item.totalAmount, item.billingCycle, item.billingMonths) ?? '\u2014'}
                    </option>)}
                </select>
            </label>
        </div>}
        {period ? <AdjustmentForm key={period.id} subscriptionId={subscriptionId} period={period} onSave={onSave}
            handleSessionError={handleSessionError} onBusy={value => { setSaving(value); onBusy(value); }} onCancel={onCancel}/>
            : <div className="admin-records-actions">
                {resource.data && !periods.length && <p>No eligible posted financial periods.</p>}
                <button type="button" className="admin-records-button" onClick={onCancel}>Back</button>
            </div>}
    </div>;
}

export function SubscriptionAdjustments({ subscriptionId, handleSessionError, onBusy, onOpenEvidence }) {
    const load = useCallback(signal => contractApi.adjustments(subscriptionId, signal), [subscriptionId]);
    const resource = useContractResource(load, handleSessionError);
    const [recording, setRecording] = useState(false);
    const [notice, setNotice] = useState('');
    const { data } = resource;

    return <section className="contract-panel" aria-label="Financial adjustments">
        <h3>Financial adjustments</h3>
        <p>{data?.postingBlocker ?? 'Official correction approval and posting are unavailable. Finance must approve the correction policy and posting authority.'}</p>
        <ContractResourceStatus resource={resource} label="financial adjustments"/>
        {notice && <p role="status">{notice}</p>}
        {data && <>
            {data.recordingBlocker && <p>{data.recordingBlocker}</p>}
            {data.actions.record === true && !recording && !data.items.length &&
                <p>Use Record adjustment to select the original period and provide evidence for the proposed correction.</p>}
            {data.actions.record === true && (recording ? <AdjustmentEditor subscriptionId={subscriptionId}
                handleSessionError={handleSessionError} onBusy={onBusy} onCancel={() => setRecording(false)}
                onSave={() => {
                    setRecording(false);
                    setNotice('Financial adjustment recorded pending accounting policy.');
                    resource.refresh();
                }}/> : <button className="admin-records-button admin-records-primary" type="button"
                onClick={() => { setRecording(true); setNotice(''); }}>Record adjustment</button>)}
            <AdjustmentHistory items={data.items} onOpenEvidence={onOpenEvidence}/>
        </>}
    </section>;
}
