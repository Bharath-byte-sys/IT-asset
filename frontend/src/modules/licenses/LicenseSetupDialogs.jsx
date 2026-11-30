import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client.js';
import { licenseSetupApi } from '../../api/license-setup.api.js';
import { PagedSelect } from '../../components/common/PagedSelect.jsx';
import { statusLabel, subscriptionCycles } from '../admin/records/subscriptionPresentation.js';
import { FinancialDetails } from '../finance/FinancialDetails.jsx';
import { BillingMonthsField, ExchangeTermsFields, readExchangeTerms } from '../finance/FinanceInputFields.jsx';

const titles = { pool: 'Add License Pool', type: 'Add License Type', editType: 'Edit License Type', capacity: 'Revise License Pool Capacity' };
const adjustmentInputs = [['discountAmount', 'Discount amount'], ['taxPercentage', 'Tax percentage']];
const savedAmounts = [
    ...adjustmentInputs, ['taxAmount', 'Tax amount'], ['totalAmount', 'Total amount'], ['monthlyEquivalent', 'Monthly equivalent'],
];
const cycleNames = Object.fromEntries(subscriptionCycles);
const outdated = ['SUBSCRIPTION_SAVE_CONFLICT', 'LICENSE_TYPE_INELIGIBLE', 'LICENSE_POOL_SUBSCRIPTION_INELIGIBLE',
    'LICENSE_SETUP_CONFLICT', 'LICENSE_SETUP_DUPLICATE', 'LICENSE_SETUP_EVIDENCE_REQUIRED', 'SUBSCRIPTION_NOT_FOUND',
    'LICENSE_SETUP_UNCONFIRMED', 'LICENSE_CAPACITY_REVISION_CONFLICT', 'LICENSE_POOL_CONFIRMED_QUANTITY', 'FORBIDDEN'];

function TypeFields({ type }) {
    const model = useId();
    return <div className="license-setup-fields">
        <label>License type code<input name="code" defaultValue={type?.code} required={!type} readOnly={Boolean(type)} maxLength={50}/></label>
        <label>License type name<input name="name" defaultValue={type?.name} required
            readOnly={type?.canRename === false} maxLength={100}/></label>
        <label htmlFor={model}>Assignment model</label>
        <select id={model} name="exclusive" defaultValue={type ? (type.isExclusive ? 'yes' : 'no') : ''}
            required={!type} disabled={Boolean(type)}>
            <option value="" disabled>Select an assignment model</option>
            <option value="yes">Exclusive</option>
            <option value="no">Non-exclusive</option>
        </select>
        <label>Description<textarea name="description" defaultValue={type?.description ?? ''} rows={3} maxLength={1000}/></label>
        {type && <label>Status
            <select name="status" defaultValue={type.status}>
                <option value="active">Active</option>
                <option value="inactive" disabled={type.status === 'active' && type.canDeactivate === false}>Inactive</option>
            </select>
        </label>}
    </div>;
}

