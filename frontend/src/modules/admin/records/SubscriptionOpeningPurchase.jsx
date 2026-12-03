import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { subscriptionApi } from '../../../api/subscription.api.js';
import { BillingMonthsField, ExchangeTermsFields, readExchangeTerms } from '../../finance/FinanceInputFields.jsx';
import { adminHome } from '../admin-navigation.js';
import { SubscriptionMoneyInput, subscriptionAmountInputPattern } from './SubscriptionMoneyInput.jsx';
import { formatSubscriptionMoney, subscriptionBillingLabel, subscriptionBillingOptions } from './subscriptionPresentation.js';

const taxPattern = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/u;

export function currentUtcDate() {
    return new Date().toISOString().slice(0, 10);
}

// Validates the opening purchase inputs and builds the existing submit/activate payload (without the revision).
// `value(name)` reads a trimmed form value. The draft supplies plan, cycle and renewal when the form is embedded.
export function readOpeningPurchase(value, {
    seatless, choices, has, planName, billingCycle, renewalDate, maximumAllowedUsers, endDate, today = currentUtcDate(),
}) {
    const fail = message => ({ error: message });
    const pricingModel = seatless ? 'fixed' : value('pricingModel');
    const recurring = Boolean(billingCycle && billingCycle !== 'one_time');
    const reason = value('reason');
    const licenseTypeId = seatless ? null : Number(value('licenseTypeId'));
    const purchasedQuantity = seatless ? 0 : Number(value('purchasedQuantity'));
    if (maximumAllowedUsers != null && maximumAllowedUsers !== '' && purchasedQuantity > Number(maximumAllowedUsers)) {
        return fail('Purchased quantity cannot exceed maximum allowed users.');
    }
    const priceField = pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice';
    const price = value(priceField);
    const billingMonths = billingCycle === 'other_multi_year' ? Number(value('billingMonths')) : null;
    const discountAmount = value('discountAmount');
    const taxPercentage = value('taxPercentage');
    const effectiveFrom = value('effectiveFrom');
    const currency = value('currency').toUpperCase();
    const seatsValid = seatless || (choices.some(type => Number(type.id) === licenseTypeId)
        && Number.isSafeInteger(purchasedQuantity) && purchasedQuantity >= 1 && purchasedQuantity <= 2147483647);
    if (!planName || !reason || !billingCycle || !pricingModel || !seatsValid || !/^[A-Z]{3}$/u.test(currency) || !has('verified')) {
        return fail(seatless ? 'Enter and confirm the verified fixed-price purchase details.'
            : 'Enter the plan, billing cycle and purchase details, and confirm the purchased seats.');
    }
    if (billingMonths != null && (!Number.isSafeInteger(billingMonths) || billingMonths < 13 || billingMonths > 65535)) {
        return fail('Enter a billing duration from 13 to 65535 months.');
    }
    if (!subscriptionAmountInputPattern.test(price) || (discountAmount && !subscriptionAmountInputPattern.test(discountAmount))
        || (taxPercentage && (!taxPattern.test(taxPercentage) || Number(taxPercentage) > 100))) {
        return fail('Enter a nonnegative price, a valid optional discount amount, and tax from 0 to 100 percent.');
    }
    if (!effectiveFrom || effectiveFrom > today || (recurring && (!renewalDate || renewalDate <= effectiveFrom || renewalDate < today))) {
        return fail('The effective date must be today or earlier. A recurring renewal must follow the effective date and be today or later.');
    }
    if (recurring && endDate && renewalDate > endDate) {
        return fail('Renewal date must be on or before the subscription end date.');
    }
    let exchangeTerms;
    try {
        exchangeTerms = readExchangeTerms(value, currency);
    } catch (failure) {
        return fail(failure.message);
    }
    return {
        purchase: {
            planName, licenseTypeId, purchasedQuantity, currency, billingCycle, effectiveFrom,
            renewalDate: recurring ? renewalDate : null, verified: true, reason, [priceField]: price,
            ...(pricingModel === 'fixed' && { pricingModel }),
            ...(billingMonths != null && { billingMonths }),
            ...exchangeTerms,
            ...(discountAmount && { discountAmount }),
            ...(taxPercentage && { taxPercentage }),
        },
    };
}

