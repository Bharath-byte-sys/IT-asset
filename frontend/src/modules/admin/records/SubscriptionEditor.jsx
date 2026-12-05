import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { organizationApi, subscriptionOrganizationApi } from '../../../api/organization.api.js';
import { licenseSetupApi } from '../../../api/license-setup.api.js';
import { domainsApi, subscriptionApi } from '../../../api/subscription.api.js';
import { SearchableSelect } from '../../../components/common/SearchableSelect.jsx';

import { SubscriptionMoneyInput, subscriptionAmountInputPattern } from './SubscriptionMoneyInput.jsx';
import { OpeningPurchaseFields, SubscriptionOpeningPurchase, openingDraftRequirement, openingPurchaseActions,
    readOpeningPurchase, readPurchaseDraft } from './SubscriptionOpeningPurchase.jsx';
import { costCenterLabel, productBillingCycle, statusLabel, subscriptionBillingOptions } from './subscriptionPresentation.js';
import { formatBuhLabel } from '../organization/organizationPages.js';

const scopeOptions = [
    ['unassigned', 'No organization scope'], ['organization', 'Organization-wide'],
    ['buh', 'BUH'], ['division', 'Division'], ['department', 'Department'],
];
const scopeDepth = { buh: 1, division: 2, department: 3 };
function scopeLookups(api) {
    return {
        listBuhs: api.listBuhs,
        listDivisions: (signal, buhId) => api.listDivisions(signal, { buhId: buhId || undefined }),
        listDepartments: (signal, path) => {
            const [buhId, divisionId] = path.split('/');
            return api.listDepartments(signal, { buhId: buhId || undefined, divisionId: divisionId || undefined });
        },
    };
}
const adminScopeLookups = scopeLookups(organizationApi);
const managerScopeLookups = scopeLookups(subscriptionOrganizationApi);
const getDraft = (signal, id) => subscriptionApi.getSubscription(id, signal);
const getDomainDraft = (signal, id) => domainsApi.getSubscription(id, signal);
async function loadActiveTypes(signal) {
    const types = await licenseSetupApi.listTypes(signal);
    return types.filter(type => type.status === 'active' && !/^DEMO-/iu.test(type.code ?? ''));
}
const idText = value => String(value ?? '');
const isActive = item => item.status?.toLowerCase() === 'active';
const hasId = (items, id) => items.some(item => idText(item.id) === id);

function withSavedScopeChoice(choices, id, labels) {
    if (!id || hasId(choices, id)) return choices;
    return [...choices, { id, ...labels }];
}

function useChoices(load, key, handleSessionError) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    useEffect(() => {
        if (!load) return;
        const controller = new AbortController();
        void load(controller.signal, key).then(items => {
            if (!controller.signal.aborted) setResult({ load, key, attempt, items });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ load, key, attempt, error: error.message || 'The request failed.' });
            }
        });
        return () => controller.abort();
    }, [load, key, attempt, handleSessionError]);
    const current = result?.load === load && result?.key === key && result?.attempt === attempt ? result : null;
    return { items: current?.items, error: current?.error, loading: Boolean(load && !current), retry: () => setAttempt(value => value + 1) };
}

function ChoiceError({ choice, label }) {
    return choice.error && <div className="subscription-form-error" role="alert">
        <p>{label} could not load. {choice.error}</p>
        <button type="button" className="admin-records-button" onClick={choice.retry}>Retry</button>
    </div>;
}

function ScopeSelect({ label, value, onChange, options, choice, name, placeholder, enabled = true, required = true }) {
    return <label>{label}
        <select required={required} value={value} disabled={!enabled || !choice.items}
            onChange={event => onChange(event.target.value)}>
            <option value="">{choice.loading && enabled ? 'Loading…' : placeholder}</option>
            {enabled && options.map(item => <option key={item.id} value={item.id}>{name(item)}</option>)}
        </select>
    </label>;
}