function PoolFields({ draft, subscription, types, confirmed, update, handleSessionError }) {
    const typeId = useId();
    return <div className="license-setup-fields">
        <PagedSelect label="Subscription" name="subscriptionId" placeholder="Select a subscription"
            load={licenseSetupApi.subscriptionOptions} selected={subscription} required
            optionLabel={item => `#${item.id} / ${item.name} / ${statusLabel(item.status)}`}
            onChange={item => update({ subscription: item, typeId: '', quantity: '', boundary: false })}
            handleSessionError={handleSessionError}/>
        <label>Saved vendor<input readOnly value={subscription?.vendorName ?? ''}/></label>
        <label>Saved product<input readOnly value={subscription?.productName ?? ''}/></label>
        {subscription?.status === 'draft' &&
            <p>Employee allocation becomes available when this subscription is Active and eligible.</p>}
        <label htmlFor={typeId}>License type</label>
        <select id={typeId} name="typeId" value={draft.typeId} required
            onChange={event => update({ typeId: event.target.value })}>
            <option value="" disabled>Select a license type</option>
            {types.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
        </select>
        <label>{confirmed == null ? 'Confirmed purchased quantity' : 'Purchased quantity'}
            <input type="number" name="quantity" inputMode="numeric" min="1" max="4294967295" step="1"
                value={confirmed ?? draft.quantity} readOnly={confirmed != null} required
                onChange={event => update({ quantity: event.target.value })}/>
        </label>
        {confirmed != null ? <p>Quantity comes from the subscription's confirmed current period.</p>
            : subscription && <p>Enter the purchased seat quantity confirmed by the purchase records.</p>}
        {subscription?.requiresEvidenceConfirmation && <>
            {subscription.requiredEvidence && <p>{subscription.requiredEvidence}</p>}
            <label className="license-setup-verification">
                <input type="checkbox" name="contractBoundaryVerified" checked={draft.boundary} required
                    onChange={event => update({ boundary: event.target.checked })}/>
                I confirmed the seated entitlement and contract boundary for this subscription.
            </label>
        </>}
    </div>;
}

function CapacityFields({ pool, revisionDate, handleSessionError }) {
    const period = pool.confirmedFinancialPeriod;
    const [pricingModel, setPricingModel] = useState('');
    const [billingCycle, setBillingCycle] = useState('');
    const fixed = (pricingModel || period.pricingModel) === 'fixed';
    const termLabel = cycleNames[period.billingCycle];
    const savedPrice = pricingModel && pricingModel !== period.pricingModel ? '' : period.unitPrice ?? '';
    return <div className="license-setup-fields">
        <p>{pool.subscriptionName} / {pool.licenseTypeName}</p>
        <p>{pool.reservedQuantity} occupied seats. The current financial period ends before the new one starts.</p>
        <dl className="admin-records-details license-capacity-period">
            <div><dt>Saved purchased quantity</dt><dd>{period.quantity}</dd></div>
            <div><dt>Saved effective date</dt><dd>{period.effectiveFrom}</dd></div>
            <div><dt>Currency</dt><dd>{period.currency}</dd></div>
            {termLabel && <div><dt>Saved billing cycle</dt><dd>{termLabel}</dd></div>}
            {period.renewalDate && <div><dt>Saved renewal date</dt><dd>{period.renewalDate}</dd></div>}
            {period.unitPrice != null && <div>
                <dt>{period.pricingModel === 'fixed' ? 'Saved fixed price' : 'Saved unit price'}</dt><dd>{period.unitPrice}</dd>
            </div>}
            {savedAmounts.map(([key, label]) => period[key] != null && <div key={key}>
                <dt>{'Saved ' + label.toLowerCase()}</dt><dd>{period[key]}</dd>
            </div>)}
        </dl>
        <FinancialDetails poolId={pool.id} label="Current financial details" handleSessionError={handleSessionError}
            showHistory={false} showRecognitionPreview={false}/>
        <label>New purchased quantity
            <input type="number" name="purchasedQuantity" inputMode="numeric" required step="1" max="2147483647"
                min={Math.max(1, pool.reservedQuantity)}/>
        </label>
        <p>Enter the saved quantity if only the price or billing term is changing.</p>
        <label>Effective date (UTC)<input type="date" name="effectiveFrom" value={revisionDate} readOnly required/></label>
        <label>Pricing model
            <select name="pricingModel" value={pricingModel} onChange={event => setPricingModel(event.target.value)}>
                <option value="">Use saved pricing model</option>
                <option value="per_seat">Per seat</option>
                <option value="fixed">Fixed price</option>
            </select>
        </label>
        <label>{fixed ? 'Fixed price for the billing cycle' : 'Unit price'}
            <input key={fixed ? 'fixedPrice' : 'unitPrice'} name={fixed ? 'fixedPrice' : 'unitPrice'} inputMode="decimal"
                maxLength={15} defaultValue={savedPrice} required/>
        </label>
        {adjustmentInputs.map(([key, label]) => <label key={key}>{label}
            <input name={key} inputMode="decimal" maxLength={24} defaultValue={period[key] ?? ''}/>
        </label>)}
        <label>Billing cycle
            <select name="billingCycle" value={billingCycle} onChange={event => setBillingCycle(event.target.value)}>
                <option value="">Keep saved billing term</option>
                {subscriptionCycles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
        </label>
        {billingCycle === 'other_multi_year' && <BillingMonthsField savedMonths={period.billingMonths}/>}
        {billingCycle && billingCycle !== 'one_time' && <label>Renewal date (UTC)
            <input name="renewalDate" type="date" min={revisionDate} max={period.serviceEnd ?? undefined}
                defaultValue={period.renewalDate ?? ''} required/>
        </label>}
        <ExchangeTermsFields currency={period.currency} period={period}/>
        <p>Tax, total, and the applicable monthly equivalent are calculated when you save.</p>
        <label>Reason<textarea name="reason" rows={3} required maxLength={255}/></label>
    </div>;
}

export function LicenseSetupDialog({ mode, pool, type, data, loading, loadError, onClose, onReload, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const pending = useRef(false);
    const heading = useId();
    const [inlineType, setInlineType] = useState(false);
    const [createdType, setCreatedType] = useState(null);
    const [draft, setDraft] = useState({ subscription: null, typeId: '', quantity: '', boundary: false });
    const [optionsVersion, setOptionsVersion] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const subscription = draft.subscription;
    const existing = new Set((subscription?.existingLicenseTypeIds ?? []).map(String));
    const currentTypes = data?.types ?? [];
    const types = (createdType && !currentTypes.some(type => type.id === createdType.id)
        ? [...currentTypes, createdType] : currentTypes)
        .filter(type => type.status === 'active' && !existing.has(String(type.id)));
    const savedQuantity = subscription?.confirmedPurchasedQuantity;
    const confirmed = Number.isSafeInteger(savedQuantity) && savedQuantity > 0 ? savedQuantity : null;
    const editingType = mode === 'editType';
    const showTypeForm = mode === 'type' || editingType || inlineType;
    const canSave = editingType ? data?.actions.editType && type?.editable
        : showTypeForm ? data?.actions.createType : mode === 'pool' ? data?.actions.create
            : data?.actions.revise && pool?.canRevise && pool?.confirmedFinancialPeriod;
    const stale = outdated.includes(error?.code) || (error instanceof ApiError && (error.status == null || error.status >= 500));
    const controlsDisabled = saving || loading || !!loadError || stale || !canSave;

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        if (!pending.current) onClose();
    }

    function update(patch) {
        setDraft(current => ({ ...current, ...patch }));
    }

    function toggleType(next) {
        setInlineType(next);
        setError(null);
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current || controlsDisabled) return;
        const values = new FormData(event.currentTarget);
        const text = name => String(values.get(name) ?? '').trim();
        pending.current = true;
        setSaving(true);
        setError(null);
        try {
            if (editingType) {
                await licenseSetupApi.updateType(type.id, {
                    name: text('name'), description: text('description') || null, status: text('status'),
                });
                onSaved('License type updated.');
            } else if (showTypeForm) {
                const item = await licenseSetupApi.createType({ code: text('code'), name: text('name'),
                    isExclusive: text('exclusive') === 'yes', description: text('description') });
                if (inlineType) {
                    setCreatedType(item);
                    update({ typeId: String(item.id) });
                    toggleType(false);
                    onReload();
                } else onSaved('License type saved.');
            } else if (mode === 'pool') {
                const licenseTypeId = Number(draft.typeId);
                if (!subscription || !types.some(type => Number(type.id) === licenseTypeId)) {
                    throw new Error('Choose a current subscription and an active license type.');
                }
                const purchasedQuantity = confirmed ?? Number(draft.quantity);
                if (!Number.isSafeInteger(purchasedQuantity) || purchasedQuantity < 1 || purchasedQuantity > 4294967295) {
                    throw new Error('Enter a positive whole purchased quantity.');
                }
                if (subscription.requiresEvidenceConfirmation && !draft.boundary) {
                    throw new Error('Confirm the seated entitlement and contract boundary.');
                }
                await licenseSetupApi.createPool({
                    subscriptionId: Number(subscription.id), subscriptionRevision: subscription.revision, licenseTypeId,
                    ...(confirmed == null && { purchasedQuantity, verified: true }),
                    ...(subscription.requiresEvidenceConfirmation && { contractBoundaryVerified: true }),
                }, purchasedQuantity);
                onSaved('License pool saved.');
            } else {
                const purchasedQuantity = Number(text('purchasedQuantity'));
                const billingCycle = text('billingCycle');
                const pricingModel = text('pricingModel');
                const period = pool.confirmedFinancialPeriod;
                const renewalDate = billingCycle === 'one_time' ? null : text('renewalDate');
                if (billingCycle && renewalDate !== null && renewalDate <= data.revisionDate) {
                    throw new Error('The renewal date must follow the effective date.');
                }
                const exchangeTerms = readExchangeTerms(text, period.currency);
                await licenseSetupApi.reviseCapacity(pool.id, {
                    revision: pool.revision, purchasedQuantity, effectiveFrom: data.revisionDate, reason: text('reason'),
                    ...(pricingModel && { pricingModel }),
                    ...(text('unitPrice') && { unitPrice: text('unitPrice') }),
                    ...(text('fixedPrice') && { fixedPrice: text('fixedPrice') }),
                    ...(billingCycle && { billingCycle, renewalDate }),
                    ...(billingCycle === 'other_multi_year' && { billingMonths: Number(text('billingMonths')) }),
                    ...exchangeTerms,
                    ...(text('discountAmount') && { discountAmount: text('discountAmount') }),
                    ...(text('taxPercentage') && { taxPercentage: text('taxPercentage') }),
                }, period.id);
                onSaved('Capacity and its financial revision were saved.');
            }
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    function reload() {
        setError(null);
        if (mode === 'pool') {
            update({ subscription: null, typeId: '', quantity: '', boundary: false });
            setOptionsVersion(current => current + 1);
        }
        onReload();
    }

    return <dialog ref={dialog} className="admin-records-dialog license-setup-dialog" aria-labelledby={heading}
        aria-busy={saving || loading || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close license setup"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>{inlineType ? titles.type : titles[mode]}</h2>
            <form onSubmit={submit}>
                <fieldset className="license-setup-fields" disabled={controlsDisabled}>
                    {showTypeForm && <TypeFields type={editingType ? type : undefined}/>}
                    {mode === 'pool' && !showTypeForm && data && <PoolFields key={optionsVersion} draft={draft} types={types}
                        subscription={subscription} confirmed={confirmed} update={update} handleSessionError={handleSessionError}/>}
                    {mode === 'capacity' && pool?.confirmedFinancialPeriod && data &&
                        <CapacityFields key={pool.revision} pool={pool} revisionDate={data.revisionDate}
                            handleSessionError={handleSessionError}/>}
                </fieldset>
                {mode === 'pool' && !showTypeForm && data?.actions.createType && <button type="button"
                    className="admin-records-button license-setup-inline-type" disabled={controlsDisabled}
                    onClick={() => toggleType(true)}>Add License Type</button>}
                {loading && <p role="status">Loading current setup...</p>}
                {!loading && !canSave && <p>{pool?.revisionUnavailableReason || 'This action is unavailable.'}</p>}
                {(error || loadError) && <p role="alert">{error?.message || loadError}</p>}
                <div className="admin-records-actions license-setup-actions">
                    {stale || loadError ? <button type="button" className="admin-records-button" onClick={reload}>Reload setup</button>
                        : <button type="submit" className="admin-records-button admin-records-primary" disabled={controlsDisabled}>
                            {saving ? 'Saving...' : showTypeForm ? 'Save License Type' : mode === 'pool' ? 'Save License Pool' : 'Save Capacity Revision'}
                        </button>}
                    <button type="button" className="admin-records-button" disabled={saving}
                        onClick={inlineType ? () => toggleType(false) : close}>{inlineType ? 'Back to pool' : 'Cancel'}</button>
                </div>
            </form>
        </div>
    </dialog>;
}
