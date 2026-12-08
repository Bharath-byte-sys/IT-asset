import { useCallback, useRef, useState } from 'react';
import { contractApi } from '../../api/subscription-contract.api.js';
import { formatSubscriptionMoney, statusLabel } from '../admin/records/subscriptionPresentation.js';
import { ContractActionButtons, ContractResourceStatus, RecordedAt, stringFields, useContractResource } from './ContractResource.jsx';
import { SubscriptionDocumentDisclosure } from './SubscriptionDocuments.jsx';

const payableStatuses = new Set([null, 'unpaid']);
const today = () => new Date().toISOString().slice(0, 10);

function InvoiceFields({ saving }) {
    return <fieldset className="subscription-form-fields" disabled={saving}>
        <label>Invoice number<input name="invoiceNumber" required maxLength={100}/></label>
        <div className="subscription-form-row">
            <label>Invoice date<input name="invoiceDate" type="date" required max={today()}/></label>
            <label>Payment due date<input name="paymentDueDate" type="date"/></label>
        </div>
        <div className="subscription-form-row">
            <label>Currency<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} required/></label>
            <label>Invoice amount<input name="amount" inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                maxLength={15} required/></label>
        </div>
        <label>Payment method<input name="paymentMethod" maxLength={100}/></label>
    </fieldset>;
}

function PaymentFields({ invoice, saving }) {
    return <fieldset className="subscription-form-fields" disabled={saving}>
        <p>Record payment for invoice {invoice.invoiceNumber}.</p>
        <label>Paid on<input name="paidOn" type="date" min={invoice.invoiceDate} max={today()} required/></label>
        <label>Payment reference<input name="paymentReference" maxLength={255} defaultValue={invoice.paymentReference ?? ''} required/></label>
    </fieldset>;
}

export function SubscriptionInvoices({ subscriptionId, handleSessionError, onBusy, onChanged }) {
    const load = useCallback(signal => contractApi.invoices(subscriptionId, signal), [subscriptionId]);
    const resource = useContractResource(load, handleSessionError);
    const [editor, setEditor] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const pending = useRef(false);
    const { data } = resource;
    const payment = editor?.invoice;

    function edit(next) {
        setEditor(next);
        setError('');
        setNotice('');
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current || (payment ? data?.actions?.pay !== true : data?.actions?.record !== true)) return;
        const value = stringFields(event.currentTarget);
        pending.current = true;
        setSaving(true);
        onBusy(true);
        setError('');
        try {
            if (payment) {
                await contractApi.payInvoice(subscriptionId, payment.id, {
                    paidOn: value('paidOn'), paymentReference: value('paymentReference'),
                });
            } else {
                await contractApi.recordInvoice(subscriptionId, {
                    invoiceNumber: value('invoiceNumber'), invoiceDate: value('invoiceDate'),
                    currency: value('currency').toUpperCase(), amount: value('amount'),
                    paymentMethod: value('paymentMethod') || undefined, paymentDueDate: value('paymentDueDate') || undefined,
                });
            }
            edit(null);
            setNotice(payment ? 'Invoice payment recorded.' : 'Invoice recorded.');
            resource.refresh();
            onChanged();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not save the invoice.');
        } finally {
            pending.current = false;
            setSaving(false);
            onBusy(false);
        }
    }

    return <section className="contract-panel" aria-label="Subscription invoices">
        <h3>Subscription invoices</h3>
        <p>{data?.draftEvidence ? 'Record the supplier invoice and attach its original document for purchase verification.'
            : 'Invoice recording and payment status are separate from official monthly expenditure posting.'}</p>
        <ContractResourceStatus resource={resource} label="invoices"/>
        {notice && <p role="status">{notice}</p>}
        {data && <>
            {data.recordingBlocker && <p>{data.recordingBlocker}</p>}
            {data.actions.record === true && !editor && <button className="admin-records-button admin-records-primary" type="button"
                onClick={() => edit({})}>Record invoice</button>}
            {editor && <form className="subscription-form" onSubmit={submit}>
                <h4>{payment ? 'Mark invoice paid' : 'Record invoice'}</h4>
                {payment ? <PaymentFields invoice={payment} saving={saving}/> : <InvoiceFields saving={saving}/>}
                {error && <p className="subscription-form-error" role="alert">{error}</p>}
                <ContractActionButtons saving={saving} submitLabel={payment ? 'Save payment' : 'Save invoice'} onCancel={() => edit(null)}/>
            </form>}
            {data.items.length ? <div className="contract-stack">
                {data.items.map(invoice => <section className="contract-panel" key={invoice.id}
                    aria-label={'Invoice ' + invoice.invoiceNumber}>
                    <h4>{invoice.invoiceNumber}</h4>
                    <dl className="admin-records-details">
                        <div><dt>Invoice date</dt><dd>{invoice.invoiceDate ?? 'Not recorded'}</dd></div>
                        <div><dt>Currency</dt><dd>{invoice.currency ?? 'Not recorded'}</dd></div>
                        <div><dt>Invoice amount</dt><dd>{formatSubscriptionMoney(invoice.currency, invoice.amount) ?? 'Not recorded'}</dd></div>
                        <div><dt>Payment status</dt><dd>{invoice.paymentStatus ? statusLabel(invoice.paymentStatus) : 'Not recorded'}</dd></div>
                        <div><dt>Payment method</dt><dd>{invoice.paymentMethod || 'Not recorded'}</dd></div>
                        <div><dt>Payment due date</dt><dd>{invoice.paymentDueDate ?? 'Not recorded'}</dd></div>
                        {(invoice.paidAt || invoice.paymentReference || invoice.paymentStatus === 'paid') && <>
                            <div><dt>Paid on</dt><dd><RecordedAt value={invoice.paidAt} fallback="Not recorded"/></dd></div>
                            <div><dt>Payment reference</dt><dd>{invoice.paymentReference || 'Not recorded'}</dd></div>
                        </>}
                        <div><dt>Recorded at</dt><dd><RecordedAt value={invoice.createdAt}/></dd></div>
                        <div><dt>Last updated</dt><dd><RecordedAt value={invoice.updatedAt}/></dd></div>
                    </dl>
                    {!editor && data.actions.pay === true && payableStatuses.has(invoice.paymentStatus) &&
                        <button className="admin-records-button" type="button"
                            onClick={() => edit({ invoice })}>Mark invoice paid</button>}
                    <SubscriptionDocumentDisclosure label="Invoice documents" subscriptionId={subscriptionId}
                        documentType="invoice" relatedRecordId={invoice.id} handleSessionError={handleSessionError} onBusy={onBusy}/>
                </section>)}
            </div> : <p>No invoices recorded.{data.actions.record && ' Use Record invoice to enter the supplier invoice before attaching its document.'}</p>}
        </>}
    </section>;
}