const generalFields = {
    description: ['Subscription description', 10000],
    subscriptionReferenceId: ['Subscription reference ID', 100],
    externalVendorAccountId: ['External vendor account ID', 255],
    vendorPortalUrl: ['Vendor portal URL', 2048, 'url'],
    internalNotes: ['Internal notes', 10000],
};
const termFields = {
    planName: ['Plan name', 255],
    billingStartDate: ['Billing start date', null, 'date'],
    startDate: ['Subscription start date', null, 'date'],
    endDate: ['Subscription end date', null, 'date'],
    renewalDate: ['Renewal date', null, 'date'],
    renewalNoticeDays: ['Renewal notice period (days)', null, 'number'],
    maximumAllowedUsers: ['Maximum allowed users', null, 'number'],
    purchaseOrderNumber: ['Purchase order number', 100],
};
const contactFields = [
    ['ownerEmployeeId', 'Subscription owner', 'owners'],
    ['responsibleManagerUserId', 'Responsible IT manager', 'responsibleManagers'],
];

function CommercialInput({ name, definition, fields, update, savedValue }) {
    const [label, maxLength, type = 'text'] = definition;
    const props = { value: fields[name], onChange: event => update(name, event.target.value) };
    return <label>{label}
        {['description', 'internalNotes'].includes(name) ? <textarea {...props} rows={2} maxLength={maxLength}/>
            : <input {...props} type={type} maxLength={maxLength ?? undefined}
                {...(type === 'number' && { min: name === 'maximumAllowedUsers' ? 1 : 0,
                    max: name === 'renewalNoticeDays' ? Math.max(365, Number(savedValue ?? 0)) : 4294967295, step: 1 })}/>}
    </label>;
}

function CatalogSelect({ api, kind, parentField, parentId, ...props }) {
    const load = useCallback((signal, criteria) => api.catalogChoices(signal, {
        ...criteria, kind, ...(parentField && { [parentField]: parentId }),
    }), [api, kind, parentField, parentId]);
    return <SearchableSelect {...props} load={load}/>;
}

// Subscriptions group optional details into collapsed sections; domains keep their open fieldsets.
function FormSection({ title, collapsible, children }) {
    return collapsible
        ? <details className="subscription-form-section">
            <summary>{title}</summary>
            <div className="subscription-form-section-fields">{children}</div>
        </details>
        : <fieldset className="subscription-cost-fields"><legend>{title}</legend>{children}</fieldset>;
}

// The API accepts any three-letter code; offer common ones and keep any other code reachable.
const commonCurrencies = ['INR', 'USD'];
const OTHER_CURRENCY = 'other';

function CurrencySelect({ label, value, onChange }) {
    const code = value.trim().toUpperCase();
    const [other, setOther] = useState(() => code !== '' && !commonCurrencies.includes(code));
    const choice = other ? OTHER_CURRENCY : code;
    return <div className="subscription-currency">
        <label>{label}
            <select value={choice} onChange={event => {
                const next = event.target.value;
                setOther(next === OTHER_CURRENCY);
                onChange(next === OTHER_CURRENCY ? (commonCurrencies.includes(code) ? '' : code) : next);
            }}>
                <option value="">Not set</option>
                {commonCurrencies.map(currency => <option key={currency} value={currency}>{currency}</option>)}
                <option value={OTHER_CURRENCY}>Other…</option>
            </select>
        </label>
        {other && <label>Other currency code
            <input value={value} maxLength={3} placeholder="e.g. NZD" autoComplete="off"
                onChange={event => onChange(event.target.value.toUpperCase())}/>
        </label>}
    </div>;
}

function namedOption(id, field, value) {
    return id == null ? null : { id, [field]: value ?? 'Saved selection' };
}

function commercialPayload(fields, item, includeTerm) {
    const payload = {};
    const textFields = includeTerm ? { ...generalFields, ...termFields } : generalFields;
    for (const [name, [, , type]] of Object.entries(textFields)) {
        const previous = idText(item?.[name]);
        if (fields[name] === previous) continue;
        const value = fields[name].trim();
        if (value !== previous) payload[name] = value && type === 'number' ? Number(value) : value || null;
    }
    for (const [name] of contactFields) {
        if (fields[name] !== idText(item?.[name])) payload[name] = fields[name] ? Number(fields[name]) : null;
    }
    if (includeTerm && fields.autoRenewal !== idText(item?.autoRenewal)) {
        payload.autoRenewal = fields.autoRenewal === 'true';
    }
    return payload;
}

