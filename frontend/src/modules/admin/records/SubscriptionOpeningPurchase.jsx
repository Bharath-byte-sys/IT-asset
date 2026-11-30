import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { subscriptionApi } from '../../../api/subscription.api.js';
import { BillingMonthsField, ExchangeTermsFields, readExchangeTerms } from '../../finance/FinanceInputFields.jsx';
import { adminHome } from '../admin-navigation.js';
import { subscriptionCycles } from './subscriptionPresentation.js';

export function SubscriptionOpeningPurchase({
    item, types, saving, setSaving, onClose, onReload, onSaved, handleSessionError, submission = false, domain = false,
}) {
    const today = new Date().toISOString().slice(0, 10);
    const [billingCycle, setBillingCycle] = useState(item.billingCycle ?? '');
    const [pricingModel, setPricingModel] = useState(domain ? 'fixed' : 'per_seat');
    const [licenseType, setLicenseType] = useState(null);
    const [currencyInput, setCurrencyInput] = useState('');
    const [error, setError] = useState(null);
    const pending = useRef(false);
    const choices = types.items ?? [];
    const canSubmitPurchase = domain || choices.length > 0;
    const preferredType = String(item.licenseTypeId ?? item.defaultLicenseTypeId ?? '');
    const selectedType = licenseType ?? (choices.some(type => String(type.id) === preferredType) ? preferredType : '');
    const recurring = Boolean(billingCycle && billingCycle !== 'one_time');
    const reloadRequired = error?.status === 409 ||
        ['SUBSCRIPTION_ACTIVATION_UNCONFIRMED', 'SUBSCRIPTION_APPROVAL_UNCONFIRMED'].includes(error?.code);

    async function submit(event) {
        event.preventDefault();
        if (pending.current || !canSubmitPurchase || reloadRequired) return;
        setError(null);
        const fields = new FormData(event.currentTarget);
        const value = name => String(fields.get(name) ?? '').trim();
        const planName = value('planName');
        const reason = value('reason');
        const licenseTypeId = domain ? null : Number(value('licenseTypeId'));
        const purchasedQuantity = domain ? 0 : Number(value('purchasedQuantity'));
        if (item.maximumAllowedUsers != null && purchasedQuantity > item.maximumAllowedUsers) {
            setError({ message: 'Purchased quantity cannot exceed maximum allowed users.' });
            return;
        }
        const priceField = pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice';
        const price = value(priceField);
        const billingMonths = billingCycle === 'other_multi_year' ? Number(value('billingMonths')) : null;
        const discountAmount = value('discountAmount');
        const taxPercentage = value('taxPercentage');
        const effectiveFrom = value('effectiveFrom');
        const renewalDate = recurring ? value('renewalDate') : null;
        const currency = value('currency').toUpperCase();
        const money = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/u;
        const tax = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/u;

        const seatsValid = domain || (choices.some(type => Number(type.id) === licenseTypeId)
            && Number.isSafeInteger(purchasedQuantity) && purchasedQuantity >= 1 && purchasedQuantity <= 2147483647);
        if (!planName || !reason || !billingCycle || !seatsValid || !/^[A-Z]{3}$/u.test(currency) || !fields.has('verified')) {
            setError({ message: domain ? 'Enter and confirm the verified domain purchase details.'
                : 'Enter the purchase details and confirm the purchased seats.' });
            return;
        }
        if (!money.test(price) || (discountAmount && !money.test(discountAmount))
            || (taxPercentage && (!tax.test(taxPercentage) || Number(taxPercentage) > 100))) {
            setError({ message: 'Enter a nonnegative price, a valid optional discount amount, and tax from 0 to 100 percent.' });
            return;
        }
        if (!effectiveFrom || effectiveFrom > today || (recurring && (!renewalDate || renewalDate <= effectiveFrom || renewalDate < today))) {
            setError({ message: 'The effective date must be today or earlier. A recurring renewal must follow the effective date and be today or later.' });
            return;
        }

        if (recurring && item.endDate && renewalDate > item.endDate) {
            setError({ message: 'Renewal date must be on or before the subscription end date.' });
            return;
        }

        let exchangeTerms;
        try {
            exchangeTerms = readExchangeTerms(value, currency);
        } catch (failure) {
            setError({ message: failure.message });
            return;
        }

        pending.current = true;
        setSaving(true);
        try {
            const save = submission ? subscriptionApi.submitForApproval : subscriptionApi.activateLicensePurchase;
            const result = await save(item.id, {
                revision: item.revision, planName, licenseTypeId, purchasedQuantity, currency,
                billingCycle, effectiveFrom, renewalDate, verified: true, reason,
                [priceField]: price,
                ...(pricingModel === 'fixed' && { pricingModel }),
                ...(billingMonths != null && { billingMonths }),
                ...exchangeTerms,
                ...(discountAmount && { discountAmount }),
                ...(taxPercentage && { taxPercentage }),
            });
            onSaved(result);
        } catch (failure) {
            if (!handleSessionError(failure)) {
                setError({
                    message: failure.message || (submission ? 'Could not submit the subscription. Try again.' : 'Could not activate the subscription. Try again.'),
                    status: failure.status, code: failure.code,
                });
            }
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <form className="subscription-form" onSubmit={submit}>
        <p><strong>{item.subscriptionName}</strong> &middot; {item.vendorName} / {item.productName}</p>
        <fieldset className="subscription-form-fields" disabled={saving || reloadRequired}>
            <label>Plan
                <input name="planName" defaultValue={item.planName ?? ''} required maxLength={255} autoFocus/>
            </label>
            {!domain && <>
            <div className="subscription-form-row">
                <label>License type
                    <select name="licenseTypeId" required disabled={!choices.length} value={selectedType}
                        onChange={event => setLicenseType(event.target.value)}>
                        <option value="">{types.loading ? 'Loading license types\u2026' : 'Select a license type'}</option>
                        {choices.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
                    </select>
                </label>
                <label>Purchased quantity
                    <input name="purchasedQuantity" type="number" inputMode="numeric" min="1" max="2147483647" step="1" required/>
                </label>
            </div>
            {types.items && !choices.length && <p role="status">
                {submission ? 'An IT Admin must configure an active license type before submission.'
                    : <>Create an active type in <Link to={adminHome + '/licenses/pools?section=types'}>Manage License Types</Link> before activating.</>}
            </p>}
            <label>Pricing model
                <select value={pricingModel} onChange={event => setPricingModel(event.target.value)}>
                    <option value="per_seat">Per seat</option>
                    <option value="fixed">Fixed price</option>
                </select>
            </label>
            </>}
            <div className="subscription-form-row">
                <label>{pricingModel === 'fixed' ? 'Fixed price for the billing cycle' : 'Unit price'}
                    <input key={pricingModel} name={pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice'}
                        inputMode="decimal" maxLength={15} required/>
                </label>
                <label>Currency
                    <input name="currency" value={currencyInput} onChange={event => setCurrencyInput(event.target.value.toUpperCase())}
                        autoCapitalize="characters" maxLength={3} pattern="[A-Za-z]{3}" required/>
                </label>
            </div>
            <div className="subscription-form-row">
                <label>Discount amount (optional)
                    <input name="discountAmount" inputMode="decimal" maxLength={15}/>
                </label>
                <label>Tax percentage (optional)
                    <input name="taxPercentage" inputMode="decimal" maxLength={8}/>
                </label>
            </div>
            <label>Billing cycle
                <select name="billingCycle" value={billingCycle} required onChange={event => setBillingCycle(event.target.value)}>
                    <option value="">Select a billing cycle</option>
                    {subscriptionCycles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
            </label>
            {billingCycle === 'other_multi_year' && <BillingMonthsField/>}
            <ExchangeTermsFields currency={currencyInput}/>
            <div className="subscription-form-row">
                <label>Effective date (UTC)
                    <input name="effectiveFrom" type="date" max={today} required/>
                </label>
                {recurring && <label>Renewal date (UTC)
                    <input name="renewalDate" type="date" min={today} defaultValue={item.renewalDate ?? ''} required/>
                </label>}
            </div>
            <dl className="admin-records-details">
                {[
                    ['Subscription start date', item.startDate], ['Subscription end date', item.endDate],
                    ['Billing start date', item.billingStartDate], ['Maximum allowed users', item.maximumAllowedUsers],
                    ['Purchase order number', item.purchaseOrderNumber],
                ].filter(([, value]) => value != null).map(([label, value]) =>
                    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
            <label>Purchase reference or reason
                <input name="reason" required maxLength={255}/>
            </label>
            <label className="subscription-purchase-verification">
                <input name="verified" type="checkbox" required/>
                {domain ? 'I verified the domain purchase amount against the applicable contract or invoice.'
                    : 'I verified the purchase details and confirmed the quantity represents distinct purchased seats.'}
            </label>
        </fieldset>
        {error && <div className="subscription-form-error" role="alert">
            <p>{error.message}</p>
            {reloadRequired && <button type="button" className="admin-records-button" onClick={onReload}>Reload subscription</button>}
        </div>}
        <div className="admin-records-actions">
            <button type="submit" className="admin-records-button admin-records-primary"
                disabled={saving || !canSubmitPurchase || reloadRequired}>{submission
                    ? saving ? 'Submitting…' : 'Submit for Approval'
                    : saving ? 'Activating\u2026' : 'Save & Activate'}</button>
            <button type="button" className="admin-records-button" onClick={onClose} disabled={saving}>Cancel</button>
        </div>
    </form>;
}
