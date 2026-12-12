import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { subscriptionApi } from '../../../api/subscription.api.js';
import { BillingMonthsField, ExchangeTermsFields, readExchangeTerms } from '../../finance/FinanceInputFields.jsx';
import { adminHome } from '../admin-navigation.js';
import { PurchaseReadiness } from './PurchaseReadiness.jsx';
import { SubscriptionMoneyInput, subscriptionAmountInputPattern } from './SubscriptionMoneyInput.jsx';
import { formatSubscriptionMoney, subscriptionBillingLabel, subscriptionBillingOptions } from './subscriptionPresentation.js';

const taxPattern = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/u;

const draftPurchaseFields = [
    'licenseTypeId', 'purchasedQuantity', 'pricingModel', 'unitPrice', 'fixedPrice', 'currency', 'billingMonths',
    'discountAmount', 'taxPercentage', 'exchangeCurrency', 'exchangeRate', 'effectiveFrom', 'reason',
    'sourceMode', 'sourceCurrency',
];

export function readPurchaseDraft(form, saved = {}) {
    const draft = Object.fromEntries(draftPurchaseFields.flatMap(name => {
        const value = String(form.get(name) ?? '').trim();
        return value ? [[name, ['currency', 'exchangeCurrency', 'sourceCurrency'].includes(name) ? value.toUpperCase() : value]] : [];
    }));
    if (!form.has('licenseTypeId') && saved.licenseTypeId) draft.licenseTypeId = String(saved.licenseTypeId);
    if (form.has('verified')) draft.verified = true;
    return draft;
}

const scaledDecimal = (value, scale) => {
    const [whole, fraction = ''] = String(value).split('.');
    return BigInt(whole + fraction.padEnd(scale, '0'));
};

function openingApprovalDecision(policy, imported, draft) {
    if (!policy) return null;
    if (imported || policy.mode === 'always_required') return 'review';
    if (policy.mode === 'disabled') return 'confirm';
    if (policy.mode !== 'threshold' || !draft.currency) return null;
    if (draft.currency !== policy.currency) return 'currency_mismatch';
    const fixed = draft.pricingModel === 'fixed';
    const price = fixed ? draft.fixedPrice : draft.unitPrice;
    const discount = draft.discountAmount ?? '0';
    const taxRate = draft.taxPercentage ?? '0';
    const quantity = draft.purchasedQuantity;
    if (![price, discount, policy.thresholdAmount].every(value => subscriptionAmountInputPattern.test(value ?? '')) ||
        !taxPattern.test(taxRate) || Number(taxRate) > 100 || (!fixed && (!/^\d{1,10}$/u.test(quantity ?? '') ||
        Number(quantity) < 1 || Number(quantity) > 2147483647))) return null;
    const subtotal = scaledDecimal(price, 2) * (fixed ? 1n : BigInt(quantity));
    const net = subtotal - scaledDecimal(discount, 2);
    if (net < 0n) return null;
    // Match the server's half-up rounding of tax to cents for the action hint.
    const tax = (net * scaledDecimal(taxRate, 4) + 500000n) / 1000000n;
    return net + tax > scaledDecimal(policy.thresholdAmount, 2) ? 'review' : 'confirm';
}

export function openingPurchaseActions(actions, imported, workspace, draft) {
    const policy = actions?.approvalPolicy;
    // The saved policy lets an IT Admin activate directly, so no approval request is offered.
    if (actions?.activate === true && policy?.adminDirectActivation === true && !imported && workspace !== 'manager') {
        return { canActivate: true, canSubmit: false, confirmsWithoutReview: false, blocker: null };
    }
    const decision = openingApprovalDecision(policy, imported, draft);
    const confirmsWithoutReview = decision === 'confirm';
    const blockedCurrency = decision === 'currency_mismatch';
    const blockedReview = decision === 'review' && actions?.canReviewPurchase === false;
    return {
        canActivate: actions?.activate === true && !imported && workspace !== 'manager' && decision !== 'review' && !blockedCurrency,
        canSubmit: actions?.submit === true && !blockedCurrency && !blockedReview && (!confirmsWithoutReview || workspace === 'manager'),
        confirmsWithoutReview,
        blocker: blockedCurrency ? 'Use ' + policy.currency + ' for this approval threshold.'
            : blockedReview ? 'Approval is required and an eligible reviewer is unavailable.' : null,
    };
}