function initialDraft(item) {
    const cost = item?.sourceCost;
    return {
        ...Object.fromEntries([...Object.keys(generalFields), ...Object.keys(termFields), 'autoRenewal',
            ...contactFields.map(([name]) => name)].map(name => [name, idText(item?.[name])])),
        subscriptionName: item?.subscriptionName ?? '',
        vendorId: idText(item?.vendorId),
        vendorIdChoice: namedOption(item?.vendorId, 'vendorName', item?.vendorName),
        productId: idText(item?.productId),
        productIdChoice: namedOption(item?.productId, 'productName', item?.productName),
        ownerEmployeeIdChoice: namedOption(item?.ownerEmployeeId, 'fullName', item?.ownerName),
        responsibleManagerUserIdChoice: namedOption(item?.responsibleManagerUserId, 'fullName', item?.responsibleManagerName),
        billingCycle: item?.billingCycle ?? '',
        billingCycleEdited: false,
        scopeType: item?.scopeType ?? 'unassigned',
        buhId: idText(item?.buhId ?? (item?.scopeType === 'buh' ? item.scopeId : null)),
        divisionId: idText(item?.divisionId ?? (item?.scopeType === 'division' ? item.scopeId : null)),
        departmentId: idText(item?.departmentId ?? (item?.scopeType === 'department' ? item.scopeId : null)),
        costCenterId: idText(item?.costCenterId),
        costCenterIdChoice: item?.costCenterId == null ? null : {
            id: item.costCenterId, costCenterName: item.costCenterName, costCenterCode: item.costCenterCode,
            status: item.costCenterStatus, archived: item.costCenterArchived,
        },
        currency: cost?.currency ?? '',
        monthlyAmount: idText(cost?.monthlyAmount),
        equivalentCurrency: cost?.equivalentCurrency ?? '',
        equivalentAmount: idText(cost?.equivalentAmount),
    };
}

