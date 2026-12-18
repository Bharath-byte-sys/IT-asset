import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { organizationApi, subscriptionOrganizationApi } from '../../../api/organization.api.js';
import { licenseSetupApi } from '../../../api/license-setup.api.js';
import { domainsApi, subscriptionApi } from '../../../api/subscription.api.js';
import { contractApi } from '../../../api/subscription-contract.api.js';
import { SearchableSelect } from '../../../components/common/SearchableSelect.jsx';
import { SubscriptionStatusChange } from '../../subscription-contract/SubscriptionStatusChange.jsx';

import { SubscriptionMoneyInput, subscriptionAmountInputPattern } from './SubscriptionMoneyInput.jsx';
import { PurchaseReadiness } from './PurchaseReadiness.jsx';
import { DomainPurchaseActivation, OpeningPurchaseFields, SubscriptionOpeningPurchase, openingDraftFieldErrors, openingDraftRequirement, openingPurchaseActions,
    readOpeningPurchase, readPurchaseDraft } from './SubscriptionOpeningPurchase.jsx';
import { costCenterLabel, formatSubscriptionMoney, productBillingCycle, statusLabel, subscriptionBillingLabel,
    subscriptionBillingOptions } from './subscriptionPresentation.js';
import { formatBuhLabel } from '../organization/organizationPages.js';

const scopeOptions = [
    ['unassigned', 'No organization scope'], ['organization', 'Organization-wide'],
    ['buh', 'BUH'], ['division', 'Division'], ['department', 'Department'],
];
const scopeDepth = { buh: 1, division: 2, department: 3 };
const scopeFields = ['scopeType', 'buhId', 'divisionId', 'departmentId'];
const scopeLevels = ['buh', 'division', 'department'];
const purchaseValidationMessage = 'Complete the highlighted purchase requirements before submitting for approval.';
const activationValidationMessage = 'Complete the highlighted fields before activating.';

function addOwnerScope(fields) {
    if (fields.scopeType === 'organization') return { scopeType: 'organization' };
    const depth = scopeDepth[fields.scopeType] ?? 0;
    const scopeType = ['buh', 'division', 'department'].slice(0, depth).reverse()
        .find(level => fields[level + 'Id']);
    return scopeType ? { scopeType, scopeId: fields[scopeType + 'Id'] } : null;
}

function ownerOptionLabel(employee) {
    return employee.employeeCode ? employee.fullName + ' (' + employee.employeeCode + ')' : employee.fullName;
}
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

function ScopeSelect({ label, value, onChange, options, choice, name, placeholder, enabled = true, required = true, error }) {
    const errorId = useId();
    return <div><label>{label}
        <select required={required} value={value} disabled={!enabled || !choice.items}
            aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
            onChange={event => onChange(event.target.value)}>
            <option value="">{choice.loading && enabled ? 'Loading…' : placeholder}</option>
            {enabled && options.map(item => <option key={item.id} value={item.id}>{name(item)}</option>)}
        </select>
    </label>{error && <p className="subscription-form-error" role="alert" id={errorId}>{error}</p>}</div>;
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
const addDraftErrorFields = {
    INVALID_SUBSCRIPTION_VENDOR: 'vendorId',
    INVALID_SUBSCRIPTION_PRODUCT: 'productId',
    SUBSCRIPTION_ALREADY_EXISTS: 'subscriptionName',
    INVALID_SUBSCRIPTION_OWNER: 'ownerEmployeeId',
    INVALID_SUBSCRIPTION_OWNER_SCOPE: 'ownerEmployeeId',
    INVALID_SUBSCRIPTION_MANAGER: 'responsibleManagerUserId',
    INVALID_SUBSCRIPTION_COST_CENTER: 'costCenterId',
};

const invoiceFileTypes = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

function invoiceMime(file) {
    if (!file?.size) return null;
    const supported = Object.values(invoiceFileTypes);
    return supported.includes(file.type) ? file.type : invoiceFileTypes[file.name.split('.').at(-1).toLowerCase()] ?? null;
}

const domainDateFields = {
    startDate: ['Registration date', null, 'date'],
    renewalDate: ['Expiry/Renewal date', null, 'date'],
    endDate: ['Expiry/Renewal date', null, 'date'],
};

const contactFields = [
    ['ownerEmployeeId', 'Subscription owner', 'owners'],
    ['responsibleManagerUserId', 'Responsible IT manager', 'responsibleManagers'],
];

function CommercialInput({ name, definition, fields, update, savedValue, error }) {
    const errorId = useId();
    const [label, maxLength, type = 'text'] = definition;
    const props = { value: fields[name], onChange: event => update(name, event.target.value),
        'aria-invalid': error ? true : undefined, 'aria-describedby': error ? errorId : undefined };
    return <div><label>{label}
        {['description', 'internalNotes'].includes(name) ? <textarea {...props} rows={2} maxLength={maxLength}/>
            : <input {...props} type={type} maxLength={maxLength ?? undefined}
                {...(type === 'number' && { min: name === 'maximumAllowedUsers' ? 1 : 0,
                    max: name === 'renewalNoticeDays' ? Math.max(365, Number(savedValue ?? 0)) : 4294967295, step: 1 })}/>}
    </label>{error && <p className="subscription-form-error" id={errorId}>{error}</p>}</div>;
}

function CatalogSelect({ api, kind, parentField, parentId, ownerScope, ...props }) {
    const { scopeType, scopeId } = ownerScope ?? {};
    const load = useCallback((signal, criteria) => api.catalogChoices(signal, {
        ...criteria, kind, ...(parentField && parentId && { [parentField]: parentId }),
        ...(scopeType && { scopeType }), ...(scopeId && { scopeId }),
    }), [api, kind, parentField, parentId, scopeType, scopeId]);
    return <SearchableSelect {...props} load={load}/>;
}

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

function CurrencySelect({ label, value, onChange, error }) {
    const errorId = useId();
    const code = value.trim().toUpperCase();
    const [other, setOther] = useState(() => code !== '' && !commonCurrencies.includes(code));
    const choice = other ? OTHER_CURRENCY : code;
    return <div className="subscription-currency">
        <label>{label}
            <select value={choice} aria-invalid={error && !other ? true : undefined}
                aria-describedby={error && !other ? errorId : undefined} onChange={event => {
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
                aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
                onChange={event => onChange(event.target.value.toUpperCase())}/>
        </label>}
        {error && <p className="subscription-form-error" role="alert" id={errorId}>{error}</p>}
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
    const purchase = item?.purchaseDraft;
    const sourcePrice = purchase?.sourceMode === 'manual' ? null : item?.openingPurchase;
    return {
        ...Object.fromEntries([...Object.keys(generalFields), ...Object.keys(termFields), 'autoRenewal',
            ...contactFields.map(([name]) => name)].map(name => [name, idText(item?.[name])])),
        subscriptionName: item?.subscriptionName ?? '',
        // A record saved without a vendor or product holds a "Not specified" placeholder; show it as empty.
        vendorId: item?.vendorUnspecified ? '' : idText(item?.vendorId),
        vendorIdChoice: item?.vendorUnspecified ? null : namedOption(item?.vendorId, 'vendorName', item?.vendorName),
        productId: item?.productUnspecified ? '' : idText(item?.productId),
        productIdChoice: item?.productUnspecified ? null : namedOption(item?.productId, 'productName', item?.productName),
        ownerEmployeeIdChoice: namedOption(item?.ownerEmployeeId, 'fullName', item?.ownerName),
        responsibleManagerUserIdChoice: namedOption(item?.responsibleManagerUserId, 'fullName', item?.responsibleManagerName),
        billingCycle: item?.billingCycle ?? '',
        billingCycleEdited: false,
        expiryEdited: false,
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
        purchaseAmount: idText(purchase?.fixedPrice ?? sourcePrice?.amount),
        purchaseCurrency: purchase?.currency ?? sourcePrice?.currency ?? '',
    };
}

function SavedSubscriptionFields({ item, includeContract }) {
    const draft = item.purchaseDraft;
    const workbook = item.openingPurchase;
    const draftPrice = draft?.fixedPrice ?? draft?.unitPrice;
    const useWorkbookPrice = !item.cost && draftPrice == null && Boolean(workbook);
    const currency = useWorkbookPrice ? workbook.currency : item.cost?.currency ?? draft?.currency;
    const amount = useWorkbookPrice ? workbook.amount : item.cost?.totalAmount ?? draftPrice;
    const cycle = useWorkbookPrice ? workbook.billingCycle : item.cost || draft?.fixedPrice != null ? item.billingCycle : undefined;
    const price = formatSubscriptionMoney(currency, amount, cycle, item.cost?.billingMonths ?? draft?.billingMonths);
    const fields = [
        ...(includeContract ? [
            ['Subscription name', item.subscriptionName], ['Vendor', item.vendorName], ['Product', item.productName],
            ['BUH', item.buhId != null ? formatBuhLabel({ id: item.buhId, code: item.buhCode, headName: item.buhHeadName }) : null],
            ['Division', item.divisionName], ['Department', item.departmentName],
            ['Plan name', item.planName], ['Billing cycle', subscriptionBillingLabel(item.billingCycle)],
            ['Subscription start date', item.startDate], ['Subscription end date', item.endDate],
            ['Billing start date', item.billingStartDate], ['Renewal date', item.renewalDate],
            ['Auto renewal', item.autoRenewal == null ? null : item.autoRenewal ? 'Yes' : 'No'],
            ['Purchase order number', item.purchaseOrderNumber],
        ] : []),
        ['Purchase currency', currency],
        ['Price', price && useWorkbookPrice ? price + ' (unverified workbook price)' : price],
        ['License type', item.licenseTypeName ?? item.purchaseLicenseTypeName
            ?? (draft?.licenseTypeId != null ? 'License type #' + draft.licenseTypeId : null)],
        ['Purchased quantity', item.purchasedSeats ?? draft?.purchasedQuantity],
    ];
    return <dl className="admin-records-details subscription-detail-grid">
        {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? 'Not set'}</dd></div>)}
    </dl>;
}