export function openingDraftFieldErrors({ ownerEmployeeId, responsibleManagerUserId, scopeType, buhId, divisionId, departmentId,
    startDate, billingStartDate, endDate }) {
    const errors = {};
    if (!ownerEmployeeId) errors.ownerEmployeeId = 'Select the subscription owner.';
    if (!responsibleManagerUserId) errors.responsibleManagerUserId = 'Select the responsible IT manager.';
    if (!['organization', 'buh', 'division', 'department'].includes(scopeType)) errors.scopeType = 'Select the organizational scope.';
    if (['buh', 'division', 'department'].includes(scopeType) && !buhId) errors.buhId = 'Select a BUH for this scope.';
    if (['division', 'department'].includes(scopeType) && !divisionId) errors.divisionId = 'Select a Division for this scope.';
    if (scopeType === 'department' && !departmentId) errors.departmentId = 'Select a Department for this scope.';
    if (!startDate) errors.startDate = 'Enter the subscription start date.';
    if (!billingStartDate) errors.billingStartDate = 'Enter the billing start date.';
    if (endDate && (endDate <= startDate || endDate < billingStartDate)) {
        errors.endDate = 'The subscription end date must follow the start date and be on or after the billing start date.';
    }
    return errors;
}

export function openingDraftRequirement(fields) {
    const errors = openingDraftFieldErrors(fields);
    if (errors.ownerEmployeeId || errors.responsibleManagerUserId) return 'Select a subscription owner and a responsible IT manager.';
    if (errors.scopeType || errors.buhId || errors.divisionId || errors.departmentId) return 'Select an organizational scope with its required parent records.';
    if (errors.startDate || errors.billingStartDate) return 'Enter the subscription start and billing start dates.';
    return errors.endDate ?? null;
}

export function currentUtcDate() {
    return new Date().toISOString().slice(0, 10);
}