// The purchase inputs. Standalone forms own plan, cycle and renewal; an embedded section takes them from the draft.
export function OpeningPurchaseFields({
    item, types, seatless, preparation = false, submission = false, domain = false, embedded = false,
    billingCycle: draftCycle, defaultCurrency, defaultLicenseTypeId, handleSessionError, disabled = false,
}) {
    const today = currentUtcDate();
    const source = item?.openingPurchase;
    const required = !embedded;
    const [cycleInput, setBillingCycle] = useState(item?.billingCycle ?? '');
    const [confirmedPricingModel, setPricingModel] = useState(seatless ? 'fixed' : preparation ? '' : 'per_seat');
    const pricingModel = confirmedPricingModel || 'fixed';
    const [useSource, setUseSource] = useState(Boolean(source));
    const [sourceCurrency, setSourceCurrency] = useState(source?.currency);
    const sourceOptions = source ? [source, ...(source.alternateAmounts ?? []).filter(value => value.billingCycle === source.billingCycle)] : [];
    const sourcePrice = sourceOptions.find(value => value.currency === sourceCurrency);
    const [licenseType, setLicenseType] = useState(null);
    const [enteredCurrency, setCurrencyInput] = useState(source?.currency ?? defaultCurrency ?? '');
    const [preview, setPreview] = useState(null);
    const previewRevision = useRef(0);
    const usingSource = Boolean(source && useSource && pricingModel === 'fixed');
    const billingCycle = usingSource ? source.billingCycle : embedded ? draftCycle ?? '' : cycleInput;
    const currencyInput = usingSource ? sourcePrice.currency : enteredCurrency;
    const choices = types.items ?? [];
    const preferredType = String(item?.licenseTypeId ?? item?.defaultLicenseTypeId ?? defaultLicenseTypeId ?? '');
    const selectedType = licenseType ?? (choices.some(type => String(type.id) === preferredType) ? preferredType : '');
    const recurring = Boolean(billingCycle && billingCycle !== 'one_time');
    const canPreview = item?.id != null && item?.revision != null;

    function clearPreview() {
        previewRevision.current++;
        setPreview(null);
    }

    async function previewCost(event) {
        const values = new FormData(event.currentTarget.form);
        const priceField = pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice';
        const amount = String(values.get(priceField) ?? '').trim();
        const quantity = Number(values.get('purchasedQuantity'));
        if (!subscriptionAmountInputPattern.test(amount) || !billingCycle || !/^[A-Z]{3}$/u.test(currencyInput)
            || (pricingModel === 'per_seat' && (!Number.isSafeInteger(quantity) || quantity < 1))) {
            setPreview({ error: 'Enter the price, currency and billing cycle. Per-seat previews also need the confirmed quantity.' });
            return;
        }
        const request = ++previewRevision.current;
        setPreview({ loading: true });
        try {
            const cost = await subscriptionApi.previewOpeningPurchase(item.id, {
                revision: item.revision, currency: currencyInput, billingCycle, pricingModel, [priceField]: amount,
                ...(pricingModel === 'per_seat' && { purchasedQuantity: quantity }),
                ...(billingCycle === 'other_multi_year' && { billingMonths: Number(values.get('billingMonths')) }),
                ...(values.get('discountAmount') && { discountAmount: String(values.get('discountAmount')).trim() }),
                ...(values.get('taxPercentage') && { taxPercentage: String(values.get('taxPercentage')).trim() }),
            });
            if (request === previewRevision.current) setPreview({ cost });
        } catch (failure) {
            if (request === previewRevision.current && !handleSessionError(failure)) setPreview({ error: failure.message });
        }
    }

    const adjustments = <>
        <div className="subscription-form-row">
            <SubscriptionMoneyInput label="Discount amount (optional)" currency={currencyInput} name="discountAmount"/>
            <label>Tax percentage (optional)<input name="taxPercentage" inputMode="decimal" maxLength={8}/></label>
        </div>
        <ExchangeTermsFields currency={currencyInput}/>
    </>;

    return <div onChange={clearPreview}>
        {!embedded && <label>Plan
            <input name="planName" defaultValue={item.planName ?? ''} required maxLength={255} autoFocus/>
        </label>}
        {!seatless && <>
        {(!preparation || choices.length > 0) && <div className="subscription-form-row">
            <label>License type
                <select name="licenseTypeId" required={required} disabled={!choices.length} value={selectedType}
                    onChange={event => setLicenseType(event.target.value)}>
                    <option value="">{types.loading ? 'Loading license types…' : 'Select a license type'}</option>
                    {choices.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
                </select>
            </label>
            <label>Purchased quantity
                <input name="purchasedQuantity" type="number" inputMode="numeric" min="1" max="2147483647" step="1" required={required}/>
            </label>
        </div>}
        {types.items && !choices.length && <p role="status">
            {preparation ? 'License type and purchased entitlement are still needed for this contract.'
                : submission ? 'An IT Admin must configure an active license type before submission.'
                : <>Create an active type in <Link to={adminHome + '/licenses/pools?section=types'}>Manage License Types</Link> before activating.</>}
        </p>}
        <label>Pricing model
            <select name="pricingModel" value={confirmedPricingModel} required={required} onChange={event => setPricingModel(event.target.value)}>
                {preparation && <option value="">Confirm from contract</option>}
                <option value="per_seat">Per seat</option>
                <option value="fixed">{preparation ? 'Fixed contract total' : 'Fixed price'}</option>
            </select>
        </label>
        </>}
        {seatless && preparation && <p>Fixed-price service with no purchased seats.</p>}
        {source && <section aria-label="Imported purchase prices">
            <p>Workbook source amounts remain unverified until checked against the contract or invoice.</p>
            <dl className="admin-records-details">
                <div><dt>Recorded purchase amount</dt><dd>{formatSubscriptionMoney(source.currency, source.amount, source.billingCycle)}</dd></div>
                <div><dt>Billing cycle</dt><dd>{subscriptionBillingLabel(source.billingCycle)}</dd></div>
                <div><dt>Monthly equivalent before adjustments</dt><dd>{formatSubscriptionMoney(source.currency, source.monthlyEquivalent, 'monthly')}</dd></div>
                {(source.alternateAmounts ?? []).map(({ currency, billingCycle: cycle, amount }) =>
                    <div key={currency + cycle}><dt>Recorded {currency} alternative</dt>
                        <dd>{formatSubscriptionMoney(currency, amount, cycle)}</dd></div>)}
            </dl>
            {usingSource && sourceOptions.length > 1 && <label>Purchase currency
                <select value={sourceCurrency} onChange={event => setSourceCurrency(event.target.value)}>
                    {sourceOptions.map(value => <option key={value.currency} value={value.currency}>{value.currency}</option>)}
                </select>
            </label>}
            {pricingModel === 'fixed' && <button type="button" className="admin-records-button" disabled={disabled} onClick={() => {
                if (usingSource) setCurrencyInput(sourcePrice.currency);
                setUseSource(value => !value);
                clearPreview();
            }}>{usingSource ? 'Change verified pricing' : 'Use workbook price'}</button>}
            {pricingModel === 'per_seat' && <p>Use the confirmed unit price and entitlement. The workbook records a contract total.</p>}
            {usingSource && embedded && <p>The workbook billing cycle ({subscriptionBillingLabel(source.billingCycle)}) is used for this purchase.</p>}
        </section>}
        {preparation && !source && <p>No matching workbook price and billing cycle are available. Confirm them from the contract.</p>}
        {usingSource ? <>
            <input type="hidden" name="fixedPrice" value={sourcePrice.amount}/>
            <input type="hidden" name="currency" value={sourcePrice.currency}/>
        </> : <>
        <div className="subscription-form-row">
            <SubscriptionMoneyInput key={pricingModel} currency={currencyInput}
                defaultValue={pricingModel === 'fixed' ? sourcePrice?.amount : undefined}
                label={pricingModel === 'fixed' ? 'Fixed price for the billing cycle' : 'Unit price'}
                name={pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice'}
                billingCycle={pricingModel === 'fixed' ? billingCycle : undefined} required={required}/>
            <label>{embedded ? 'Purchase currency' : 'Currency'}
                <input name="currency" value={currencyInput} onChange={event => setCurrencyInput(event.target.value.toUpperCase())}
                    autoCapitalize="characters" maxLength={3} pattern="[A-Za-z]{3}" required={required}/>
            </label>
        </div>
        {!embedded && <label>Billing cycle
            <select name="billingCycle" value={billingCycle} required onChange={event => setBillingCycle(event.target.value)}>
                <option value="">Select a billing cycle</option>
                {subscriptionBillingOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
        </label>}
        {billingCycle === 'other_multi_year' && (embedded ? <label>Billing duration in months
            <input type="number" name="billingMonths" inputMode="numeric" min="13" max="65535" step="1"/>
        </label> : <BillingMonthsField/>)}
        </>}
        {preparation ? <details className="subscription-form-section"><summary>Optional financial terms</summary>
            <div className="subscription-form-section-fields">{adjustments}</div>
        </details> : adjustments}
        <div className="subscription-form-row">
            <label>Effective date (UTC)
                <input name="effectiveFrom" type="date" max={today} required={required}/>
            </label>
            {recurring && !embedded && <label>Renewal date (UTC)
                <input name="renewalDate" type="date" min={today} defaultValue={item.renewalDate ?? ''} required/>
            </label>}
        </div>
        {!embedded && <dl className="admin-records-details">
            {[
                ['Subscription start date', item.startDate], ['Subscription end date', item.endDate],
                ['Billing start date', item.billingStartDate], ['Maximum allowed users', item.maximumAllowedUsers],
                ['Purchase order number', item.purchaseOrderNumber],
            ].filter(([, value]) => value != null).map(([label, value]) =>
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>}
        <label>Purchase reference or reason
            <input name="reason" required={required} maxLength={255}/>
        </label>
        <label className="subscription-purchase-verification">
            <input name="verified" type="checkbox" required={required}/>
            {domain ? 'I verified the domain purchase amount against the applicable contract or invoice.'
                : seatless ? 'I verified the fixed service purchase against the applicable contract or invoice.'
                    : 'I verified the purchase details and confirmed the quantity represents distinct purchased seats.'}
        </label>
        {preview?.error && <p role="alert">{preview.error}</p>}
        {preview?.cost && <dl className="admin-records-details" aria-label="Opening cost preview">
            <div><dt>Preview purchase total</dt><dd>{formatSubscriptionMoney(preview.cost.currency, preview.cost.totalAmount, billingCycle) ?? '—'}</dd></div>
            <div><dt>Preview monthly equivalent</dt><dd>{formatSubscriptionMoney(preview.cost.currency, preview.cost.monthlyEquivalent, 'monthly') ?? '—'}</dd></div>
        </dl>}
        <div className="admin-records-actions">
            <button type="button" className="admin-records-button" onClick={previewCost}
                disabled={disabled || !canPreview || preview?.loading}>{preview?.loading ? 'Previewing cost...' : 'Preview cost'}</button>
        </div>
        {!canPreview && <p className="subscription-form-hint">Save the draft once to preview the server-calculated cost.</p>}
    </div>;
}

export function SubscriptionOpeningPurchase({
    item, types, saving, setSaving, onClose, onReload, onSaved, handleSessionError, submission = false, domain = false,
    seatless = domain, preparation = false, approvalAvailable = true,
}) {
    const [error, setError] = useState(null);
    const pending = useRef(false);
    const choices = types.items ?? [];
    const canSubmitPurchase = approvalAvailable && (seatless || choices.length > 0);
    const reloadRequired = error?.status === 409 ||
        ['SUBSCRIPTION_ACTIVATION_UNCONFIRMED', 'SUBSCRIPTION_APPROVAL_UNCONFIRMED'].includes(error?.code);

    async function submit(event) {
        event.preventDefault();
        if (pending.current || !canSubmitPurchase || reloadRequired) return;
        setError(null);
        const fields = new FormData(event.currentTarget);
        const value = name => String(fields.get(name) ?? '').trim();
        const usingSourceCycle = !fields.has('billingCycle') && item.openingPurchase;
        const billingCycle = usingSourceCycle ? item.openingPurchase.billingCycle : value('billingCycle');
        const { purchase, error: invalid } = readOpeningPurchase(value, {
            seatless, choices, has: name => fields.has(name), planName: value('planName'), billingCycle,
            renewalDate: value('renewalDate'), maximumAllowedUsers: item.maximumAllowedUsers, endDate: item.endDate,
        });
        if (invalid) {
            setError({ message: invalid });
            return;
        }
        pending.current = true;
        setSaving(true);
        try {
            const save = submission ? subscriptionApi.submitForApproval : subscriptionApi.activateLicensePurchase;
            onSaved(await save(item.id, { revision: item.revision, ...purchase }));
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
            <OpeningPurchaseFields item={item} types={types} seatless={seatless} preparation={preparation}
                submission={submission} domain={domain} handleSessionError={handleSessionError} disabled={saving || reloadRequired}/>
        </fieldset>
        {!approvalAvailable && <p role="status">Finance approval configuration and submission access are required. The subscription stays in Draft.</p>}
        {error && <div className="subscription-form-error" role="alert">
            <p>{error.message}</p>
            {reloadRequired && <button type="button" className="admin-records-button" onClick={onReload}>Reload subscription</button>}
        </div>}
        <div className="admin-records-actions">
            <button type="submit" className="admin-records-button admin-records-primary"
                disabled={saving || !canSubmitPurchase || reloadRequired}>{submission
                    ? saving ? 'Submitting…' : 'Submit for Approval'
                    : saving ? 'Activating…' : 'Save & Activate'}</button>
            <button type="button" className="admin-records-button" onClick={onClose} disabled={saving}>Cancel</button>
        </div>
    </form>;
}