function DraftFields({ item: loadedItem, domain, saving, setSaving, onClose, onSaved, onDraftPersisted, handleSessionError, workspace,
    purchaseActions }) {
    // After Submit or Activate saves the draft, later attempts update that saved draft instead of creating another.
    const [persisted, setPersisted] = useState(null);
    const item = persisted ?? loadedItem;
    const [fields, setFields] = useState(() => initialDraft(item));
    const [error, setError] = useState('');
    const [busyIntent, setBusyIntent] = useState('');
    const [enteredPurchase, setEnteredPurchase] = useState(() => item?.purchaseDraft ?? {});
    const pending = useRef(false);
    // §7.4: one form saves the draft, submits it for approval or activates it, as status, role and policy allow.
    const imported = item?.importedPurchase === true;
    const purchasable = (item == null || item.status === 'draft') && item?.isDemo !== true && item?.isDemoLicense !== true;
    const canPrepare = purchasable && purchaseActions?.preparePurchase === true;
    const openingActions = openingPurchaseActions(purchaseActions, imported, workspace, enteredPurchase);
    const canSubmit = purchasable && openingActions.canSubmit;
    const canActivate = purchasable && openingActions.canActivate;
    const { confirmsWithoutReview, blocker } = openingActions;
    const showPurchase = canPrepare || (purchasable && (purchaseActions?.submit === true || purchaseActions?.activate === true));
    const seatless = domain || item?.seatlessPurchase === true;
    const types = useChoices(showPurchase && !seatless ? loadActiveTypes : null, undefined, handleSessionError);
    const { vendorId, productId, scopeType, buhId, divisionId, departmentId, costCenterId } = fields;
    const metadataOnly = item?.status === 'active';
    const depth = metadataOnly ? 0 : scopeDepth[scopeType] ?? 0;
    const scopeId = [null, buhId, divisionId, departmentId][depth];
    const keepsScope = Boolean(scopeId && scopeType === item?.scopeType && scopeId === idText(item.scopeId));
    // Older drafts can have a saved leaf with no parent.
    const savedUnownedScope = keepsScope && depth >= 2 && !buhId && item.buhId == null;
    const savedOrphanDepartment = savedUnownedScope && depth === 3 && !divisionId && item.divisionId == null;
    const shouldListDivisions = depth >= 2 && (buhId || (savedUnownedScope && divisionId));
    const shouldListDepartments = depth === 3 && ((divisionId && (buhId || savedUnownedScope)) || savedOrphanDepartment);
    const api = domain ? domainsApi : subscriptionApi;
    const lookups = workspace === 'manager' ? managerScopeLookups : adminScopeLookups;
    const buhs = useChoices(depth ? lookups.listBuhs : null, undefined, handleSessionError);
    const divisions = useChoices(shouldListDivisions ? lookups.listDivisions : null, buhId, handleSessionError);
    const departments = useChoices(shouldListDepartments ? lookups.listDepartments : null, buhId + '/' + divisionId, handleSessionError);
    const activeBuhs = (buhs.items ?? []).filter(isActive);
    const activeDivisions = (divisions.items ?? []).filter(division => hasId(activeBuhs, buhId)
        && idText(division.buh?.id) === buhId && isActive(division));
    const activeDepartments = (departments.items ?? []).filter(department => hasId(activeDivisions, divisionId)
        && idText(department.buh?.id) === buhId && idText(department.division?.id) === divisionId && isActive(department));

    // Keep saved details visible even if their organization records are no longer in the lookups.
    const eligibleBuhs = keepsScope ? withSavedScopeChoice(activeBuhs, buhId, {
        name: formatBuhLabel({ code: item.buhCode, headName: item.buhHeadName, id: buhId }),
    }) : activeBuhs;
    const eligibleDivisions = keepsScope ? withSavedScopeChoice(activeDivisions, divisionId, {
        divisionName: item.divisionName || 'Division ' + divisionId,
    }) : activeDivisions;
    const eligibleDepartments = keepsScope ? withSavedScopeChoice(activeDepartments, departmentId, {
        departmentName: item.departmentName || 'Department ' + departmentId,
    }) : activeDepartments;
    const buhValid = savedUnownedScope || hasId(eligibleBuhs, buhId);
    const divisionValid = savedOrphanDepartment || hasId(eligibleDivisions, divisionId);
    const canChooseCostCenter = !domain && depth === 3 && hasId(activeDepartments, departmentId);
    const keepsCostCenter = keepsScope && costCenterId === idText(item.costCenterId);
    function selectChoice(name, option) {
        update(name, idText(option?.id), option);
    }

    function update(name, value, option) {
        setFields(current => {
            const useDefault = !item && !current.billingCycleEdited;
            const product = name === 'productId' ? option : null;
            const billingCycle = name === 'billingCycle' ? value
                : useDefault && product ? productBillingCycle(product)
                    : useDefault && name === 'vendorId' ? '' : current.billingCycle;
            return {
                ...current, [name]: value, billingCycle,
                ...(option !== undefined && { [name + 'Choice']: option }),
                billingCycleEdited: name === 'billingCycle' || current.billingCycleEdited,
                ...(name === 'vendorId' && { productId: '', productIdChoice: null }),
                ...(billingCycle === 'one_time' && current.billingCycle !== 'one_time' && {
                    renewalDate: '', autoRenewal: 'false', renewalNoticeDays: '',
                }),
                ...(name === 'scopeType' ? { buhId: '', divisionId: '', departmentId: '' } : {}),
                ...(name === 'buhId' ? { divisionId: '', departmentId: '' } : {}),
                ...(name === 'divisionId' ? { departmentId: '' } : {}),
                ...(['scopeType', 'buhId', 'divisionId', 'departmentId'].includes(name) && {
                    costCenterId: '', costCenterIdChoice: null,
                }),
            };
        });
    }

    const scopeValid = !depth || (buhValid && (depth < 2 || divisionValid)
        && (depth < 3 || hasId(eligibleDepartments, departmentId)));
    const ready = metadataOnly || Boolean(vendorId && productId && scopeValid
        && (!costCenterId || canChooseCostCenter || keepsCostCenter));
    async function submit(event) {
        event.preventDefault();
        if (pending.current || !ready) return;
        const intent = event.nativeEvent?.submitter?.value || 'draft';
        if ((intent === 'submit' && !canSubmit) || (intent === 'activate' && !canActivate)) return;
        setError('');
        const subscriptionName = fields.subscriptionName.trim();
        const currency = fields.currency.trim().toUpperCase();
        const monthlyAmount = fields.monthlyAmount.trim();
        const equivalentCurrency = fields.equivalentCurrency.trim().toUpperCase();
        const equivalentAmount = fields.equivalentAmount.trim();
        if (!subscriptionName) {
            setError(domain ? 'Enter a domain name.' : 'Enter a subscription name.');
            return;
        }
        const hasCost = [currency, monthlyAmount, equivalentCurrency, equivalentAmount].some(Boolean);
        const validCurrency = value => /^[A-Z]{3}$/.test(value);
        if (!metadataOnly && hasCost && (!validCurrency(currency) || !subscriptionAmountInputPattern.test(monthlyAmount)
            || ((equivalentCurrency || equivalentAmount) && (!validCurrency(equivalentCurrency)
                || equivalentCurrency === currency || !subscriptionAmountInputPattern.test(equivalentAmount))))) {
            setError('Enter a three-letter currency and monthly amount. An optional equivalent needs a different currency and amount.');
            return;
        }
        const values = showPurchase ? new FormData(event.currentTarget) : null;
        const purchaseDraft = values ? readPurchaseDraft(values, item?.purchaseDraft) : null;
        let purchase = null;
        if (intent !== 'draft') {
            const requirement = openingDraftRequirement(fields);
            if (requirement) {
                setError(requirement);
                return;
            }
            const value = name => String(values.get(name) ?? '').trim();
            const usingWorkbookPrice = item?.openingPurchase && purchaseDraft.sourceMode === 'workbook'
                && value('pricingModel') !== 'per_seat';
            const result = readOpeningPurchase(value, {
                seatless, choices: types.items ?? [], has: name => values.has(name), planName: fields.planName.trim(),
                billingCycle: usingWorkbookPrice ? item.openingPurchase.billingCycle : fields.billingCycle,
                renewalDate: fields.renewalDate, maximumAllowedUsers: fields.maximumAllowedUsers.trim(),
                startDate: fields.startDate, endDate: fields.endDate,
            });
            if (result.error) {
                setError(result.error);
                return;
            }
            purchase = result.purchase;
        }
        const commercial = commercialPayload(fields, item, !metadataOnly);
        if (metadataOnly && !Object.keys(commercial).length) {
            onClose();
            return;
        }
        const payload = metadataOnly ? { ...commercial, revision: item.revision } : {
            subscriptionName, vendorId: Number(vendorId), productId: Number(productId), ...commercial,
            billingCycle: fields.billingCycle || null, scopeType, scopeId: depth ? Number(scopeId) : null,
            ...(!domain && (costCenterId || item?.costCenterId != null) && { costCenterId: costCenterId ? Number(costCenterId) : null }),
            sourceCost: hasCost ? { currency, monthlyAmount, ...(equivalentCurrency && { equivalentCurrency, equivalentAmount }) } : null,
            ...(purchaseDraft && { purchaseDraft }),
            ...(item?.revision && { revision: item.revision }),
        };
        pending.current = true;
        setSaving(true);
        setBusyIntent(intent);
        let saved = null;
        try {
            saved = metadataOnly ? await api.updateCommercialMetadata(item.id, payload)
                : item ? await api.updateDraft(item.id, payload) : await api.createDraft(payload);
            if (!purchase) {
                onSaved(saved, 'draft');
                return;
            }
            const draft = saved.item ?? saved;
            setPersisted(draft);
            const send = intent === 'activate' ? subscriptionApi.activateLicensePurchase : subscriptionApi.submitForApproval;
            onSaved(await send(draft.id, { revision: draft.revision, ...purchase }), intent);
        } catch (failure) {
            if (saved && purchase) onDraftPersisted?.(saved);
            if (!handleSessionError(failure)) {
                const action = intent === 'activate' || confirmsWithoutReview ? 'activated' : 'submitted for approval';
                setError(saved && purchase ? 'The draft was saved but could not be ' + action + '. ' + (failure.message || 'Try again.')
                    : failure.message || 'Could not save the subscription. Try again.');
            }
        } finally {
            pending.current = false;
            setSaving(false);
            setBusyIntent('');
        }
    }

    const field = (name, definitions = generalFields) => <CommercialInput key={name} name={name}
        definition={definitions[name]} fields={fields} update={update} savedValue={item?.[name]}/>;
    const collapsible = !domain;
    const billingCycleSelect = <label>Billing cycle
        <select value={fields.billingCycle} onChange={event => update('billingCycle', event.target.value)}>
            <option value="">Unknown</option>
            {subscriptionBillingOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
    </label>;

    // A browser cannot show a validation message inside a closed section, so open it first.
    function revealInvalid(event) {
        const section = event.target.closest('details');
        if (section && !section.open) section.open = true;
    }

    return <form className="subscription-form" onSubmit={submit} onInvalidCapture={revealInvalid}>
        <fieldset className="subscription-form-fields" disabled={saving}>
            {(!domain || metadataOnly) && <p className="subscription-form-status">Status: {statusLabel(item?.status ?? 'draft')}</p>}
            {!metadataOnly && <>
            <label>{domain ? 'Domain name' : 'Subscription name'}
                <input autoFocus required maxLength={255} value={fields.subscriptionName}
                    onChange={event => update('subscriptionName', event.target.value)}/>
            </label>
            <div className="subscription-form-row">
                <CatalogSelect api={api} kind="vendors" label="Vendor" placeholder="Search and select vendor" required
                    selected={fields.vendorIdChoice} onChange={option => selectChoice('vendorId', option)}
                    optionLabel={option => option.vendorName} handleSessionError={handleSessionError}/>
                <CatalogSelect key={vendorId} api={api} kind="products" parentField="vendorId" parentId={vendorId}
                    label="Product" placeholder={vendorId ? 'Search and select product' : 'Select a vendor first'} disabled={!vendorId} required
                    selected={fields.productIdChoice} onChange={option => selectChoice('productId', option)}
                    optionLabel={option => option.productName} handleSessionError={handleSessionError}/>
            </div>
            <div className="subscription-form-row">
                {billingCycleSelect}
                <label>Organizational scope
                    <select value={scopeType} onChange={event => update('scopeType', event.target.value)}>
                        {scopeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                </label>
            </div>
            {depth >= 1 && <div className="subscription-form-row">
                <ScopeSelect label="BUH" value={buhId} onChange={value => update('buhId', value)}
                    choice={buhs} options={eligibleBuhs} required={!savedUnownedScope}
                    name={item => item.name || formatBuhLabel({ code: item.buhCode, headName: item.headEmployee?.fullName, id: item.id })}
                    placeholder={savedUnownedScope ? 'No parent BUH' : 'Select a BUH'}/>
                {depth >= 2 && <ScopeSelect label="Division" value={divisionId} onChange={value => update('divisionId', value)}
                    choice={divisions} options={eligibleDivisions} required={!savedOrphanDepartment} enabled={buhValid}
                    name={item => item.divisionName} placeholder={savedOrphanDepartment ? 'No parent Division'
                        : buhValid ? 'Select a Division' : 'Select a BUH first'}/>}
            </div>}
            {depth >= 3 && <div className="subscription-form-row">
                <ScopeSelect label="Department" value={departmentId} onChange={value => update('departmentId', value)}
                    choice={departments} options={eligibleDepartments} enabled={buhValid && divisionValid}
                    name={item => item.departmentName} placeholder={divisionValid ? 'Select a Department' : 'Select a Division first'}/>
            </div>}
            <ChoiceError choice={buhs} label="BUHs"/>
            <ChoiceError choice={divisions} label="Divisions"/>
            <ChoiceError choice={departments} label="Departments"/>
            {!domain && <>
            <div className="subscription-form-row">
                <CurrencySelect label="Currency" value={fields.currency} onChange={value => update('currency', value)}/>
                <SubscriptionMoneyInput label="Monthly amount" currency={fields.currency} billingCycle="monthly"
                    value={fields.monthlyAmount} onValueChange={value => update('monthlyAmount', value)}/>
            </div>
            <p className="subscription-form-hint">Optional unverified source amount saved with the draft. Verified contractual
                amounts are recorded when the opening purchase is confirmed.</p>
            </>}
            </>}
            <div className="subscription-form-row">
                {contactFields.map(([key, label, kind]) => <CatalogSelect key={key} api={api} kind={kind}
                    label={label} selected={fields[key + 'Choice']} onChange={option => selectChoice(key, option)}
                    optionLabel={option => option.fullName} placeholder="None" handleSessionError={handleSessionError}/>)}
            </div>
            {!metadataOnly && <>
            <FormSection title="Subscription configuration" collapsible={collapsible}>
                <div className="subscription-form-row">
                    {field('planName', termFields)}{field('maximumAllowedUsers', termFields)}
                </div>
                <div className="subscription-form-row">
                    {field('startDate', termFields)}{field('endDate', termFields)}
                </div>
                <div className="subscription-form-row">
                    {field('billingStartDate', termFields)}
                    {fields.billingCycle !== 'one_time' && field('renewalDate', termFields)}
                </div>
                {fields.billingCycle !== 'one_time' && <div className="subscription-form-row">
                    <label>Auto renewal
                        <select value={fields.autoRenewal} onChange={event => update('autoRenewal', event.target.value)}>
                            <option value="">Unknown</option><option value="true">Yes</option><option value="false">No</option>
                        </select>
                    </label>
                    {field('renewalNoticeDays', termFields)}
                </div>}
            </FormSection>
            <FormSection title={domain ? 'Source cost information' : 'Financial details'} collapsible={collapsible}>
                {field('purchaseOrderNumber', termFields)}
                {domain && <>
                <p>Optional. These amounts are saved with the draft as unverified source information.</p>
                <div className="subscription-form-row">
                <CurrencySelect label="Currency" value={fields.currency} onChange={value => update('currency', value)}/>
                <SubscriptionMoneyInput label="Monthly amount" currency={fields.currency} billingCycle="monthly"
                    value={fields.monthlyAmount} onValueChange={value => update('monthlyAmount', value)}/>
            </div>
                </>}
                <div className="subscription-form-row">
                    <label>Equivalent currency
                        <input value={fields.equivalentCurrency} maxLength={3}
                            onChange={event => update('equivalentCurrency', event.target.value)}/>
                    </label>
                    <SubscriptionMoneyInput label="Equivalent amount" currency={fields.equivalentCurrency}
                        value={fields.equivalentAmount} onValueChange={value => update('equivalentAmount', value)}/>
                </div>
            </FormSection>
            {showPurchase && <FormSection title={imported ? 'Opening purchase' : 'Purchase and activation'} collapsible={collapsible}>
                <p>Save purchase details with the draft. Confirmation also requires the saved owner, IT manager, scope,
                    plan and applicable contract dates.</p>
                <ChoiceError choice={types} label="License types"/>
                <OpeningPurchaseFields embedded item={item} types={types} seatless={seatless} preparation={imported} domain={domain}
                    submission={!canActivate} billingCycle={fields.billingCycle} defaultCurrency={fields.currency.trim().toUpperCase()}
                    defaultLicenseTypeId={fields.productIdChoice?.defaultLicenseTypeId} handleSessionError={handleSessionError}
                    disabled={saving} onDraftChanged={setEnteredPurchase}/>
                {blocker && <p role="status">{blocker}</p>}
                {canPrepare && !canSubmit && !canActivate && !blocker &&
                    <p role="status">{imported ? 'Finance approval configuration and submission access are required.'
                        : 'Purchase confirmation requires a configured approval policy and permission.'} The subscription stays in Draft.</p>}
            </FormSection>}
            </>}
            {metadataOnly && !domain && <p className="subscription-form-hint">Price and seat changes for an active subscription use
                Revise capacity in License Pools.</p>}
            <FormSection title="Additional details" collapsible={collapsible}>
                {field('description')}
                <div className="subscription-form-row">
                    {field('subscriptionReferenceId')}{field('externalVendorAccountId')}
                </div>
                {!domain && !metadataOnly && <CatalogSelect key={departmentId} api={api} kind="costCenters" parentField="departmentId"
                    parentId={departmentId} label="Cost Center" disabled={!canChooseCostCenter}
                    selected={fields.costCenterIdChoice} onChange={option => selectChoice('costCenterId', option)}
                    optionLabel={costCenterLabel} handleSessionError={handleSessionError}
                    placeholder={canChooseCostCenter ? 'No Cost Center' : 'Select an active Department first'}/>}
                {field('vendorPortalUrl')}{field('internalNotes')}
                {item?.createdAt && <p>Created {item.createdAt}{item.createdByName ? ' by ' + item.createdByName : ''}</p>}
            </FormSection>
        </fieldset>
        {error && <p className="subscription-form-error" role="alert">{error}</p>}
        <div className="admin-records-actions subscription-form-actions">
            <button type="submit" name="intent" value="draft" className={'admin-records-button' + (showPurchase ? '' : ' admin-records-primary')}
                disabled={!ready || saving} formNoValidate={!metadataOnly}>
                {busyIntent === 'draft' ? 'Saving…' : metadataOnly ? 'Save Changes' : domain ? 'Save Draft' : 'Save as Draft'}
            </button>
            {(canSubmit || (canPrepare && imported)) && <button type="submit" name="intent" value="submit" className="admin-records-button admin-records-primary"
                disabled={!canSubmit || !ready || saving || (!seatless && !types.items?.length)}>
                {busyIntent === 'submit' ? (confirmsWithoutReview ? 'Confirming…' : 'Submitting…')
                    : confirmsWithoutReview ? 'Confirm Purchase' : 'Submit for Approval'}
            </button>}
            {canActivate && <button type="submit" name="intent" value="activate" className="admin-records-button admin-records-primary"
                disabled={!ready || saving || (!seatless && !types.items?.length)}>
                {busyIntent === 'activate' ? 'Activating…' : 'Save & Activate'}
            </button>}
            <button type="button" className="admin-records-button" onClick={onClose} disabled={saving}>Cancel</button>
        </div>
    </form>;
}

export function SubscriptionEditor({
    record, domain = false, activation = false, submission = false, preparation = false, onClose, onSaved, onDraftPersisted,
    handleSessionError, workspace, listActions,
}) {
    const dialog = useRef(null);
    const title = useId();
    const [saving, setSaving] = useState(false);
    const load = domain ? getDomainDraft : getDraft;
    const detail = useChoices(record ? load : null, record?.id, handleSessionError);
    const purchase = activation || submission || preparation;
    const canSavePurchase = purchase && detail.items?.actions?.[preparation ? 'preparePurchase' : submission ? 'submit' : 'activate'] === true;
    const seatless = domain || detail.items?.item?.seatlessPurchase === true;
    const types = useChoices(canSavePurchase && !seatless ? loadActiveTypes : null, undefined, handleSessionError);
    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        if (!saving) onClose();
    }

    return <dialog ref={dialog} className="admin-records-dialog subscription-editor" aria-labelledby={title}
        aria-busy={saving || detail.loading || types.loading || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" aria-label="Close editor" className="admin-records-dialog-dismiss" disabled={saving} onClick={close}>
                <X size={20} aria-hidden="true"/>
            </button>
            <h2 id={title}>{preparation ? 'Opening Purchase' : submission ? 'Submit ' + (domain ? 'domain' : 'subscription') + ' for approval'
                : (activation ? 'Save & Activate ' : record ? 'Edit ' : 'Add ') + (domain ? 'Domain' : 'Subscription')}</h2>
            {detail.loading && <p role="status">Loading subscription details…</p>}
            <ChoiceError choice={detail} label="Subscription details"/>
            {purchase && detail.items && !canSavePurchase && <p role="alert">
                {preparation ? 'This subscription is not available for opening purchase preparation.'
                    : submission ? 'This subscription is not eligible for submission.' : 'This subscription is not eligible for activation.'}
            </p>}
            {canSavePurchase && <>
                <ChoiceError choice={types} label="License types"/>
                <SubscriptionOpeningPurchase item={detail.items.item} types={types} saving={saving} setSaving={setSaving}
                    submission={submission || preparation} domain={domain} seatless={seatless} preparation={preparation}
                    approvalAvailable={!preparation || detail.items.actions.submit === true} actions={detail.items.actions} workspace={workspace}
                    onClose={close} onReload={detail.retry} onSaved={onSaved} handleSessionError={handleSessionError}/>
            </>}
            {!purchase && record && detail.items && !detail.items.actions?.edit && <p role="alert">
                {detail.items.item?.status === 'pending_approval'
                    ? 'This subscription is pending approval. It cannot be edited until the request is decided or withdrawn.'
                    : 'This subscription is unavailable for editing.'}</p>}
            {!purchase && (!record || detail.items?.actions?.edit) && <DraftFields item={detail.items?.item} domain={domain} saving={saving}
                setSaving={setSaving} onClose={close} onSaved={onSaved} onDraftPersisted={onDraftPersisted}
                handleSessionError={handleSessionError} workspace={workspace}
                purchaseActions={record ? detail.items?.actions : listActions}/>}
        </div>
    </dialog>;
}