function SavedDomainFields({ item }) {
    const currency = item.verifiedDomainPurchase?.currency ?? item.cost?.currency;
    const amount = item.verifiedDomainPurchase?.amount ?? item.cost?.totalAmount;
    const values = [
        ['Domain name', item.domainName ?? item.subscriptionName], ['Vendor', item.vendorName], ['Product', item.productName],
        ['BUH', item.buhId != null ? formatBuhLabel({ id: item.buhId, code: item.buhCode, headName: item.buhHeadName }) : null],
        ['Division', item.divisionName], ['Department', item.departmentName],
        ['Billing cycle', subscriptionBillingLabel(item.billingCycle)], ['Registration date', item.startDate],
        ['Expiry/Renewal date', item.renewalDate ?? item.endDate],
        ['Auto renewal', item.autoRenewal == null ? null : item.autoRenewal ? 'Yes' : 'No'],
        ['Purchase amount', formatSubscriptionMoney(currency, amount)], ['Purchase currency', currency],
    ];
    return <dl className="admin-records-details subscription-detail-grid">
        {values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? 'Not set'}</dd></div>)}
    </dl>;
}

function formatScopeLevel(level) {
    return level === 'buh' ? 'BUH' : level;
}

// The Active Add form lets a BUH, Division or Department choice set the scope, so no scope type has to be picked first.
function withChosenScope(next, name, current) {
    if (name === 'scopeType') {
        const depth = scopeDepth[next.scopeType] ?? 0;
        return { ...next, ...Object.fromEntries(scopeLevels.map((level, index) =>
            [level + 'Id', index < depth ? current[level + 'Id'] : ''])) };
    }
    const deepest = scopeLevels.findLast(level => next[level + 'Id']) ?? 'unassigned';
    const keepsDeeperType = next[name] && (scopeDepth[current.scopeType] ?? 0) > (scopeDepth[deepest] ?? 0);
    return { ...next, scopeType: keepsDeeperType ? current.scopeType : deepest };
}

// The Add forms list owners within the selected scope, so drop an owner outside it.
function withScopedOwner(fields) {
    const owner = fields.ownerEmployeeIdChoice;
    if (!owner) return fields;
    const scope = addOwnerScope(fields);
    return scope && (!scope.scopeId || idText(owner[scope.scopeType + 'Id']) === scope.scopeId) ? fields
        : { ...fields, ownerEmployeeId: '', ownerEmployeeIdChoice: null };
}

const loadAmendment = (signal, id) => subscriptionApi.amendmentOptions(id, signal);

