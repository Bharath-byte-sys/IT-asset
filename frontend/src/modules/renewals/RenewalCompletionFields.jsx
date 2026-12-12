import { useState } from 'react';
import { subscriptionCycles } from '../admin/records/subscriptionPresentation.js';
import { BillingMonthsField, ExchangeTermsFields, readExchangeTerms } from '../finance/FinanceInputFields.jsx';
import { approvalMoney } from '../approvals/approval-presentation.js';

const moneyPattern = '[0-9]{1,12}([.][0-9]{1,2})?';

export function readRenewalCompletion(data, revision, domain = false) {
    const value = name => String(data.get(name) ?? '').trim();
    const billingCycle = value('billingCycle');
    const pricingModel = value('pricingModel');
    const currency = value('currency').toUpperCase();
    const priceKey = pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice';
    const notice = value('renewalNoticeDays');
    return {
        revision, planName: value('planName'), effectiveFrom: value('effectiveFrom'),
        // A domain is recorded with one expiry and renewal date.
        endDate: value('endDate') || null, renewalDate: value(domain ? 'endDate' : 'renewalDate') || null, billingCycle,
        currency, pricingModel, purchasedQuantity: Number(value('purchasedQuantity')),
        [priceKey]: value(priceKey), verified: data.has('verified'), reason: value('reason'),
        ...(value('maximumAllowedUsers') && { maximumAllowedUsers: Number(value('maximumAllowedUsers')) }),
        ...(value('purchaseOrderNumber') && { purchaseOrderNumber: value('purchaseOrderNumber') }),
        ...(billingCycle === 'other_multi_year' && { billingMonths: Number(value('billingMonths')) }),
        ...(value('discountAmount') && { discountAmount: value('discountAmount') }),
        ...(value('taxPercentage') && { taxPercentage: value('taxPercentage') }),
        ...readExchangeTerms(value, currency),
        ...(billingCycle !== 'one_time' && { autoRenewal: data.has('autoRenewal'), renewalNoticeDays: notice === '' ? null : Number(notice) }),
    };
}

export function RenewalCompletionFields({ item, disabled }) {
    const [billingCycle, setBillingCycle] = useState(item.billingCycle ?? '');
    const [pricingModel, setPricingModel] = useState(item.isDomain || item.pricingModel === 'fixed' || item.expectedSeats === 0 ? 'fixed' : 'per_seat');
    const approvedCurrency = item.renewalCurrency ?? '';
    const today = new Date().toISOString().slice(0, 10);
    const recurring = billingCycle && billingCycle !== 'one_time';
    const domain = item.isDomain === true;
    return <fieldset className="subscription-form-fields" disabled={disabled}>
        <p>Use the signed renewal terms. The new cost, currency, and quantity must match the approved quote.</p>
        <p>Approved total {approvalMoney(item.expectedRenewalCost, approvedCurrency)} · {item.expectedSeats ?? '—'} seats</p>
        <label>{domain ? 'Renewed plan (optional)' : 'Renewed plan'}
            <input name="planName" maxLength={255} defaultValue={item.planName ?? ''} required={!domain} autoFocus/>
        </label>
        <div className="subscription-form-row">
            <label>Effective date (UTC)<input name="effectiveFrom" type="date" max={today} required/></label>
            {domain ? <label>New expiry/renewal date (UTC)<input name="endDate" type="date" required/></label>
                : <label>Contract end date (optional)<input name="endDate" type="date"/></label>}
        </div>
        <div className="subscription-form-row">
            <label>Billing cycle
                <select name="billingCycle" value={billingCycle} onChange={event => setBillingCycle(event.target.value)} required>
                    <option value="">Select a billing cycle</option>
                    {subscriptionCycles.filter(([value]) => !domain || value !== 'one_time').map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
            </label>
            {recurring && !domain && <label>Next renewal date (UTC)<input name="renewalDate" type="date" required/></label>}
        </div>
        {billingCycle === 'other_multi_year' && <BillingMonthsField/>}
        <div className="subscription-form-row">
            <label>Purchased seats<input name="purchasedQuantity" type="number" min="0" max="2147483647"
                defaultValue={item.expectedSeats ?? ''} readOnly required/></label>
            <label>Currency<input name="currency" value={approvedCurrency} readOnly required/></label>
        </div>
        <div className="subscription-form-row">
            {!domain && <label>Maximum allowed users
                <input name="maximumAllowedUsers" type="number" min={Math.max(1, item.expectedSeats ?? 1)}
                    max="4294967295" step="1"/>
            </label>}
            <label>Purchase order number<input name="purchaseOrderNumber" maxLength={100}/></label>
        </div>
        <label>Pricing model
            <select name="pricingModel" value={pricingModel} onChange={event => setPricingModel(event.target.value)}>
                {!domain && <option value="per_seat">Per seat</option>}
                <option value="fixed">Fixed price</option>
            </select>
        </label>
        <label>{pricingModel === 'fixed' ? 'Fixed price for the billing cycle' : 'Unit price'}
            <input name={pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice'} key={pricingModel}
                inputMode="decimal" pattern={moneyPattern} maxLength={15} required/>
        </label>
        <div className="subscription-form-row">
            <label>Discount amount (optional)<input name="discountAmount" inputMode="decimal" pattern={moneyPattern} maxLength={15}/></label>
            <label>Tax percentage (optional)<input name="taxPercentage" inputMode="decimal" maxLength={8}/></label>
        </div>
        <ExchangeTermsFields currency={approvedCurrency}/>
        {recurring && <>
            <label className="subscription-purchase-verification">
                <input name="autoRenewal" type="checkbox" defaultChecked={item.autoRenewal === true}/> Enable auto-renewal
            </label>
            <label>Renewal notice days (optional)
                <input name="renewalNoticeDays" type="number" min="0" max="365" defaultValue={item.renewalNoticeDays ?? ''}/>
            </label>
        </>}
        <label>Completion reason
            <textarea name="reason" maxLength={246} rows={3} required/>
        </label>
        <label className="subscription-purchase-verification">
            <input name="verified" type="checkbox" required/> I verified the renewed contract and approved quote.
        </label>
    </fieldset>;
}
