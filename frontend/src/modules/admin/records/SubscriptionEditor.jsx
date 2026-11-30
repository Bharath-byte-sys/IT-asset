import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { organizationApi, subscriptionOrganizationApi } from '../../../api/organization.api.js';
import { licenseSetupApi } from '../../../api/license-setup.api.js';
import { domainsApi, subscriptionApi } from '../../../api/subscription.api.js';
import { PagedSelect } from '../../../components/common/PagedSelect.jsx';

import { SubscriptionOpeningPurchase } from './SubscriptionOpeningPurchase.jsx';
import { costCenterLabel, productBillingCycle, statusLabel, subscriptionCycles } from './subscriptionPresentation.js';

const scopeOptions = [
    ['unassigned', 'Unassigned'], ['organization', 'Organization-wide'],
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
    return <PagedSelect {...props} load={load}/>;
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
            status: item.costCenterStatus,
        },
        currency: cost?.currency ?? '',
        monthlyAmount: cost?.monthlyAmount ?? '',
        equivalentCurrency: cost?.equivalentCurrency ?? '',
        equivalentAmount: cost?.equivalentAmount ?? '',
    };
}

function DraftFields({ item, domain, saving, setSaving, onClose, onSaved, handleSessionError, workspace }) {
    const [fields, setFields] = useState(() => initialDraft(item));
    const [error, setError] = useState('');
    const pending = useRef(false);
    const { vendorId, productId, scopeType, buhId, divisionId, departmentId, costCenterId } = fields;
    const metadataOnly = item?.status === 'active';
    const depth = metadataOnly ? 0 : scopeDepth[scopeType] ?? 0;
    const scopeId = [null, buhId, divisionId, departmentId][depth];
    // Preserve an existing leaf without a parent so old drafts still open and save.
    const savedUnownedScope = depth >= 2 && !buhId && item?.buhId == null
        && scopeType === item?.scopeType && scopeId === idText(item.scopeId) && scopeId !== '';
    const savedOrphanDepartment = savedUnownedScope && depth === 3 && !divisionId && item.divisionId == null;
    const shouldListDivisions = depth >= 2 && (buhId || (savedUnownedScope && divisionId));
    const shouldListDepartments = depth === 3 && ((divisionId && (buhId || savedUnownedScope)) || savedOrphanDepartment);
    const api = domain ? domainsApi : subscriptionApi;
    const lookups = workspace === 'manager' ? managerScopeLookups : adminScopeLookups;
    const buhs = useChoices(depth ? lookups.listBuhs : null, undefined, handleSessionError);
    const divisions = useChoices(shouldListDivisions ? lookups.listDivisions : null, buhId, handleSessionError);
    const departments = useChoices(shouldListDepartments ? lookups.listDepartments : null, buhId + '/' + divisionId, handleSessionError);
    const eligibleBuhs = (buhs.items ?? []).filter(buh => isActive(buh)
        || (scopeType === item?.scopeType && idText(buh.id) === idText(item.buhId)));
    const eligibleDivisions = (divisions.items ?? []).filter(division => idText(division.buh?.id) === buhId
        && (buhId || idText(division.id) === divisionId));
    const eligibleDepartments = (departments.items ?? []).filter(department => idText(department.buh?.id) === buhId
        && idText(department.division?.id) === divisionId && (buhId || idText(department.id) === departmentId)
        && (department.status == null || isActive(department)
            || (item?.scopeType === 'department' && idText(department.id) === idText(item.departmentId ?? item.scopeId))));
    const buhValid = savedUnownedScope || hasId(eligibleBuhs, buhId);
    const divisionValid = savedOrphanDepartment || hasId(eligibleDivisions, divisionId);
    const canChooseCostCenter = !domain && depth === 3 && hasId(eligibleDepartments, departmentId);
    function selectChoice(name, option) {
        update(name, idText(option?.id), option);
    }

    function update(name, value, option) {
        setFields(current => {
            const useDefault = !domain && !item && !current.billingCycleEdited;
            const product = name === 'productId' ? option : null;
            const billingCycle = name === 'billingCycle' ? value
                : useDefault && product ? productBillingCycle(product)
                    : useDefault && name === 'vendorId' ? '' : current.billingCycle;
            return {
                ...current, [name]: value, billingCycle,
                ...(option !== undefined && { [name + 'Choice']: option }),
                billingCycleEdited: name === 'billingCycle' || current.billingCycleEdited,
                ...(name === 'vendorId' && { productId: '', productIdChoice: null }),
                ...(!domain && billingCycle === 'one_time' && current.billingCycle !== 'one_time' && {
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
    const ready = metadataOnly || Boolean(vendorId && productId && scopeValid && (!costCenterId || canChooseCostCenter));
    async function submit(event) {
        event.preventDefault();
        if (pending.current || !ready) return;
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
        const validAmount = value => /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(value);
        if (!metadataOnly && hasCost && (!validCurrency(currency) || !validAmount(monthlyAmount)
            || ((equivalentCurrency || equivalentAmount) && (!validCurrency(equivalentCurrency)
                || equivalentCurrency === currency || !validAmount(equivalentAmount))))) {
            setError('Enter a three-letter currency and monthly amount. An optional equivalent needs a different currency and amount.');
            return;
        }
        const commercial = !domain || metadataOnly ? commercialPayload(fields, item, !metadataOnly) : {};
        if (metadataOnly && !Object.keys(commercial).length) {
            onClose();
            return;
        }
        const payload = metadataOnly ? { ...commercial, revision: item.revision } : {
            subscriptionName, vendorId: Number(vendorId), productId: Number(productId), ...commercial,
            billingCycle: fields.billingCycle || null, scopeType, scopeId: depth ? Number(scopeId) : null,
            ...(!domain && (costCenterId || item?.costCenterId != null) && { costCenterId: costCenterId ? Number(costCenterId) : null }),
            sourceCost: hasCost ? { currency, monthlyAmount, ...(equivalentCurrency && { equivalentCurrency, equivalentAmount }) } : null,
            ...(item?.revision && { revision: item.revision }),
        };
        pending.current = true;
        setSaving(true);
        try {
            const saved = metadataOnly ? await api.updateCommercialMetadata(item.id, payload)
                : item ? await api.updateDraft(item.id, payload) : await api.createDraft(payload);
            onSaved(saved);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not save the subscription. Try again.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    const field = (name, definitions = generalFields) => <CommercialInput key={name} name={name}
        definition={definitions[name]} fields={fields} update={update} savedValue={item?.[name]}/>;

    return <form className="subscription-form" onSubmit={submit}>
        <fieldset className="subscription-form-fields" disabled={saving}>
            {(!domain || metadataOnly) && <p>Status: {statusLabel(item?.status ?? 'draft')}</p>}
            {!metadataOnly && <>
            <label>{domain ? 'Domain name' : 'Subscription name'}
                <input autoFocus required maxLength={255} value={fields.subscriptionName}
                    onChange={event => update('subscriptionName', event.target.value)}/>
            </label>
            <div className="subscription-form-row">
                <CatalogSelect api={api} kind="vendors" label="Vendor" placeholder="Select vendor" required
                    selected={fields.vendorIdChoice} onChange={option => selectChoice('vendorId', option)}
                    optionLabel={option => option.vendorName} handleSessionError={handleSessionError}/>
                <CatalogSelect key={vendorId} api={api} kind="products" parentField="vendorId" parentId={vendorId}
                    label="Product" placeholder={vendorId ? 'Select product' : 'Select a vendor first'} disabled={!vendorId} required
                    selected={fields.productIdChoice} onChange={option => selectChoice('productId', option)}
                    optionLabel={option => option.productName} handleSessionError={handleSessionError}/>
            </div>
            </>}
            {(!domain || metadataOnly) && <fieldset className="subscription-cost-fields">
                <legend>General information</legend>
                {field('description')}
                <div className="subscription-form-row">
                    {field('subscriptionReferenceId')}{field('externalVendorAccountId')}
                </div>
                <div className="subscription-form-row">
                    {contactFields.map(([key, label, kind]) => <CatalogSelect key={key} api={subscriptionApi} kind={kind}
                        label={label} selected={fields[key + 'Choice']} onChange={option => selectChoice(key, option)}
                        optionLabel={option => option.fullName} placeholder="Unassigned" handleSessionError={handleSessionError}/>)}
                </div>
            </fieldset>}
            {!metadataOnly && <>
            {domain && <label>Billing cycle
                <select value={fields.billingCycle} onChange={event => update('billingCycle', event.target.value)}>
                    <option value="">Unknown</option>
                    {subscriptionCycles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
            </label>}
            <div className="subscription-form-row">
                <label>Organizational scope
                    <select value={scopeType} onChange={event => update('scopeType', event.target.value)}>
                        {scopeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                </label>
                {depth >= 1 && <ScopeSelect label="BUH" value={buhId} onChange={value => update('buhId', value)}
                    choice={buhs} options={eligibleBuhs} required={!savedUnownedScope}
                    name={item => item.name || item.headEmployee?.fullName || item.buhName || item.buhCode || 'BUH ' + item.id}
                    placeholder={savedUnownedScope ? 'No parent BUH' : 'Select a BUH'}/>}
            </div>
            {depth >= 2 && <div className="subscription-form-row">
                <ScopeSelect label="Division" value={divisionId} onChange={value => update('divisionId', value)}
                    choice={divisions} options={eligibleDivisions} required={!savedOrphanDepartment} enabled={buhValid}
                    name={item => item.divisionName} placeholder={savedOrphanDepartment ? 'No parent Division'
                        : buhValid ? 'Select a Division' : 'Select a BUH first'}/>
                {depth >= 3 && <ScopeSelect label="Department" value={departmentId} onChange={value => update('departmentId', value)}
                    choice={departments} options={eligibleDepartments} enabled={buhValid && divisionValid}
                    name={item => item.departmentName} placeholder={divisionValid ? 'Select a Department' : 'Select a Division first'}/>}
            </div>}
            <ChoiceError choice={buhs} label="BUHs"/>
            <ChoiceError choice={divisions} label="Divisions"/>
            <ChoiceError choice={departments} label="Departments"/>
            {!domain && <CatalogSelect key={departmentId} api={api} kind="costCenters" parentField="departmentId"
                parentId={departmentId} label="Cost Center" disabled={!canChooseCostCenter}
                selected={fields.costCenterIdChoice} onChange={option => selectChoice('costCenterId', option)}
                optionLabel={costCenterLabel} handleSessionError={handleSessionError}
                placeholder={canChooseCostCenter ? 'No Cost Center' : 'Select a Department first'}/>}
            {!domain && <fieldset className="subscription-cost-fields">
                <legend>Subscription configuration</legend>
                <div className="subscription-form-row">
                    {field('planName', termFields)}
                    <label>Billing cycle
                        <select value={fields.billingCycle} onChange={event => update('billingCycle', event.target.value)}>
                            <option value="">Unknown</option>
                            {subscriptionCycles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                    </label>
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
                {field('maximumAllowedUsers', termFields)}
                <p>Set the license type and purchased quantity when confirming the opening purchase.</p>
            </fieldset>}
            <fieldset className="subscription-cost-fields">
                <legend>{domain ? 'Source cost information' : 'Financial information'}</legend>
                {!domain && field('purchaseOrderNumber', termFields)}
                <p>Optional. These amounts are saved with the draft as unverified source information.</p>
                <div className="subscription-form-row">
                    <label>Currency
                        <input value={fields.currency} maxLength={3} onChange={event => update('currency', event.target.value)}/>
                    </label>
                    <label>Monthly amount
                        <input value={fields.monthlyAmount} inputMode="decimal" maxLength={15}
                            onChange={event => update('monthlyAmount', event.target.value)}/>
                    </label>
                </div>
                <div className="subscription-form-row">
                    <label>Equivalent currency
                        <input value={fields.equivalentCurrency} maxLength={3}
                            onChange={event => update('equivalentCurrency', event.target.value)}/>
                    </label>
                    <label>Equivalent amount
                        <input value={fields.equivalentAmount} inputMode="decimal" maxLength={15}
                            onChange={event => update('equivalentAmount', event.target.value)}/>
                    </label>
                </div>
            </fieldset>
            </>}
            {(!domain || metadataOnly) && <fieldset className="subscription-cost-fields">
                <legend>Additional information</legend>
                {field('vendorPortalUrl')}{field('internalNotes')}
                {item?.createdAt && <p>Created {item.createdAt}{item.createdByName ? ' by ' + item.createdByName : ''}</p>}
            </fieldset>}
        </fieldset>
        {error && <p className="subscription-form-error" role="alert">{error}</p>}
        <div className="admin-records-actions">
            <button type="submit" className="admin-records-button admin-records-primary" disabled={!ready || saving}>
                {saving ? 'Saving…' : metadataOnly ? 'Save Changes' : 'Save Draft'}
            </button>
            <button type="button" className="admin-records-button" onClick={onClose} disabled={saving}>Cancel</button>
        </div>
    </form>;
}

export function SubscriptionEditor({
    record, domain = false, activation = false, submission = false, onClose, onSaved, handleSessionError, workspace,
}) {
    const dialog = useRef(null);
    const title = useId();
    const [saving, setSaving] = useState(false);
    const load = domain ? getDomainDraft : getDraft;
    const detail = useChoices(record ? load : null, record?.id, handleSessionError);
    const purchase = activation || submission;
    const canSavePurchase = purchase && detail.items?.actions?.[submission ? 'submit' : 'activate'] === true;
    const types = useChoices(canSavePurchase && !domain ? loadActiveTypes : null, undefined, handleSessionError);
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
            <h2 id={title}>{submission ? 'Submit ' + (domain ? 'domain' : 'subscription') + ' for approval'
                : (activation ? 'Save & Activate ' : record ? 'Edit ' : 'Add ') + (domain ? 'Domain' : 'Subscription')}</h2>
            {detail.loading && <p role="status">Loading subscription details…</p>}
            <ChoiceError choice={detail} label="Subscription details"/>
            {purchase && detail.items && !canSavePurchase && <p role="alert">
                {submission ? 'This subscription is not eligible for submission.' : 'This subscription is not eligible for activation.'}
            </p>}
            {canSavePurchase && <>
                <ChoiceError choice={types} label="License types"/>
                <SubscriptionOpeningPurchase item={detail.items.item} types={types} saving={saving} setSaving={setSaving} submission={submission} domain={domain}
                    onClose={close} onReload={detail.retry} onSaved={onSaved} handleSessionError={handleSessionError}/>
            </>}
            {!purchase && record && detail.items && !detail.items.actions?.edit &&
                <p role="alert">This subscription is unavailable for editing.</p>}
            {!purchase && (!record || detail.items?.actions?.edit) && <DraftFields item={detail.items?.item} domain={domain} saving={saving}
                setSaving={setSaving} onClose={close} onSaved={onSaved} handleSessionError={handleSessionError} workspace={workspace}/>}
        </div>
    </dialog>;
}