function ContractAmendmentForm({ item, options, saving, setSaving, onBack, onSaved, handleSessionError }) {
    const [fields, setFields] = useState(() => initialDraft(item));
    const [licensed, setLicensed] = useState(options.purchasedQuantity > 0);
    const [error, setError] = useState('');
    const pending = useRef(false);
    const types = useChoices(licensed && !options.multiplePools ? loadActiveTypes : null, undefined, handleSessionError);
    const recurring = fields.billingCycle !== 'one_time';
    const purchase = useMemo(() => ({ purchaseDraft: { ...options, verified: false } }), [options]);
    const update = (name, value) => setFields(current => ({ ...current, [name]: value }));
    const field = name => <CommercialInput name={name} definition={termFields[name]} fields={fields} update={update}/>;

    async function submit(event) {
        event.preventDefault();
        if (pending.current || !options.available) return;
        const data = new FormData(event.currentTarget);
        const { purchasedQuantity: quantityText, licenseTypeId: typeText, billingMonths, ...quote } = readPurchaseDraft(data);
        const purchasedQuantity = options.multiplePools ? options.purchasedQuantity : licensed ? Number(quantityText) : 0;
        const licenseTypeId = licensed && !options.multiplePools ? Number(typeText) : null;
        const reason = String(data.get('reason') ?? '').trim();
        if (licensed && !options.multiplePools && (!licenseTypeId || !Number.isSafeInteger(purchasedQuantity) || purchasedQuantity < 1)) {
            setError('Select a license type and enter a positive purchased quantity.');
            return;
        }
        if (purchasedQuantity < options.minimumQuantity) {
            setError('Release any seats above the proposed quantity before reducing it.');
            return;
        }
        if (options.occupiedQuantity > 0 && licenseTypeId !== options.licenseTypeId && !options.multiplePools) {
            setError('Release all assigned and reserved seats before changing the license type.');
            return;
        }
        if (!quote.verified || !reason) {
            setError('Verify the revised terms and enter a reason for the amendment.');
            return;
        }
        const priceField = quote.pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice';
        const payload = { ...quote, revision: item.revision, reason, purchasedQuantity, licenseTypeId,
            [priceField]: String(data.get(priceField) ?? '').trim(),
            currency: String(data.get('currency') ?? '').trim().toUpperCase(),
            discountAmount: quote.discountAmount ?? '0', taxPercentage: quote.taxPercentage ?? '0',
            exchangeCurrency: quote.exchangeCurrency ?? null, exchangeRate: quote.exchangeRate ?? null,
            planName: fields.planName.trim() || null, billingCycle: fields.billingCycle,
            billingStartDate: fields.billingStartDate || null, endDate: fields.endDate || null,
            renewalDate: recurring ? fields.renewalDate || null : null,
            ...((!recurring || fields.autoRenewal !== idText(item.autoRenewal))
                && { autoRenewal: recurring && fields.autoRenewal === 'true' }),
            renewalNoticeDays: recurring && fields.renewalNoticeDays !== '' ? Number(fields.renewalNoticeDays) : null,
            maximumAllowedUsers: fields.maximumAllowedUsers ? Number(fields.maximumAllowedUsers) : null,
            purchaseOrderNumber: fields.purchaseOrderNumber.trim() || null,
            ...(fields.billingCycle === 'other_multi_year' && { billingMonths: Number(billingMonths) }),
        };
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            onSaved(await subscriptionApi.submitAmendment(item.id, payload), 'amendment');
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not submit the contract amendment.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <form className="subscription-form" onSubmit={submit}>
        <FormSection title="Contract and pricing">
            <p>The revised terms and price take effect after approval. The effective date starts the new term.
                Changes to license type or quantity take effect on the day of approval in UTC.</p>
            <fieldset className="subscription-form-fields" disabled={saving}>
                <div className="subscription-form-row">
                    {field('planName')}{field('purchaseOrderNumber')}
                </div>
                <div className="subscription-form-row">
                    <label>Saved term start date (UTC)<input type="date" value={item.startDate ?? ''} readOnly/></label>
                    {field('billingStartDate')}{field('endDate')}
                </div>
                <label>Billing cycle
                    <select value={fields.billingCycle} required onChange={event => update('billingCycle', event.target.value)}>
                        <option value="">Select a billing cycle</option>
                        {subscriptionBillingOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                </label>
                {recurring && <div className="subscription-form-row">
                    {field('renewalDate')}
                    <label>Auto renewal
                        <select value={fields.autoRenewal} onChange={event => update('autoRenewal', event.target.value)}>
                            <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
                        </select>
                    </label>
                    {field('renewalNoticeDays')}
                </div>}
                {field('maximumAllowedUsers')}
                {!options.multiplePools && <label className="subscription-purchase-verification">
                    <input type="checkbox" checked={licensed} onChange={event => setLicensed(event.target.checked)}/> Includes purchased licenses
                </label>}
                {options.occupiedQuantity > 0 && <p>{options.occupiedQuantity} occupied seats. The highest occupied seat is {options.minimumQuantity}.</p>}
                <ChoiceError choice={types} label="License types"/>
                <OpeningPurchaseFields key={licensed ? 'licensed' : 'seatless'} embedded item={purchase} seatless={!licensed}
                    types={types} billingCycle={fields.billingCycle} handleSessionError={handleSessionError} disabled={saving}
                    fixedCapacity={options.multiplePools ? options.purchasedQuantity : null} showPreview={false}/>
                <label>Amendment reason<textarea name="reason" required maxLength={255} rows={2}/></label>
            </fieldset>
        </FormSection>
        {error && <p className="subscription-form-error" role="alert">{error}</p>}
        <div className="admin-records-actions">
            <button type="submit" className="admin-records-button admin-records-primary" disabled={saving || (licensed && !options.multiplePools && !types.items?.length)}>
                {saving ? 'Submitting...' : 'Submit contract changes for approval'}
            </button>
            <button type="button" className="admin-records-button" disabled={saving} onClick={onBack}>Back to subscription details</button>
        </div>
    </form>;
}

function DraftFields({ item: loadedItem, domain, saving, setSaving, onClose, onSaved, onDraftPersisted, handleSessionError, workspace,
    purchaseActions, onAmendment }) {
    // After Submit or Activate saves the draft, later attempts update that saved draft instead of creating another.
    const [persisted, setPersisted] = useState(null);
    const item = persisted ?? loadedItem;
    // Add starts as a short Draft form; choosing Active opens the same full form as Edit Draft.
    const [addStatus, setAddStatus] = useState('draft');
    const [purchaseSeed, setPurchaseSeed] = useState(null);
    const fullAdd = !loadedItem && !domain && addStatus === 'active';
    const simpleAdd = !loadedItem && !fullAdd;
    // An Active domain is saved with its verified invoice and activated in one step (IT Admin, direct activation only).
    const domainActive = !loadedItem && domain && addStatus === 'active';
    const [invoice, setInvoice] = useState({ number: '', date: '', file: null, verified: false });
    const [domainLeftDraft, setDomainLeftDraft] = useState(false);
    // IT Managers add Drafts only; they complete and submit them through Edit.
    const canChooseActive = !loadedItem && workspace !== 'manager' && (domain ? purchaseActions?.activate === true
        : Boolean(purchaseActions?.preparePurchase || purchaseActions?.submit || purchaseActions?.activate));
    const compactDomain = domain && !simpleAdd;
    const simplified = !domain && !simpleAdd;
    const [fields, setFields] = useState(() => initialDraft(item));
    const [error, setError] = useState('');
    const [fieldErrors, setFieldErrors] = useState({});
    const [purchaseErrors, setPurchaseErrors] = useState({});
    const [focusAttempt, setFocusAttempt] = useState(0);
    const form = useRef(null);
    const validationSummary = useRef(null);
    const nameErrorId = useId();
    const purchaseValidationId = useId();
    const scopeErrorId = useId();
    const cycleErrorId = useId();
    const [busyIntent, setBusyIntent] = useState('');
    const [enteredPurchase, setEnteredPurchase] = useState(() => item?.purchaseDraft ?? {});
    const pending = useRef(false);
    // §7.4: one form saves the draft, submits it for approval or activates it, as status, role and policy allow.
    const imported = item?.importedPurchase === true;
    const purchasable = !simpleAdd && !compactDomain && (item == null || item.status === 'draft')
        && item?.isDemo !== true && item?.isDemoLicense !== true;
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
    const activeSubscription = metadataOnly && !domain;
    const depth = metadataOnly && domain ? 0 : scopeDepth[scopeType] ?? 0;
    // The Active Add form offers every level at once; each one still waits for its parent.
    const listDepth = fullAdd && scopeType !== 'organization' ? 3 : depth;
    const scopeId = [null, buhId, divisionId, departmentId][depth];
    const keepsScope = Boolean(scopeId && scopeType === item?.scopeType && scopeId === idText(item.scopeId));
    // Older drafts can have a saved leaf with no parent.
    const savedUnownedScope = keepsScope && depth >= 2 && !buhId && item.buhId == null;
    const savedOrphanDepartment = savedUnownedScope && depth === 3 && !divisionId && item.divisionId == null;
    const shouldListDivisions = listDepth >= 2 && (buhId || (savedUnownedScope && divisionId));
    const shouldListDepartments = listDepth === 3 && ((divisionId && (buhId || savedUnownedScope)) || savedOrphanDepartment);
    const api = domain ? domainsApi : subscriptionApi;
    const lookups = workspace === 'manager' ? managerScopeLookups : adminScopeLookups;
    const buhs = useChoices(listDepth ? lookups.listBuhs : null, undefined, handleSessionError);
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
    const canChooseCostCenter = !domain && depth === 3 && (hasId(activeDepartments, departmentId) || (activeSubscription && keepsScope));
    const keepsCostCenter = keepsScope && costCenterId === idText(item.costCenterId);
    const ownerScope = simpleAdd || fullAdd || !domain ? addOwnerScope(fields) : null;
    function selectChoice(name, option) {
        update(name, idText(option?.id), option);
    }

    function chooseAddStatus(next) {
        if (next === addStatus) return;
        // The purchase inputs unmount with the full form, so keep what was entered for a switch back.
        if (next === 'draft') setPurchaseSeed(readPurchaseDraft(new FormData(form.current)));
        setError('');
        setFieldErrors({});
        setPurchaseErrors({});
        setFields(current => {
            if (next === 'active') {
                // The short form allows a product without its vendor; the full form lists products by vendor.
                const product = current.productIdChoice;
                return current.vendorId || product?.vendorId == null ? current : { ...current, vendorId: idText(product.vendorId),
                    vendorIdChoice: namedOption(product.vendorId, 'vendorName', product.vendorName) };
            }
            return withScopedOwner(current);
        });
        setAddStatus(next);
    }

    function update(name, value, option) {
        if ((simpleAdd || compactDomain) && Object.keys(fieldErrors).length) setFieldErrors({});
        else if (fullAdd && scopeFields.includes(name)) {
            // These choices also change the scope, the levels below and possibly the owner.
            setFieldErrors(current => ({ ...current, ...Object.fromEntries(scopeFields.map(field => [field, undefined])) }));
        } else if (fieldErrors[name]) setFieldErrors(current => ({ ...current, [name]: undefined }));
        setFields(current => {
            const useDefault = !item && !current.billingCycleEdited;
            const product = name === 'productId' ? option : null;
            // A product chosen first stays when its own vendor is then chosen.
            const clearProduct = name === 'vendorId' && (activeSubscription
                ? value !== current.vendorId && (!value || idText(current.productIdChoice?.vendorId) !== value)
                : Boolean(value) && idText(current.productIdChoice?.vendorId) !== value);
            const billingCycle = name === 'billingCycle' ? value
                : useDefault && product ? productBillingCycle(product)
                    : useDefault && clearProduct ? '' : current.billingCycle;
            const changingScope = scopeFields.includes(name);
            // The combined domain date also tracks expiry unless a distinct end date was saved or entered.
            const mirrorExpiry = compactDomain && name === 'renewalDate' && !current.expiryEdited
                && (!current.endDate || current.endDate === current.renewalDate);
            const next = {
                ...current, [name]: value, billingCycle,
                ...(option !== undefined && { [name + 'Choice']: option }),
                billingCycleEdited: name === 'billingCycle' || current.billingCycleEdited,
                ...(mirrorExpiry && { endDate: value }),
                ...(compactDomain && name === 'endDate' && billingCycle !== 'one_time' && { expiryEdited: true }),
                ...(clearProduct && { productId: '', productIdChoice: null }),
                ...(billingCycle === 'one_time' && current.billingCycle !== 'one_time' && {
                    renewalDate: '', autoRenewal: 'false', renewalNoticeDays: '',
                }),
                ...(name === 'scopeType' ? { buhId: '', divisionId: '', departmentId: '' } : {}),
                ...(name === 'buhId' ? { divisionId: '', departmentId: '' } : {}),
                ...(name === 'divisionId' ? { departmentId: '' } : {}),
                ...(changingScope && { costCenterId: '', costCenterIdChoice: null }),
            };
            if (!changingScope || !(simpleAdd || fullAdd || !domain)) return next;
            return withScopedOwner(fullAdd ? withChosenScope(next, name, current) : next);
        });
    }

    useLayoutEffect(() => {
        if (!focusAttempt) return;
        const firstInvalid = form.current?.querySelector('[aria-invalid="true"]:not(:disabled)');
        if (firstInvalid) {
            for (let section = firstInvalid.closest('details'); section; section = section.parentElement?.closest('details')) {
                section.open = true;
            }
            firstInvalid.focus();
        } else {
            validationSummary.current?.focus();
        }
    }, [focusAttempt]);

    const scopeValid = !depth || (buhValid && (depth < 2 || divisionValid)
        && (depth < 3 || hasId(eligibleDepartments, departmentId)));
    const ready = (metadataOnly && domain) || Boolean(scopeValid && (!costCenterId || canChooseCostCenter || keepsCostCenter));
    function activeDetails() {
        const payload = {};
        if (costCenterId !== idText(item.costCenterId)) payload.costCenterId = costCenterId ? Number(costCenterId) : null;
        const subscriptionName = fields.subscriptionName.trim();
        const selectedScopeId = depth ? Number(scopeId) : null;
        const catalog = {};
        if (vendorId !== (item.vendorUnspecified ? '' : idText(item.vendorId))) catalog.vendorId = vendorId ? Number(vendorId) : null;
        if (Object.hasOwn(catalog, 'vendorId') || productId !== (item.productUnspecified ? '' : idText(item.productId))) {
            catalog.productId = productId ? Number(productId) : null;
        }
        if (Object.hasOwn(catalog, 'productId') && catalog.productId != null && !vendorId) catalog.vendorId = null;
        if (subscriptionName !== item.subscriptionName || scopeType !== item.scopeType || selectedScopeId !== (item.scopeId ?? null)
            || Object.keys(catalog).length) {
            Object.assign(payload, { editActive: true, subscriptionName, scopeType, scopeId: selectedScopeId, ...catalog });
        }
        return payload;
    }

    function editContract() {
        if (Object.keys(activeDetails()).length || Object.keys(commercialPayload(fields, item, false)).length) {
            setError('Save the subscription details before requesting changes to the contract or price.');
            return;
        }
        onAmendment();
    }
    async function submit(event) {
        event.preventDefault();
        const intent = event.nativeEvent?.submitter?.value || 'draft';
        if (domainActive) {
            if (!pending.current && !domainLeftDraft) await saveActiveDomain();
            return;
        }
        // These intents list every missing requirement beside its field instead of stopping at the first.
        const highlightsMissing = intent === 'submit' || (fullAdd && intent === 'activate');
        if (pending.current || (!highlightsMissing && !simpleAdd && !compactDomain && !ready)) return;
        if ((intent === 'submit' && !canSubmit) || (intent === 'activate' && !canActivate)) return;
        setError('');
        setPurchaseErrors({});
        if (highlightsMissing) setFieldErrors({});
        const subscriptionName = fields.subscriptionName.trim();
        const currency = fields.currency.trim().toUpperCase();
        const monthlyAmount = fields.monthlyAmount.trim();
        const equivalentCurrency = fields.equivalentCurrency.trim().toUpperCase();
        const equivalentAmount = fields.equivalentAmount.trim();
        const validCurrency = value => /^[A-Z]{3}$/.test(value);
        const prior = compactDomain && !metadataOnly ? initialDraft(item) : null;
        const updateDomainPrice = prior && (fields.purchaseAmount !== prior.purchaseAmount || fields.purchaseCurrency !== prior.purchaseCurrency);
        if (simpleAdd || (compactDomain && !metadataOnly)) {
            const errors = {};
            if (!subscriptionName) errors.subscriptionName = domain ? 'Enter a domain name.' : 'Enter a subscription name.';
            if (!scopeValid) {
                if (!buhValid) errors.buhId = 'Select a BUH for this scope.';
                else if (depth >= 2 && !divisionValid) errors.divisionId = 'Select a division for this scope.';
                else if (depth === 3) errors.departmentId = 'Select a department for this scope.';
            }
            if (simpleAdd && (currency || monthlyAmount) && !validCurrency(currency)) {
                errors.currency = currency ? 'Enter a three-letter currency code.' : 'Select a currency for the monthly amount.';
            }
            if (simpleAdd && monthlyAmount && !subscriptionAmountInputPattern.test(monthlyAmount)) {
                errors.monthlyAmount = 'Enter a nonnegative monthly amount with up to two decimal places.';
            }
            if (updateDomainPrice && fields.purchaseCurrency && !validCurrency(fields.purchaseCurrency)) {
                errors.purchaseCurrency = 'Enter a three-letter purchase currency.';
            }
            if (updateDomainPrice && fields.purchaseAmount && !subscriptionAmountInputPattern.test(fields.purchaseAmount)) {
                errors.purchaseAmount = 'Enter a nonnegative purchase amount with up to two decimal places.';
            }
            setFieldErrors(errors);
            if (Object.keys(errors).length) return;
        }
        if ((!metadataOnly || activeSubscription) && !subscriptionName && !highlightsMissing) {
            setError(domain ? 'Enter a domain name.' : 'Enter a subscription name.');
            return;
        }
        const hasEquivalent = Boolean(equivalentCurrency || equivalentAmount);
        const hasCost = Boolean(currency || monthlyAmount || hasEquivalent);
        const needsMonthlyAmount = Boolean(monthlyAmount) || hasEquivalent;
        if (!simpleAdd && !compactDomain && !metadataOnly && hasCost && (!validCurrency(currency)
            || (needsMonthlyAmount && !subscriptionAmountInputPattern.test(monthlyAmount))
            || (hasEquivalent && (!validCurrency(equivalentCurrency)
                || equivalentCurrency === currency || !subscriptionAmountInputPattern.test(equivalentAmount))))) {
            setError('Use a three-letter currency and a valid amount if entered. An equivalent needs a primary amount and a different currency.');
            return;
        }
        const values = showPurchase ? new FormData(event.currentTarget) : null;
        let purchaseDraft = values ? readPurchaseDraft(values, item?.purchaseDraft) : null;
        if (updateDomainPrice) {
            const saved = item.purchaseDraft ?? {};
            purchaseDraft = { ...saved, pricingModel: 'fixed', verified: false };
            if (fields.purchaseAmount) purchaseDraft.fixedPrice = fields.purchaseAmount;
            else delete purchaseDraft.fixedPrice;
            if (fields.purchaseCurrency) purchaseDraft.currency = fields.purchaseCurrency;
            else delete purchaseDraft.currency;
            if (item.openingPurchase || saved.sourceMode === 'workbook') purchaseDraft.sourceMode = 'manual';
        }
        let purchase = null;
        if (intent !== 'draft') {
            const requirement = highlightsMissing ? null : openingDraftRequirement(fields);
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
            if (highlightsMissing) {
                const { planName, billingCycle, renewalDate, ...purchaseFieldErrors } = result.fieldErrors ?? {};
                const errors = openingDraftFieldErrors(fields);
                if (!subscriptionName) errors.subscriptionName = 'Enter a subscription name.';
                if (!scopeValid && !(errors.buhId || errors.divisionId || errors.departmentId)) {
                    errors.scopeType = 'Select an eligible organizational scope.';
                }
                if (costCenterId && !canChooseCostCenter && !keepsCostCenter) errors.costCenterId = 'Select an eligible Cost Center.';
                if (planName) errors.planName = planName;
                if (billingCycle) errors.billingCycle = billingCycle;
                if (renewalDate) errors.renewalDate = renewalDate;
                if (result.error || Object.keys(errors).length) {
                    setFieldErrors(errors);
                    setPurchaseErrors(purchaseFieldErrors);
                    setError(intent === 'activate' ? activationValidationMessage : purchaseValidationMessage);
                    setFocusAttempt(attempt => attempt + 1);
                    return;
                }
            } else if (result.error) {
                setError(result.error);
                return;
            }
            purchase = result.purchase;
        }
        const commercial = simpleAdd
            ? (fields.ownerEmployeeId ? { ownerEmployeeId: Number(fields.ownerEmployeeId) } : {})
            : commercialPayload(fields, item, !metadataOnly);
        if (activeSubscription) Object.assign(commercial, activeDetails());
        if (metadataOnly && !Object.keys(commercial).length) {
            onClose();
            return;
        }
        const payload = metadataOnly ? { ...commercial, revision: item.revision } : {
            subscriptionName, ...(vendorId && { vendorId: Number(vendorId) }), ...(productId && { productId: Number(productId) }), ...commercial,
            billingCycle: fields.billingCycle || null, scopeType, scopeId: depth ? Number(scopeId) : null,
            ...(!domain && (costCenterId || item?.costCenterId != null) && { costCenterId: costCenterId ? Number(costCenterId) : null }),
            sourceCost: compactDomain ? item.sourceCost ?? null : hasCost ? { currency, ...(monthlyAmount && { monthlyAmount }),
                ...(hasEquivalent && { equivalentCurrency, equivalentAmount }) } : null,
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
                onSaved(saved, fullAdd ? 'active-unavailable' : 'draft');
                return;
            }
            const draft = saved.item ?? saved;
            setPersisted(draft);
            const send = intent === 'activate' ? subscriptionApi.activateLicensePurchase : subscriptionApi.submitForApproval;
            onSaved(await send(draft.id, { revision: draft.revision, ...purchase }), intent);
        } catch (failure) {
            if (saved && purchase) onDraftPersisted?.(saved);
            if (!handleSessionError(failure)) {
                const field = Object.hasOwn(addDraftErrorFields, failure.code) ? addDraftErrorFields[failure.code]
                    : failure.code === 'INVALID_SUBSCRIPTION_SCOPE' && depth ? scopeType + 'Id' : null;
                if (intent === 'submit') {
                    if (field && failure.message) setFieldErrors({ [field]: failure.message });
                    const reason = failure.message || 'Try again.';
                    const savedMessage = confirmsWithoutReview
                        ? 'Draft changes saved. Purchase confirmation failed. '
                        : 'Draft changes saved. Approval submission could not be confirmed. ';
                    setError(saved ? savedMessage + reason : reason);
                    setFocusAttempt(attempt => attempt + 1);
                    return;
                }
                if ((simpleAdd || compactDomain || activeSubscription || (fullAdd && !saved) || field === 'costCenterId') && field && failure.message) {
                    setFieldErrors({ [field]: failure.message });
                    return;
                }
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

    function changeInvoice(name, value) {
        setInvoice(current => ({ ...current, [name]: value }));
        const key = 'invoice' + name[0].toUpperCase() + name.slice(1);
        if (fieldErrors[key]) setFieldErrors(current => ({ ...current, [key]: undefined }));
    }

    async function saveActiveDomain() {
        const subscriptionName = fields.subscriptionName.trim();
        const amount = fields.purchaseAmount.trim();
        const currency = fields.purchaseCurrency.trim().toUpperCase();
        const recurring = fields.billingCycle !== 'one_time';
        const expiryField = recurring ? 'renewalDate' : 'endDate';
        const expiry = fields[expiryField];
        const mime = invoiceMime(invoice.file);
        const errors = {};
        if (!subscriptionName) errors.subscriptionName = 'Enter a domain name.';
        if (!fields.billingCycle) errors.billingCycle = 'Select the billing cycle.';
        if (scopeType === 'unassigned') errors.scopeType = 'Select the organizational scope.';
        else if (!scopeValid) errors.scopeType = 'Select an eligible organizational scope.';
        if (!fields.ownerEmployeeId) errors.ownerEmployeeId = 'Select the domain owner.';
        if (!fields.responsibleManagerUserId) errors.responsibleManagerUserId = 'Select the responsible IT manager.';
        if (!fields.startDate) errors.startDate = 'Enter the registration date.';
        if (!expiry) errors[expiryField] = 'Enter the expiry or renewal date.';
        else if (fields.startDate && expiry <= fields.startDate) errors[expiryField] = 'The expiry or renewal date must be after registration.';
        if (!subscriptionAmountInputPattern.test(amount)) errors.purchaseAmount = 'Enter the purchase amount.';
        if (!/^[A-Z]{3}$/.test(currency)) errors.purchaseCurrency = 'Select the purchase currency.';
        if (!invoice.number.trim()) errors.invoiceNumber = 'Enter the invoice number.';
        if (!invoice.date) errors.invoiceDate = 'Enter the invoice date.';
        if (invoice.file && !mime) errors.invoiceFile = 'Attach the invoice as a PDF, PNG or JPG file, or leave it empty.';
        if (!invoice.verified) errors.invoiceVerified = 'Confirm that you verified the invoice, amount and dates.';
        setError('');
        setFieldErrors(errors);
        if (Object.keys(errors).length) {
            setFocusAttempt(attempt => attempt + 1);
            return;
        }
        const payload = {
            subscriptionName, ...(vendorId && { vendorId: Number(vendorId) }), ...(productId && { productId: Number(productId) }),
            ...commercialPayload(fields, null, true), billingCycle: fields.billingCycle,
            scopeType, scopeId: depth ? Number(scopeId) : null, sourceCost: null,
            purchaseDraft: { pricingModel: 'fixed', fixedPrice: amount, currency },
        };
        pending.current = true;
        setSaving(true);
        setBusyIntent('activate');
        let draft = null;
        try {
            const saved = await api.createDraft(payload);
            draft = saved.item ?? saved;
            const recorded = await contractApi.recordInvoice(draft.id, {
                invoiceNumber: invoice.number.trim(), invoiceDate: invoice.date, currency, amount,
            });
            if (invoice.file) {
                await contractApi.uploadDocument(draft.id, invoice.file, {
                    documentType: 'invoice', relatedRecordId: String(recorded.id), mimeType: mime,
                });
            }
            const current = await domainsApi.getSubscription(draft.id);
            onSaved(await subscriptionApi.activateLicensePurchase(draft.id, {
                revision: (current.item ?? current).revision, pricingModel: 'fixed', fixedPrice: amount, currency,
                billingCycle: fields.billingCycle, effectiveFrom: fields.startDate,
                renewalDate: recurring ? fields.renewalDate : null, verified: true,
            }), 'activate');
        } catch (failure) {
            if (!handleSessionError(failure)) {
                const reason = failure.message || 'Try again.';
                if (draft) {
                    // Saving again would create a second domain, so finish this one from its Draft instead.
                    setDomainLeftDraft(true);
                    onDraftPersisted?.(draft);
                    setError('The domain was saved as a Draft but could not be activated. ' + reason
                        + ' Close this window and finish it from the domain\'s Edit and Invoices.');
                } else {
                    const fieldName = addDraftErrorFields[failure.code];
                    if (fieldName && failure.message) setFieldErrors({ [fieldName]: failure.message });
                    else setError(reason);
                }
            }
        } finally {
            pending.current = false;
            setSaving(false);
            setBusyIntent('');
        }
    }

    const fieldError = name => fieldErrors[name] && <p className="subscription-form-error" role="alert">{fieldErrors[name]}</p>;

    const field = (name, definitions = generalFields) => <CommercialInput key={name} name={name}
        definition={definitions[name]} fields={fields} update={update} savedValue={item?.[name]} error={fieldErrors[name]}/>;
    const showRenewal = fields.billingCycle !== 'one_time';
    const showMaximumUsers = !seatless || Boolean(fields.maximumAllowedUsers);
    const showRenewalNotice = showRenewal && Boolean(fields.billingCycle || fields.renewalNoticeDays);
    const showCostCenter = canChooseCostCenter || Boolean(costCenterId);
    const billingCycleSelect = <div><label>Billing cycle
        <select value={fields.billingCycle} aria-invalid={fieldErrors.billingCycle ? true : undefined}
            aria-describedby={fieldErrors.billingCycle ? cycleErrorId : undefined} onChange={event => update('billingCycle', event.target.value)}>
            <option value="">Unknown</option>
            {subscriptionBillingOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
    </label>{fieldErrors.billingCycle && <p className="subscription-form-error" id={cycleErrorId}>{fieldErrors.billingCycle}</p>}</div>;

    const autoRenewalSelect = <label>Auto renewal
        <select value={fields.autoRenewal} disabled={compactDomain && !showRenewal}
            onChange={event => update('autoRenewal', event.target.value)}>
            <option value="" disabled={compactDomain}>Unknown</option><option value="true">Yes</option><option value="false">No</option>
        </select>
    </label>;
    const sourceCostInputs = <div className="subscription-form-row">
        <CurrencySelect label="Currency" value={fields.currency} error={fieldErrors.currency} onChange={value => update('currency', value)}/>
        <SubscriptionMoneyInput label="Monthly amount" currency={fields.currency} billingCycle="monthly" error={fieldErrors.monthlyAmount}
            value={fields.monthlyAmount} onValueChange={value => update('monthlyAmount', value)}/>
    </div>;
    const equivalentCostInputs = <div className="subscription-form-row">
        <label>Equivalent currency
            <input value={fields.equivalentCurrency} maxLength={3} onChange={event => update('equivalentCurrency', event.target.value)}/>
        </label>
        <SubscriptionMoneyInput label="Equivalent amount" currency={fields.equivalentCurrency}
            value={fields.equivalentAmount} onValueChange={value => update('equivalentAmount', value)}/>
    </div>;
    const costCenterInput = <CatalogSelect key={departmentId} api={api} kind="costCenters" parentField="departmentId"
        parentId={departmentId} label="Cost Center" disabled={!canChooseCostCenter}
        selected={fields.costCenterIdChoice} error={fieldErrors.costCenterId} onChange={option => selectChoice('costCenterId', option)}
        optionLabel={costCenterLabel} handleSessionError={handleSessionError}
        emptyMessage="No active cost centers are available for this department."
        placeholder={canChooseCostCenter ? 'No Cost Center' : 'Select an active Department first'}/>;

    // A browser cannot show a validation message inside a closed section, so open it first.
    function revealInvalid(event) {
        const section = event.target.closest('details');
        if (section && !section.open) section.open = true;
    }

    const contact = ([key, label, kind]) => <CatalogSelect key={key} api={api} kind={kind}
        label={compactDomain && key === 'ownerEmployeeId' ? 'Owner' : label} selected={fields[key + 'Choice']}
        error={fieldErrors[key]} onChange={option => selectChoice(key, option)} optionLabel={option => option.fullName}
        placeholder="None" handleSessionError={handleSessionError}/>;

    const addOwner = (label, optionLabel, emptyMessage) => <CatalogSelect
        key={ownerScope ? ownerScope.scopeType + ':' + (ownerScope.scopeId ?? '') : 'unassigned'}
        api={api} kind="owners" ownerScope={ownerScope} label={label} disabled={!ownerScope}
        placeholder={!ownerScope ? (fullAdd ? 'Select a BUH, Division or Department first' : 'Select an organizational scope first')
            : fields.ownerEmployeeId ? 'None' : 'Search by name or employee code'}
        selected={fields.ownerEmployeeIdChoice} error={fieldErrors.ownerEmployeeId} emptyMessage={emptyMessage}
        onChange={option => selectChoice('ownerEmployeeId', option)} optionLabel={optionLabel}
        handleSessionError={handleSessionError}/>;

    const showDraftValidation = simpleAdd || fullAdd || (workspace === 'manager' && simplified && !metadataOnly);
    const fieldErrorMessages = Object.entries(fieldErrors).filter(([, message]) => message);
    const purchaseErrorMessages = Object.entries(purchaseErrors).filter(([, message]) => message);
    const hasFieldErrors = fieldErrorMessages.length > 0 || purchaseErrorMessages.length > 0;
    return <form ref={form} className="subscription-form" noValidate={showDraftValidation} onSubmit={submit} onInvalidCapture={revealInvalid}>
        {error && (hasFieldErrors || error !== purchaseValidationMessage) && <div className="subscription-form-error subscription-validation-summary" role="alert"
            aria-label="Subscription form validation" ref={validationSummary} tabIndex={-1}>
            <p>{error}</p>
            {hasFieldErrors && <ul>
                {fieldErrorMessages.map(([name, message]) => <li key={name}>{message}</li>)}
                {purchaseErrorMessages.map(([name, message]) => <li key={name} id={purchaseValidationId + '-' + name}>{message}</li>)}
            </ul>}
        </div>}
        <fieldset className="subscription-form-fields" disabled={saving}>
            {canChooseActive && !persisted && <>
                <fieldset className="subscription-add-status"><legend>Status</legend>
                    {[['draft', 'Draft'], ['active', 'Active']].map(([value, label]) => <label key={value}>
                        <input type="radio" name="addStatus" value={value} checked={addStatus === value} onChange={() => chooseAddStatus(value)}/>
                        {label}
                    </label>)}
                </fieldset>
                <p className="subscription-form-hint">{domain ? (domainActive
                    ? 'Enter the purchase and invoice details. Save records the invoice and makes the domain Active.'
                    : 'Save the basic details now and complete the rest later.') : !fullAdd
                    ? purchaseSeed ? 'Only the fields shown here are saved. Choose Active again to return to the other details you entered.'
                        : 'Save the basic details now and complete the rest later.'
                    : canActivate ? 'Complete all required details, then Save to make the subscription Active.'
                        : canSubmit && confirmsWithoutReview ? 'Complete all required details, then Confirm Purchase to activate.'
                            : canSubmit ? 'Complete all required details, then Submit for Approval. It becomes Active once approved.'
                                : (blocker ?? 'Activation is not available to you under the current approval settings.')
                                    + ' Save keeps all the details you enter as a Draft; it will not be Active until it is approved.'}</p>
            </>}
            {((simplified && !fullAdd) || persisted || compactDomain || metadataOnly) && <p className="subscription-form-status">Status: {statusLabel(item?.status ?? 'draft')}</p>}
            {activeSubscription && <div className="admin-records-actions">
                <button type="button" className="admin-records-button" onClick={editContract}>Edit contract and pricing</button>
            </div>}
            {metadataOnly && compactDomain && <SavedDomainFields item={item}/>}
            {(!metadataOnly || activeSubscription) && <>
            <label>{domain ? 'Domain name' : 'Subscription name'}
                <input autoFocus required maxLength={255} value={fields.subscriptionName}
                    aria-invalid={fieldErrors.subscriptionName ? true : undefined}
                    aria-describedby={fieldErrors.subscriptionName ? nameErrorId : undefined}
                    onChange={event => update('subscriptionName', event.target.value)}/>
            </label>
            {fieldErrors.subscriptionName && <p className="subscription-form-error" role="alert" id={nameErrorId}>{fieldErrors.subscriptionName}</p>}
            <div className="subscription-form-row">
                <CatalogSelect api={api} kind="vendors" label="Vendor"
                    placeholder={simpleAdd ? 'Any vendor' : 'Optional: search and select vendor'}
                    selected={fields.vendorIdChoice} error={fieldErrors.vendorId} onChange={option => selectChoice('vendorId', option)}
                    optionLabel={option => option.vendorName} handleSessionError={handleSessionError}/>
                <CatalogSelect key={vendorId} api={api} kind="products" parentField="vendorId" parentId={vendorId}
                    label="Product" placeholder="Optional: search and select product"
                    emptyMessage={!domain && vendorId ? 'No matching active products for this vendor.' : undefined}
                    selected={fields.productIdChoice} error={fieldErrors.productId}
                    onChange={option => selectChoice('productId', option)} handleSessionError={handleSessionError}
                    optionLabel={option => !vendorId && option.vendorName
                        ? option.productName + ' \u2014 ' + option.vendorName : option.productName}/>
            </div>
            <div className="subscription-form-row">
                {!activeSubscription && billingCycleSelect}
                <div><label>Organizational scope
                    <select value={scopeType} aria-invalid={fieldErrors.scopeType ? true : undefined}
                        aria-describedby={fieldErrors.scopeType ? scopeErrorId : undefined} onChange={event => update('scopeType', event.target.value)}>
                        {scopeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                </label>{fieldErrors.scopeType && <p className="subscription-form-error" id={scopeErrorId}>{fieldErrors.scopeType}</p>}</div>
            </div>
            {(depth >= 1 || simplified || compactDomain) && <div className="subscription-form-row">
                <ScopeSelect label="BUH" value={buhId} onChange={value => update('buhId', value)}
                    choice={buhs} options={eligibleBuhs} error={fieldErrors.buhId} required={depth >= 1 && !savedUnownedScope} enabled={listDepth >= 1}
                    name={item => item.name || formatBuhLabel({ code: item.buhCode, headName: item.headEmployee?.fullName, id: item.id })}
                    placeholder={listDepth < 1 ? 'Not applicable' : savedUnownedScope ? 'No parent BUH' : 'Select a BUH'}/>
                {(depth >= 2 || simplified || compactDomain) && <ScopeSelect label="Division" value={divisionId} onChange={value => update('divisionId', value)}
                    choice={divisions} options={eligibleDivisions} error={fieldErrors.divisionId}
                    required={depth >= 2 && !savedOrphanDepartment} enabled={listDepth >= 2 && buhValid}
                    name={item => item.divisionName} placeholder={listDepth < 2 ? 'Not applicable' : savedOrphanDepartment ? 'No parent Division'
                        : buhValid ? 'Select a Division' : 'Select a BUH first'}/>}
            </div>}
            {(depth >= 3 || simplified || compactDomain) && <div className="subscription-form-row">
                <ScopeSelect label="Department" value={departmentId} onChange={value => update('departmentId', value)}
                    choice={departments} options={eligibleDepartments} error={fieldErrors.departmentId}
                    required={depth >= 3} enabled={listDepth >= 3 && buhValid && divisionValid}
                    name={item => item.departmentName} placeholder={listDepth < 3 ? 'Not applicable'
                        : divisionValid ? 'Select a Department' : 'Select a Division first'}/>
                {compactDomain && contact(contactFields[0])}
                {simplified && loadedItem && showCostCenter && costCenterInput}
            </div>}
            <ChoiceError choice={buhs} label="BUHs"/>
            <ChoiceError choice={divisions} label="Divisions"/>
            <ChoiceError choice={departments} label="Departments"/>
            {simpleAdd && <>
                {addOwner('Employee Name', ownerOptionLabel)}
                {!domainActive && <>
                    {sourceCostInputs}
                    <p className="subscription-form-hint">The monthly amount is optional and unverified.</p>
                </>}
            </>}
            {domainActive && <>
                {contact(contactFields[1])}
                <div className="subscription-form-row">
                    {field('startDate', domainDateFields)}
                    {field(showRenewal ? 'renewalDate' : 'endDate', domainDateFields)}
                </div>
                {showRenewal && autoRenewalSelect}
                <div className="subscription-form-row">
                    <SubscriptionMoneyInput label="Purchase amount" currency={fields.purchaseCurrency}
                        value={fields.purchaseAmount} error={fieldErrors.purchaseAmount}
                        onValueChange={value => update('purchaseAmount', value)}/>
                    <CurrencySelect label="Purchase currency" value={fields.purchaseCurrency}
                        error={fieldErrors.purchaseCurrency} onChange={value => update('purchaseCurrency', value)}/>
                </div>
                <div className="subscription-form-row">
                    <div><label>Invoice number
                        <input maxLength={100} value={invoice.number} aria-invalid={fieldErrors.invoiceNumber ? true : undefined}
                            onChange={event => changeInvoice('number', event.target.value)}/>
                    </label>{fieldError('invoiceNumber')}</div>
                    <div><label>Invoice date
                        <input type="date" min="1000-01-01" max="9999-12-31" value={invoice.date}
                            aria-invalid={fieldErrors.invoiceDate ? true : undefined}
                            onChange={event => changeInvoice('date', event.target.value)}/>
                    </label>{fieldError('invoiceDate')}</div>
                </div>
                <div><label>Invoice file (optional: PDF, PNG or JPG)
                    <input type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                        aria-invalid={fieldErrors.invoiceFile ? true : undefined}
                        onChange={event => changeInvoice('file', event.target.files?.[0] ?? null)}/>
                </label>{fieldError('invoiceFile')}</div>
                <p className="subscription-form-hint">The invoice amount and currency are taken from the purchase amount above.</p>
                <label className="subscription-purchase-verification">
                    <input type="checkbox" checked={invoice.verified} onChange={event => changeInvoice('verified', event.target.checked)}/>
                    I verified the supplier invoice, purchase amount, registration and expiry dates, and domain ownership.
                </label>{fieldError('invoiceVerified')}
            </>}
            </>}
            {compactDomain && (metadataOnly ? contact(contactFields[0]) : <>
                    <div className="subscription-form-row">
                        {field('startDate', domainDateFields)}
                        {field(showRenewal ? 'renewalDate' : 'endDate', domainDateFields)}
                    </div>
                    {autoRenewalSelect}
                    <div className="subscription-form-row">
                        <SubscriptionMoneyInput label="Purchase amount" currency={fields.purchaseCurrency}
                            value={fields.purchaseAmount} error={fieldErrors.purchaseAmount}
                            onValueChange={value => update('purchaseAmount', value)}/>
                        <CurrencySelect label="Purchase currency" value={fields.purchaseCurrency}
                            error={fieldErrors.purchaseCurrency} onChange={value => update('purchaseCurrency', value)}/>
                    </div>
            </>)}
            {simplified && <>
            <div className="subscription-form-row">
                {!domain ? <>
                    {addOwner('Subscription owner', option => option.fullName, ownerScope && ownerScope.scopeType !== 'organization'
                        ? 'No matching active employees in the selected ' + formatScopeLevel(ownerScope.scopeType) + '.' : undefined)}
                    {contact(contactFields[1])}
                </> : contactFields.map(contact)}
            </div>
            {!metadataOnly && <>
            <FormSection title="Subscription configuration">
                <div className="subscription-form-row">
                    {field('planName', termFields)}
                    {field(simplified ? 'purchaseOrderNumber' : 'maximumAllowedUsers', termFields)}
                </div>
                <div className="subscription-form-row">
                    {field('startDate', termFields)}{field('endDate', termFields)}
                </div>
                <div className="subscription-form-row">
                    {field('billingStartDate', termFields)}
                    {showRenewal && field('renewalDate', termFields)}
                </div>
                {showRenewal && <div className="subscription-form-row">
                    {autoRenewalSelect}
                    {!simplified && field('renewalNoticeDays', termFields)}
                </div>}
            </FormSection>
            {showPurchase && <FormSection title={imported ? 'Opening purchase' : 'Purchase and activation'}>
                <p>{fullAdd && canActivate
                    ? 'Save requires the confirmed price, entitlement, and contract details and makes the subscription Active.'
                    : purchaseActions?.approvalPolicy?.adminDirectActivation === true && canActivate
                        ? 'Save as Draft keeps incomplete purchase details. Save & Activate requires the confirmed price, entitlement, and contract details and makes the subscription Active without an approval request.'
                        : <>{fullAdd ? 'Save' : 'Save as Draft'} keeps incomplete purchase details. Submit for Approval requires the confirmed price, entitlement, and contract details.
                    When review is required, a configured IT Admin decides before activation.</>}</p>
                <ChoiceError choice={types} label="License types"/>
                <OpeningPurchaseFields embedded item={item ?? (purchaseSeed && { purchaseDraft: purchaseSeed })} types={types} seatless={seatless} preparation={imported} domain={domain}
                    simplify={simplified}
                    submission={!canActivate} billingCycle={fields.billingCycle} defaultCurrency={fields.currency.trim().toUpperCase()}
                    defaultLicenseTypeId={fields.productIdChoice?.defaultLicenseTypeId} handleSessionError={handleSessionError}
                    disabled={saving} onDraftChanged={setEnteredPurchase} validationId={purchaseValidationId} validationErrors={purchaseErrors}
                    onFieldChanged={name => {
                        if (purchaseErrors[name]) setPurchaseErrors(current => ({ ...current, [name]: undefined }));
                    }}/>
                {blocker && <p role="status">{blocker}</p>}
                {canPrepare && !canSubmit && !canActivate && !blocker &&
                    <p role="status">{imported ? 'Finance approval configuration and submission access are required.'
                        : 'Purchase confirmation requires a configured approval policy and permission.'} The subscription stays in Draft.</p>}
            </FormSection>}
            {simplified && <>
                {!showPurchase && item && <SavedSubscriptionFields item={item}/>}
                {(showMaximumUsers || showRenewalNotice || (!loadedItem && showCostCenter)) && <FormSection title="Optional contract terms" collapsible>
                    {(showMaximumUsers || showRenewalNotice) && <div className="subscription-form-row">
                        {showMaximumUsers && field('maximumAllowedUsers', termFields)}
                        {showRenewalNotice && field('renewalNoticeDays', termFields)}
                    </div>}
                    {!loadedItem && showCostCenter && costCenterInput}
                </FormSection>}
                <FormSection title="Source cost information" collapsible>
                    <p>Optional unverified source amounts saved with the draft.</p>
                    {sourceCostInputs}
                    {equivalentCostInputs}
                </FormSection>
            </>}
            </>}
            {activeSubscription && <FormSection title="Current contract" collapsible>
                <SavedSubscriptionFields item={item} includeContract/>
            </FormSection>}
            </>}
            {!simpleAdd && <FormSection title={compactDomain ? 'Advanced details' : 'References and notes'} collapsible>
                {compactDomain && <>
                    {contact(contactFields[1])}
                    {!metadataOnly && <>
                        <div className="subscription-form-row">
                            {field('billingStartDate', termFields)}
                            {showRenewal && field('endDate', { endDate: ['Registration end date', null, 'date'] })}
                        </div>
                        {showRenewal && field('renewalNoticeDays', termFields)}
                        {field('purchaseOrderNumber', termFields)}
                    </>}
                </>}
                {field('description')}
                <div className="subscription-form-row">
                    {field('subscriptionReferenceId')}{field('externalVendorAccountId')}
                </div>
                {field('vendorPortalUrl')}{field('internalNotes')}
            </FormSection>}
        </fieldset>
        <div className="admin-records-actions subscription-form-actions">
            {domainActive && !domainLeftDraft && <button type="submit" name="intent" value="activate"
                className="admin-records-button admin-records-primary" disabled={saving}>
                {busyIntent === 'activate' ? 'Activating…' : 'Save'}
            </button>}
            {!(fullAdd && canActivate) && !domainActive && <button type="submit" name="intent" value="draft" className={'admin-records-button' + (showPurchase ? '' : ' admin-records-primary')}
                disabled={saving || (!simpleAdd && !compactDomain && !ready)} formNoValidate={!simpleAdd && !metadataOnly}>
                {busyIntent === 'draft' ? 'Saving…' : simpleAdd ? (domain ? 'Save Domain' : 'Save')
                    : metadataOnly || compactDomain ? 'Save Changes' : fullAdd ? 'Save' : 'Save as Draft'}
            </button>}
            {(canSubmit || (canPrepare && imported)) && <button type="submit" name="intent" value="submit" className="admin-records-button admin-records-primary"
                disabled={!canSubmit || saving || (!seatless && !types.items?.length)} formNoValidate>
                {busyIntent === 'submit' ? (confirmsWithoutReview ? 'Confirming…' : 'Submitting…')
                    : confirmsWithoutReview ? 'Confirm Purchase' : 'Submit for Approval'}
            </button>}
            {canActivate && <button type="submit" name="intent" value="activate" className="admin-records-button admin-records-primary"
                disabled={(!ready && !fullAdd) || saving || (!seatless && !types.items?.length)}>
                {busyIntent === 'activate' ? 'Activating…' : fullAdd ? 'Save' : 'Save & Activate'}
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
    const [requestSaving, setRequestSaving] = useState(false);
    const [editingContract, setEditingContract] = useState(false);
    const amendment = useChoices(editingContract ? loadAmendment : null, record?.id, handleSessionError);
    const load = domain ? getDomainDraft : getDraft;
    const detail = useChoices(record ? load : null, record?.id, handleSessionError);
    const purchase = activation || submission || preparation;
    const domainVerification = domain && activation && (detail.items?.item?.status ?? record?.status) === 'pending_approval';
    const canVerifyDomain = domainVerification && detail.items?.actions?.activateDomain === true;
    const canSavePurchase = purchase && !domainVerification
        && detail.items?.actions?.[preparation ? 'preparePurchase' : submission ? 'submit' : 'activate'] === true;
    const seatless = domain || detail.items?.item?.seatlessPurchase === true;
    const types = useChoices(canSavePurchase && !seatless ? loadActiveTypes : null, undefined, handleSessionError);
    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        if (!saving && !requestSaving) onClose();
    }

    return <dialog ref={dialog} className="admin-records-dialog subscription-editor" aria-labelledby={title}
        aria-busy={saving || requestSaving || detail.loading || types.loading || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" aria-label="Close editor" className="admin-records-dialog-dismiss" disabled={saving || requestSaving} onClick={close}>
                <X size={20} aria-hidden="true"/>
            </button>
            <h2 id={title}>{preparation ? 'Opening Purchase' : submission ? 'Submit ' + (domain ? 'domain' : 'subscription') + ' for approval'
                : (activation ? domain ? 'Verify & Activate ' : 'Save & Activate ' : record ? 'Edit ' : 'Add ')
                    + (domain ? 'Domain' : 'Subscription')}</h2>
            {detail.loading && <p role="status">Loading subscription details…</p>}
            <ChoiceError choice={detail} label="Subscription details"/>
            {purchase && detail.items && !canSavePurchase && !canVerifyDomain && <p role="alert">
                {preparation ? 'This subscription is not available for opening purchase preparation.'
                    : submission ? 'This subscription is not eligible for submission.' : 'This subscription is not eligible for activation.'}
            </p>}
            {canVerifyDomain && <DomainPurchaseActivation item={detail.items.item} saving={saving} setSaving={setSaving}
                onClose={close} onSaved={onSaved} handleSessionError={handleSessionError}/>}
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
            {!purchase && record && detail.items?.actions?.edit &&
                <PurchaseReadiness readiness={detail.items.item?.purchaseReadiness} missingOnly submissionOnly={!domain}
                    directActivation={detail.items.actions.activate === true && detail.items.actions.approvalPolicy?.adminDirectActivation === true}/>}
            {!purchase && !editingContract && (!record || detail.items?.actions?.edit) && <DraftFields item={detail.items?.item} domain={domain} saving={saving || requestSaving}
                setSaving={setSaving} onClose={close} onSaved={onSaved} onDraftPersisted={onDraftPersisted}
                handleSessionError={handleSessionError} workspace={workspace}
                purchaseActions={record ? detail.items?.actions : listActions} onAmendment={() => setEditingContract(true)}/>}
            {editingContract && <>
                {amendment.loading && <p role="status">Loading the saved contract and pricing...</p>}
                <ChoiceError choice={amendment} label="Contract revision"/>
                {amendment.items?.available && <ContractAmendmentForm item={detail.items.item} options={amendment.items}
                    saving={saving} setSaving={setSaving} onBack={() => setEditingContract(false)} onSaved={onSaved}
                    handleSessionError={handleSessionError}/>}
                {amendment.items?.available === false && <p role="status">{amendment.items.blocker}</p>}
                {!amendment.items?.available && <button type="button" className="admin-records-button"
                    onClick={() => setEditingContract(false)}>Back to subscription details</button>}
            </>}
            {!purchase && !domain && workspace === 'manager' && ['draft', 'active', 'suspended'].includes(detail.items?.item?.status) &&
                <SubscriptionStatusChange subscriptionId={record.id} handleSessionError={handleSessionError}
                    disabled={saving} showCancellationBlocker onBusy={setRequestSaving}/>}
        </div>
    </dialog>;
}