// Validates the opening purchase inputs and builds the existing submit/activate payload (without the revision).
// `value(name)` reads a trimmed form value. The draft supplies plan, cycle and renewal when the form is embedded.
export function readOpeningPurchase(value, {
    seatless, choices, has, planName, billingCycle, renewalDate, maximumAllowedUsers, startDate, endDate, domain = false,
    today = currentUtcDate(),
}) {
    const fieldErrors = {};
    let error;
    function invalid(field, message, summary = message) {
        if (!fieldErrors[field]) fieldErrors[field] = message;
        error ??= summary;
    }
    const pricingModel = seatless ? 'fixed' : value('pricingModel');
    const recurring = Boolean(billingCycle && billingCycle !== 'one_time');
    const reason = value('reason');
    const licenseTypeId = seatless ? null : Number(value('licenseTypeId'));
    const purchasedQuantity = seatless ? 0 : Number(value('purchasedQuantity'));
    if (maximumAllowedUsers != null && maximumAllowedUsers !== '' && purchasedQuantity > Number(maximumAllowedUsers)) {
        invalid('purchasedQuantity', 'Purchased quantity cannot exceed maximum allowed users.');
    }
    const priceField = pricingModel === 'per_seat' ? 'unitPrice' : 'fixedPrice';
    const price = value(priceField);
    const billingMonths = billingCycle === 'other_multi_year' ? Number(value('billingMonths')) : null;
    const discountAmount = value('discountAmount');
    const taxPercentage = value('taxPercentage');
    const effectiveFrom = value('effectiveFrom');
    const currency = value('currency').toUpperCase();
    const required = seatless ? 'Enter and confirm the verified fixed-price purchase details.'
        : 'Enter the plan, billing cycle and purchase details, and confirm the purchased seats.';
    if (!domain && !planName) invalid('planName', 'Enter the plan name.', required);
    if (!billingCycle) invalid('billingCycle', 'Select the contractual billing cycle.', required);
    if (!reason) invalid('reason', 'Enter a purchase reference or reason.', required);
    if (!['fixed', 'per_seat'].includes(pricingModel)) invalid('pricingModel', 'Choose a pricing model.', required);
    if (!seatless && !choices.some(type => Number(type.id) === licenseTypeId)) {
        invalid('licenseTypeId', choices.length ? 'Select an active license type.' : 'An IT Admin must configure an active license type.', required);
    }
    if (!seatless && (!Number.isSafeInteger(purchasedQuantity) || purchasedQuantity < 1 || purchasedQuantity > 2147483647)) {
        invalid('purchasedQuantity', 'Enter a whole purchased quantity from 1 to 2147483647.', required);
    }
    if (!/^[A-Z]{3}$/u.test(currency)) invalid('currency', 'Enter the three-letter purchase currency.', required);
    if (!has('verified')) invalid('verified', 'Confirm the price and purchase details against the actual contract or invoice.', required);
    if (billingMonths != null && (!Number.isSafeInteger(billingMonths) || billingMonths < 13 || billingMonths > 65535)) {
        invalid('billingMonths', 'Enter a billing duration from 13 to 65535 months.');
    }
    if (!subscriptionAmountInputPattern.test(price)) {
        invalid(priceField, priceField === 'fixedPrice' ? 'Enter the verified fixed price for the billing cycle.' : 'Enter the verified unit price.');
    }
    if (discountAmount && !subscriptionAmountInputPattern.test(discountAmount)) invalid('discountAmount', 'Enter a valid discount amount.');
    if (taxPercentage && (!taxPattern.test(taxPercentage) || Number(taxPercentage) > 100)) {
        invalid('taxPercentage', 'Enter tax from 0 to 100 percent.');
    }
    if (!effectiveFrom || effectiveFrom > today) invalid('effectiveFrom', 'Enter a purchase effective date on or before today (UTC).');
    if (recurring && (!renewalDate || renewalDate <= effectiveFrom || renewalDate < today)) {
        invalid('renewalDate', 'Enter a renewal date after the purchase effective date and on or after today (UTC).');
    }
    if (effectiveFrom && ((startDate && effectiveFrom < startDate) || (endDate && (effectiveFrom >= endDate || today > endDate)))) {
        invalid('effectiveFrom', 'The effective date must fit the subscription dates, and the subscription must be current.');
    }
    if (recurring && endDate && renewalDate > endDate) {
        invalid('renewalDate', 'Renewal date must be on or before the subscription end date.');
    }
    let exchangeTerms;
    try {
        exchangeTerms = readExchangeTerms(value, currency);
    } catch (failure) {
        invalid('exchangeRate', failure.message);
    }
    if (error) return { error, fieldErrors };
    return {
        purchase: {
            ...(!domain && { planName, licenseTypeId, purchasedQuantity }), currency, billingCycle, effectiveFrom,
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
    item, types, seatless, preparation = false, submission = false, domain = false, embedded = false, simplify = false,
    billingCycle: draftCycle, defaultCurrency, defaultLicenseTypeId, handleSessionError, disabled = false, onDraftChanged,
    validationId, validationErrors, onFieldChanged,
}) {
    const today = currentUtcDate();
    const source = item?.openingPurchase;
    const saved = item?.purchaseDraft ?? {};
    const required = !embedded;
    const [cycleInput, setBillingCycle] = useState(item?.billingCycle ?? '');
    const [confirmedPricingModel, setPricingModel] = useState(() => seatless ? 'fixed'
        : saved.pricingModel ?? (preparation ? '' : 'per_seat'));
    const pricingModel = confirmedPricingModel || 'fixed';
    const [useSource, setUseSource] = useState(() => Boolean(!domain && source && saved.sourceMode !== 'manual'));
    const [sourceCurrency, setSourceCurrency] = useState(() => saved.sourceCurrency ?? source?.currency);
    const sourceOptions = source ? [source, ...(source.alternateAmounts ?? []).filter(value => value.billingCycle === source.billingCycle)] : [];
    const sourcePrice = sourceOptions.find(value => value.currency === sourceCurrency) ?? source;
    const [licenseType, setLicenseType] = useState(() => saved.licenseTypeId == null ? null : String(saved.licenseTypeId));
    const [enteredCurrency, setCurrencyInput] = useState(() => saved.currency ?? source?.currency ?? defaultCurrency ?? '');
    const [prices, setPrices] = useState(() => ({
        fixedPrice: saved.sourceMode === 'workbook' ? undefined : saved.fixedPrice, unitPrice: saved.unitPrice,
    }));
    const purchaseFields = useRef(null);
    const [preview, setPreview] = useState(null);
    const previewRevision = useRef(0);
    const usingSource = Boolean(source && useSource && pricingModel === 'fixed');
    const billingCycle = domain ? item.billingCycle : usingSource ? source.billingCycle : embedded ? draftCycle ?? '' : cycleInput;
    const currencyInput = usingSource ? sourcePrice.currency : enteredCurrency;
    const choices = types.items ?? [];
    const preferredType = String(item?.licenseTypeId ?? item?.defaultLicenseTypeId ?? defaultLicenseTypeId ?? '');
    const selectedType = licenseType ?? (choices.some(type => String(type.id) === preferredType) ? preferredType : '');
    const recurring = Boolean(billingCycle && billingCycle !== 'one_time');
    const canPreview = item?.id != null && item?.revision != null;

    const previewKey = JSON.stringify([item?.id, item?.revision, billingCycle]);
    const currentPreview = preview?.key === previewKey ? preview : null;
    const priceField = pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice';

    const enteredPrice = prices[priceField] ?? (priceField === 'fixedPrice' ? sourcePrice?.amount ?? '' : '');
    const validation = name => validationErrors?.[name] ? {
        'aria-invalid': true, 'aria-describedby': validationId + '-' + name,
    } : {};

    useEffect(() => {
        previewRevision.current++;
        setPreview(null);
    }, [previewKey]);

    useEffect(() => {
        if (onDraftChanged) onDraftChanged(readPurchaseDraft(new FormData(purchaseFields.current.closest('form'))));
    }, [onDraftChanged, pricingModel, usingSource, sourceCurrency, selectedType, billingCycle]);

    function clearPreview() {
        previewRevision.current++;
        setPreview(null);
    }

    async function previewCost(event) {
        const values = new FormData(event.currentTarget.form);
        const amount = String(values.get(priceField) ?? '').trim();
        const quantity = Number(values.get('purchasedQuantity'));
        if (!subscriptionAmountInputPattern.test(amount) || !billingCycle || !/^[A-Z]{3}$/u.test(currencyInput)
            || (pricingModel === 'per_seat' && (!Number.isSafeInteger(quantity) || quantity < 1))) {
            setPreview({ key: previewKey, error: 'Enter the price, currency and billing cycle. Per-seat previews also need the confirmed quantity.' });
            return;
        }
        const request = ++previewRevision.current;
        const billingMonths = billingCycle === 'other_multi_year' ? Number(values.get('billingMonths')) : undefined;
        setPreview({ key: previewKey, loading: true });
        try {
            const cost = await subscriptionApi.previewOpeningPurchase(item.id, {
                revision: item.revision, currency: currencyInput, billingCycle, pricingModel, [priceField]: amount,
                ...(pricingModel === 'per_seat' && { purchasedQuantity: quantity }),
                ...(billingMonths !== undefined && { billingMonths }),
                ...(values.get('discountAmount') && { discountAmount: String(values.get('discountAmount')).trim() }),
                ...(values.get('taxPercentage') && { taxPercentage: String(values.get('taxPercentage')).trim() }),
            });
            if (request === previewRevision.current) setPreview({ key: previewKey, cost, billingMonths });
        } catch (failure) {
            if (request === previewRevision.current && !handleSessionError(failure)) setPreview({ key: previewKey, error: failure.message });
        }
    }

    const adjustments = <>
        <div className="subscription-form-row">
            <SubscriptionMoneyInput {...validation('discountAmount')} label="Discount amount (optional)" currency={currencyInput} name="discountAmount"
                defaultValue={saved.discountAmount ?? ''}/>
            <label>Tax percentage (optional)<input {...validation('taxPercentage')} name="taxPercentage" inputMode="decimal" maxLength={8} defaultValue={saved.taxPercentage ?? ''}/></label>
        </div>
        <ExchangeTermsFields currency={currencyInput} draft={saved}/>
    </>;

    return <div ref={purchaseFields} onChange={event => {
        clearPreview();
        onFieldChanged?.(event.target.name);
        if (onDraftChanged) onDraftChanged(readPurchaseDraft(new FormData(event.currentTarget.closest('form'))));
    }}>
        {!domain && source && <input type="hidden" name="sourceMode" value={useSource ? 'workbook' : 'manual'}/>}
        {source && useSource && <input type="hidden" name="sourceCurrency" value={sourcePrice.currency}/>}
        {seatless && <input type="hidden" name="pricingModel" value="fixed"/>}
        {!embedded && !domain && <label>Plan
            <input name="planName" defaultValue={item.planName ?? ''} required maxLength={255} autoFocus/>
        </label>}
        {!seatless && <>
        {(!preparation || choices.length > 0 || simplify) && <div className="subscription-form-row">
            <label>License type
                <select {...validation('licenseTypeId')} name="licenseTypeId" required={required} disabled={!choices.length} value={selectedType}
                    onChange={event => setLicenseType(event.target.value)}>
                    <option value="">{types.loading ? 'Loading license types…' : 'Select a license type'}</option>
                    {selectedType && !choices.some(type => String(type.id) === selectedType) &&
                        <option value={selectedType}>{'Saved license type #' + selectedType + ' (unavailable)'}</option>}
                    {choices.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
                </select>
            </label>
            <label>Purchased quantity
                <input {...validation('purchasedQuantity')} name="purchasedQuantity" type="number" inputMode="numeric" min={required ? 1 : undefined}
                    max={required ? 2147483647 : undefined} step="1" defaultValue={saved.purchasedQuantity ?? ''} required={required}/>
            </label>
        </div>}
        {types.items && !choices.length && <p role="status">
            {preparation ? 'License type and purchased entitlement are still needed for this contract.'
                : submission ? 'An IT Admin must configure an active license type before submission.'
                : <>Create an active type in <Link to={adminHome + '/licenses/pools?section=types'}>Manage License Types</Link> before activating.</>}
        </p>}
        <label>Pricing model
            <select {...validation('pricingModel')} name="pricingModel" value={confirmedPricingModel} required={required} onChange={event => setPricingModel(event.target.value)}>
                {preparation && <option value="">Confirm from contract</option>}
                <option value="per_seat">Per seat</option>
                <option value="fixed">{preparation ? 'Fixed contract total' : 'Fixed price'}</option>
            </select>
        </label>
        </>}

        {seatless && preparation && !domain && <p>Fixed-price service with no purchased seats.</p>}
        {source && !domain && <section aria-label="Imported purchase prices">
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
        {!domain && preparation && !source && <p>No matching workbook price and billing cycle are available. Confirm them from the contract.</p>}
        {usingSource ? <>
            <input type="hidden" name="fixedPrice" value={sourcePrice.amount}/>
            <input type="hidden" name="currency" value={sourcePrice.currency}/>
        </> : <>
        <div className="subscription-form-row">
            <SubscriptionMoneyInput {...validation(priceField)} currency={currencyInput} value={enteredPrice}
                onValueChange={value => setPrices(current => ({ ...current, [priceField]: value }))}
                label={domain ? 'Purchase amount' : pricingModel === 'fixed' ? 'Fixed price for the billing cycle' : 'Unit price'} name={priceField}
                billingCycle={pricingModel === 'fixed' ? billingCycle : undefined} required={required}/>
            <label>{embedded ? 'Purchase currency' : 'Currency'}
                <input {...validation('currency')} name="currency" value={currencyInput} onChange={event => setCurrencyInput(event.target.value.toUpperCase())}
                    autoCapitalize="characters" maxLength={3} pattern={required ? '[A-Za-z]{3}' : undefined} required={required}/>
            </label>
        </div>
        {!embedded && !domain && <label>Billing cycle
            <select name="billingCycle" value={billingCycle} required onChange={event => setBillingCycle(event.target.value)}>
                <option value="">Select a billing cycle</option>
                {subscriptionBillingOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
        </label>}
        {billingCycle === 'other_multi_year' && (embedded ? <label>Billing duration in months
            <input {...validation('billingMonths')} type="number" name="billingMonths" inputMode="numeric" step="1" defaultValue={saved.billingMonths ?? ''}/>
        </label> : <BillingMonthsField savedMonths={saved.billingMonths}/>)}
        </>}
        {preparation || simplify ? <details className="subscription-form-section"><summary>Optional financial terms</summary>
            <div className="subscription-form-section-fields">{adjustments}</div>
        </details> : adjustments}
        {domain ? <input type="hidden" name="effectiveFrom" value={item.startDate ?? ''}/> : <div className="subscription-form-row">
            <label>Effective date (UTC)
                <input {...validation('effectiveFrom')} name="effectiveFrom" type="date" max={required ? today : undefined} defaultValue={saved.effectiveFrom ?? ''} required={required}/>
            </label>
            {recurring && !embedded && <label>Renewal date (UTC)
                <input name="renewalDate" type="date" min={today} defaultValue={item.renewalDate ?? ''} required/>
            </label>}
        </div>}
        {!embedded && <dl className="admin-records-details">
            {[
                [domain ? 'Registration date' : 'Subscription start date', item.startDate],
                [domain ? 'Expiry date' : 'Subscription end date', item.endDate],
                ...(domain ? [['Renewal date', item.renewalDate], ['Billing cycle', subscriptionBillingLabel(item.billingCycle)],
                    ['Owner', item.ownerName]] : [['Maximum allowed users', item.maximumAllowedUsers]]),
                ['Billing start date', item.billingStartDate],
                ['Purchase order number', item.purchaseOrderNumber],
            ].filter(([, value]) => value != null).map(([label, value]) =>
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>}
        <label>Purchase reference or reason
            <input {...validation('reason')} name="reason" required={required} maxLength={255} defaultValue={saved.reason ?? ''}/>
        </label>
        <label className="subscription-purchase-verification">
            <input {...validation('verified')} name="verified" type="checkbox" required={required} defaultChecked={!domain && saved.verified === true}/>
            {domain ? 'I verified the supplier invoice, purchase amount, registration and expiry dates, and domain ownership.'
                : seatless ? 'I verified the fixed service purchase against the applicable contract or invoice.'
                    : 'I verified the purchase details against the actual contract or invoice and confirmed the quantity represents distinct purchased seats.'}
        </label>
        {currentPreview?.error && <p role="alert">{currentPreview.error}</p>}
        {currentPreview?.cost && <dl className="admin-records-details" aria-label="Opening cost preview">
            {currentPreview.cost.discountAmount != null && <div><dt>Discount amount</dt>
                <dd>{formatSubscriptionMoney(currentPreview.cost.currency, currentPreview.cost.discountAmount)}</dd></div>}
            {currentPreview.cost.taxAmount != null && <div><dt>Tax amount</dt>
                <dd>{formatSubscriptionMoney(currentPreview.cost.currency, currentPreview.cost.taxAmount)}</dd></div>}
            <div><dt>Preview purchase total including tax</dt><dd>{formatSubscriptionMoney(currentPreview.cost.currency, currentPreview.cost.totalAmount,
                billingCycle, currentPreview.billingMonths) ?? '\u2014'}</dd></div>
            {currentPreview.cost.monthlyEquivalent != null && <div><dt>Preview monthly equivalent before tax</dt>
                <dd>{formatSubscriptionMoney(currentPreview.cost.currency, currentPreview.cost.monthlyEquivalent, 'monthly')}</dd></div>}
        </dl>}
        <div className="admin-records-actions">
            <button type="button" className="admin-records-button" onClick={previewCost}
                disabled={disabled || !canPreview || currentPreview?.loading}>{currentPreview?.loading ? 'Previewing cost...' : 'Preview cost'}</button>
        </div>
        {!canPreview && <p className="subscription-form-hint">Save the draft once to preview the server-calculated cost.</p>}
    </div>;
}

export function SubscriptionOpeningPurchase({
    item, types, saving, setSaving, onClose, onReload, onSaved, handleSessionError, submission = false, domain = false,
    seatless = domain, preparation = false, approvalAvailable = true, actions, workspace,
}) {
    const [error, setError] = useState(null);
    const pending = useRef(false);
    const choices = types.items ?? [];
    const imported = item.importedPurchase === true;
    const [enteredPurchase, setEnteredPurchase] = useState(() => item.purchaseDraft ?? {});
    const { canActivate, canSubmit, confirmsWithoutReview, blocker } = openingPurchaseActions(actions, imported, workspace, enteredPurchase);
    const submitForReview = domain && preparation ? !canActivate : submission;
    const actionAllowed = submitForReview ? canSubmit && (!domain || !confirmsWithoutReview) : canActivate;
    const canSubmitPurchase = (domain || approvalAvailable) && actionAllowed && (seatless || choices.length > 0);
    const submitLabel = submitForReview && !confirmsWithoutReview ? 'Submit for Approval'
        : submitForReview && !domain ? 'Confirm Purchase' : domain ? 'Verify & Activate' : 'Save & Activate';
    const reloadRequired = error?.status === 409 ||
        ['SUBSCRIPTION_ACTIVATION_UNCONFIRMED', 'SUBSCRIPTION_APPROVAL_UNCONFIRMED'].includes(error?.code);

    async function submit(event) {
        event.preventDefault();
        if (pending.current || !canSubmitPurchase || reloadRequired) return;
        setError(null);
        const requirement = openingDraftRequirement(domain ? { ...item, billingStartDate: item.billingStartDate ?? item.startDate } : item)
            || (domain && !item.billingCycle ? 'Choose the billing cycle in Edit Domain.' : null)
            || (domain && !(item.billingCycle === 'one_time' ? item.endDate : item.renewalDate)
                ? 'Enter the actual expiry or renewal date in Edit Domain.' : null);
        if (requirement) {
            setError({ message: requirement + ' Save those details in the draft editor first.' });
            return;
        }
        const fields = new FormData(event.currentTarget);
        const value = name => String(fields.get(name) ?? '').trim();
        const usingSourceCycle = !fields.has('billingCycle') && item.openingPurchase;
        const billingCycle = domain ? item.billingCycle : usingSourceCycle ? item.openingPurchase.billingCycle : value('billingCycle');
        const { purchase, error: invalid } = readOpeningPurchase(value, {
            seatless, choices, has: name => fields.has(name), planName: value('planName'), billingCycle, domain,
            renewalDate: domain ? item.renewalDate : value('renewalDate'), maximumAllowedUsers: item.maximumAllowedUsers, startDate: item.startDate, endDate: item.endDate,
        });
        if (invalid) {
            setError({ message: invalid });
            return;
        }
        pending.current = true;
        setSaving(true);
        try {
            const save = submitForReview ? subscriptionApi.submitForApproval : subscriptionApi.activateLicensePurchase;
            const result = await save(item.id, { revision: item.revision, ...purchase });
            onSaved(result, domain ? (submitForReview ? 'submit' : 'activate') : undefined);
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
        <PurchaseReadiness readiness={item.purchaseReadiness} missingOnly submissionOnly={submission && !domain}/>
        <fieldset className="subscription-form-fields" disabled={saving || reloadRequired}>
            <OpeningPurchaseFields item={item} types={types} seatless={seatless} preparation={preparation}
                submission={submission} domain={domain} handleSessionError={handleSessionError} disabled={saving || reloadRequired}
                onDraftChanged={setEnteredPurchase}/>
        </fieldset>
        {!domain && !approvalAvailable && <p role="status">Finance approval configuration and submission access are required. The subscription stays in Draft.</p>}
        {(blocker || ((domain || approvalAvailable) && !actionAllowed)) && <p role="status">
            {blocker ?? (domain ? (confirmsWithoutReview ? 'An authorized IT Admin can verify and activate this purchase.'
                : 'Purchase approval configuration and submission access are required.')
                : 'Use the applicable purchase action from the Draft editor.')}</p> }
        {error && <div className="subscription-form-error" role="alert">
            <p>{error.message}</p>
            {reloadRequired && <button type="button" className="admin-records-button" onClick={onReload}>Reload subscription</button>}
        </div>}
        <div className="admin-records-actions">
            <button type="submit" className="admin-records-button admin-records-primary"
                disabled={saving || !canSubmitPurchase || reloadRequired}>{saving ? 'Saving\u2026' : submitLabel}</button>
            <button type="button" className="admin-records-button" onClick={onClose} disabled={saving}>Cancel</button>
        </div>
    </form>;
}

export function DomainPurchaseActivation({ item, saving, setSaving, onClose, onSaved, handleSessionError }) {
    const [error, setError] = useState(null);
    const approved = item.purchaseApprovalStatus === 'approved';
    const pending = useRef(false);

    async function activate() {
        if (!approved || pending.current) return;
        pending.current = true;
        setSaving(true);
        setError(null);
        try {
            onSaved(await subscriptionApi.activateLicensePurchase(item.id, { revision: item.revision }), 'activate');
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not activate the domain.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <div className="subscription-form">
        <p><strong>{item.domainName ?? item.subscriptionName}</strong></p>
        <PurchaseReadiness readiness={item.purchaseReadiness} missingOnly/>
        {approved ? <p>Purchase approval is recorded. Activation enables renewal tracking.</p>
            : <p role="status">An authorized approver must approve the verified purchase in Requests before activation.</p>}
        {error && <p className="subscription-form-error" role="alert">{error}</p>}
        <div className="admin-records-actions">
            {approved && <button type="button" className="admin-records-button admin-records-primary"
                onClick={activate} disabled={saving}>{saving ? 'Activating...' : 'Verify & Activate'}</button>}
            <button type="button" className="admin-records-button" disabled={saving} onClick={onClose}>Close</button>
        </div>
    </div>;
}
