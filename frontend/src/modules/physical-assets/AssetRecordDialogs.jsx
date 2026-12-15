import { X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useFreshAssetLists } from './PhysicalAssetStore.jsx';
import { assetFinancialCurrency, formatReportCell } from './AssetReportingData.js';
import { assetConditions, capitalizationLabels, depreciationLabels, registrationStatuses, titleLabel } from './physicalAssetData.js';
import './asset-operations.css';

export { assetConditions };
const currencies = ['INR', 'USD', 'EUR', 'GBP'];

export function assetDate() {
    const now = new Date();
    return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

export function assetMoney(value, currency = 'INR') {
    return value == null || value === '' ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(value);
}

const isActive = item => item.active !== false && String(item.status ?? 'active').toLowerCase() === 'active';

export function activeMasterNames(items = [], selected = '') {
    return unique([...items.filter(isActive).map(item => item.name), selected]);
}

// Active master records as {id, name} choices; a saved inactive value stays selectable.
function activeChoices(items = [], selectedId = '', label = item => item.name) {
    return items.filter(item => isActive(item) || String(item.id) === String(selectedId))
        .map(item => ({ id: String(item.id), name: label(item) + (isActive(item) ? '' : ' (inactive)') }));
}

function unique(values) {
    return [...new Set(values.filter(Boolean))].sort((first, second) => first.localeCompare(second));
}

export function AssetDialog({ title, onClose, preview = false, children }) {
    useFreshAssetLists();
    const dialogRef = useRef(null);
    const titleId = useId();
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        return () => {
            if (typeof dialog.close === 'function' && dialog.open) dialog.close();
            else dialog.removeAttribute('open');
        };
    }, []);

    return <dialog ref={dialogRef} className="admin-records-dialog asset-ops-dialog" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); onClose(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close dialog" onClick={onClose}>
                <X size={20} aria-hidden="true"/>
            </button>
            <h2 id={titleId}>{title}</h2>
            {preview && <span className="admin-records-preview-label">PREVIEW</span>}
            {children}
        </div>
    </dialog>;
}

export function AssetField({ label, as = 'input', children, choices, placeholder = 'Select an option', ...props }) {
    let input;
    if (choices) {
        input = <select {...props}>
            <option value="">{placeholder}</option>
            {choices.map(choice => {
                const value = typeof choice === 'string' ? choice : choice.id;
                return <option key={value} value={value}>{typeof choice === 'string' ? choice : choice.name}</option>;
            })}
        </select>;
    } else if (as === 'textarea') {
        input = <textarea rows={3} {...props}/>;
    } else {
        input = <input {...props}/>;
    }
    return <label className="asset-field">{label}{input}{children}</label>;
}

const specificationBooleanChoices = [{ id: 'true', name: 'Yes' }, { id: 'false', name: 'No' }];
export const specificationLabel = attribute => attribute.label + (attribute.unit ? ' (' + attribute.unit + ')' : '');
export function specificationDisplayValue(attribute, value) {
    if (value == null || value === '') return '?';
    return attribute.dataType === 'boolean'
        ? specificationBooleanChoices.find(choice => choice.id === String(value))?.name ?? value : value;
}

export function SpecificationInput({ attribute, value, required, disabled, onChange }) {
    const isBoolean = attribute.dataType === 'boolean';
    return <AssetField label={specificationLabel(attribute)} value={value ?? ''} required={required} disabled={disabled}
        type={isBoolean ? undefined : attribute.dataType}
        choices={isBoolean ? specificationBooleanChoices : undefined}
        maxLength={attribute.dataType === 'text' ? 500 : undefined}
        step={attribute.dataType === 'number' ? 'any' : undefined}
        onChange={event => onChange(event.currentTarget.value)}/>;
}

export function AssetFormSection({ title, children }) {
    return <fieldset className="asset-ops-section">
        <legend>{title}</legend>
        <div className="asset-form-grid">{children}</div>
    </fieldset>;
}

export function AssetFormActions({ action, onClose, disabled = false, pending = false }) {
    return <div className="admin-records-actions">
        <button type="submit" className="asset-button asset-button--primary" disabled={disabled || pending}>
            {pending ? 'Saving…' : action}
        </button>
        <button type="button" className="asset-button" onClick={onClose} disabled={pending}>Cancel</button>
    </div>;
}

export function AssetFacts({ entries }) {
    return <dl className="admin-records-details asset-ops-facts">
        {entries.map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd>{value === '' || value == null ? '—' : value}</dd>
        </div>)}
    </dl>;
}

export function AssetOwnershipFields({ organization, value, onChange, required = true, locked = false }) {
    const buhs = unique(organization.map(row => row.buh).concat(value.buh));
    const divisions = unique(organization.filter(row => row.buh === value.buh).map(row => row.division).concat(value.division));
    const departments = unique(organization.filter(row => row.buh === value.buh && row.division === value.division)
        .map(row => row.department).concat(value.department));

    return <>
        <AssetField label="BUH" required={required} choices={buhs} value={value.buh} name="buh"
            placeholder="Select a BUH" disabled={locked} onChange={event => onChange({ buh: event.target.value, division: '', department: '' })}/>
        <AssetField label="Division" required={required} choices={divisions} value={value.division} name="division"
            placeholder="Select a division" disabled={locked || !value.buh}
            onChange={event => onChange({ ...value, division: event.target.value, department: '' })}/>
        <AssetField label="Department" required={required} choices={departments} value={value.department} name="department"
            placeholder="Select a department" disabled={locked || !value.division}
            onChange={event => onChange({ ...value, department: event.target.value })}/>
    </>;
}

// The department id for a BUH / division / department choice; an asset keeps its saved department if that is no longer eligible.
function departmentIdFor(organization, ownership, asset) {
    if (!ownership.department) return '';
    const unit = organization.find(row => row.buh === ownership.buh && row.division === ownership.division
        && row.department === ownership.department);
    if (unit) return String(unit.departmentId);
    return asset && asset.department === ownership.department && asset.division === ownership.division ? String(asset.departmentId ?? '') : '';
}

const employeePageSize = 25;
export const employeeOptionLabel = employee => employee.name + ' — ' + employee.id;

// Searches the eligible active employees already loaded from the Phase 1 employee master by name, Employee ID or email.
export function useEmployeeChoices(employees) {
    return useCallback(async (_signal, { q, page }) => {
        const term = q.trim().toLocaleLowerCase();
        const matches = employees.filter(employee => !term || [employee.name, employee.id, employee.email]
            .some(value => String(value ?? '').toLocaleLowerCase().includes(term)));
        const start = (page - 1) * employeePageSize;
        return { items: matches.slice(start, start + employeePageSize), pagination: { hasNext: matches.length > start + employeePageSize } };
    }, [employees]);
}

const specValues = entries => new Map((entries ?? []).map(entry => [String(entry.attributeId), entry.value]));

function specificationContext(data, categoryId, modelId, asset) {
    const model = data.masters.models.find(row => String(row.id) === String(modelId));
    const defaults = specValues(model?.specifications);
    const overrides = specValues(asset?.specificationOverrides);
    const attributes = (data.masters.specificationAttributes ?? []).filter(attribute => {
        const id = String(attribute.id);
        if (String(attribute.categoryId) !== String(categoryId)) return false;
        if (!isActive(attribute)) return Boolean(asset && (overrides.has(id) || defaults.has(id)));
        return attribute.appliesTo !== 'model' || defaults.has(id);
    });
    return { attributes, defaults, overrides };
}

function resolveSpecifications(specifications, drafts) {
    return specifications.attributes.filter(attribute => isActive(attribute) && attribute.appliesTo !== 'model'
        && drafts.has(String(attribute.id))).flatMap(attribute => {
        const id = String(attribute.id);
        const value = String(drafts.get(id) ?? '').trim() || null;
        const inherited = specifications.defaults.get(id) ?? null;
        const override = value === inherited ? null : value;
        return override === (specifications.overrides.get(id) ?? null) ? [] : [{ attributeId: attribute.id, value: override }];
    });
}

function AssetSpecificationFields({ specifications, drafts, update, pending, validateRequired }) {
    if (!specifications.attributes.length) return <p>No technical specification attributes apply to this model.</p>;
    return specifications.attributes.map(attribute => {
        const id = String(attribute.id);
        const inherited = specifications.defaults.get(id);
        const original = specifications.overrides.get(id);
        const draft = drafts.has(id) ? drafts.get(id) : original;
        const override = attribute.appliesTo !== 'model' ? draft : null;
        const value = override ?? inherited ?? '';
        const editable = isActive(attribute) && attribute.appliesTo !== 'model';
        return <div key={id}>
            <SpecificationInput attribute={attribute} value={value}
                required={editable && validateRequired && attribute.required && inherited == null}
                disabled={!editable || pending} onChange={value => update(id, value)}/>
            {inherited != null && <small>{editable ? 'Model default: ' + specificationDisplayValue(attribute, inherited) : 'Model specification'}</small>}
            {editable && draft != null && <button type="button" className="asset-button" disabled={pending}
                aria-label={'Reset ' + attribute.label + (inherited == null ? '' : ' to model default')}
                onClick={() => update(id, null)}>{inherited == null ? 'Clear value' : 'Use model default'}</button>}
        </div>;
    });
}

function technicalSpecificationDetails(data, asset) {
    const { attributes, defaults, overrides } = specificationContext(data, asset.categoryId, asset.modelId, asset);
    return attributes.flatMap(attribute => {
        const id = String(attribute.id);
        const override = attribute.appliesTo !== 'model' ? overrides.get(id) : null;
        const value = override ?? defaults.get(id);
        return value == null || value === '' ? [] : [
            [specificationLabel(attribute), specificationDisplayValue(attribute, value)
                + (override == null ? ' ? Model default' : ' ? Asset-specific')],
        ];
    });
}

export function AssetForm({ asset, data, onSave, onClose }) {
    const [categoryId, setCategoryId] = useState(asset?.categoryId ?? '');
    const [manufacturerId, setManufacturerId] = useState(asset?.manufacturerId ?? '');
    const [modelId, setModelId] = useState(asset?.modelId ?? '');
    const [specificationDrafts, setSpecificationDrafts] = useState(() => new Map());
    const [ownership, setOwnership] = useState({
        buh: asset?.buh ?? '', division: asset?.division ?? '', department: asset?.department ?? '',
    });
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);
    const additional = useRef(null);
    const models = data.masters.models.filter(item => item.manufacturerId === manufacturerId && item.categoryId === categoryId);
    const title = asset ? 'Edit Asset' : 'Register Asset';
    const specifications = specificationContext(data, categoryId, modelId, asset);
    const validateSpecifications = !asset || asset.modelId !== modelId || specificationDrafts.size > 0;
    const changeModel = id => {
        setModelId(id);
        setSpecificationDrafts(new Map());
    };
    const updateSpecification = (id, value) => setSpecificationDrafts(previous => new Map(previous).set(id, value));
    // Ownership stays editable while assigned; only the physical location follows Return or Transfer.
    const locationLocked = Boolean(asset?.assignmentId) || asset?.status === 'Assigned';
    const departmentId = departmentIdFor(data.organization, ownership, asset);
    const costCenters = (data.costCenters ?? []).filter(center => String(center.departmentId) === departmentId)
        .map(center => ({ id: String(center.id), name: center.name }));
    if (asset?.costCenterId && !costCenters.some(center => center.id === asset.costCenterId) && String(asset.departmentId) === departmentId) {
        costCenters.push({ id: asset.costCenterId, name: asset.costCenter + ' (inactive)' });
    }
    const custodians = data.employees.map(employee => ({ id: String(employee.recordId), name: employee.name + ' (' + employee.id + ')' }));
    if (asset?.custodianEmployeeId && !custodians.some(person => person.id === asset.custodianEmployeeId)) {
        custodians.push({ id: asset.custodianEmployeeId, name: asset.custodian + ' (not active)' });
    }
    const vendors = data.vendors.map(vendor => ({ id: String(vendor.id), name: vendor.name }));
    if (asset?.vendorId && !vendors.some(vendor => vendor.id === asset.vendorId)) vendors.push({ id: asset.vendorId, name: asset.vendor + ' (inactive)' });
    const input = (name, label, { source, ...options } = {}) =>
        <AssetField name={name} label={label} defaultValue={asset?.[source ?? name] ?? ''} {...options}/>;

    // A required specification inside the closed Additional details must be visible for the browser to report it.
    const openAdditional = event => { if (additional.current?.contains(event.target)) additional.current.open = true; };

    async function submit(event) {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(event.currentTarget));
        // Service tag, internal tag and barcode are no longer on the form; keep any value already saved.
        for (const key of ['serviceTag', 'internalTag', 'barcode']) values[key] = asset?.[key] ?? '';
        if (!String(values.name ?? '').trim() || !String(values.serialNumber ?? '').trim()) {
            setError('Enter an asset name and serial number.');
            return;
        }
        Object.assign(values, { categoryId, manufacturerId, modelId, departmentId,
            specifications: resolveSpecifications(specifications, specificationDrafts) });
        // An assigned asset keeps its location; Return or Transfer moves it.
        if (locationLocked) values.locationId = asset.locationId;
        setError('');
        setPending(true);
        try {
            await onSave(values);
        } catch (failure) {
            setError(failure.message || 'Could not save this asset.');
            setPending(false);
        }
    }

    return <AssetDialog title={title} onClose={onClose}>
        <form className="asset-ops-form" onSubmit={submit} onInvalidCapture={openAdditional}>
            <AssetFormSection title="Identification">
                <AssetField label="Asset ID" value={asset?.id ?? 'Generated on registration'} readOnly/>
                {input('name', 'Asset name', { required: true, maxLength: 200 })}
                <AssetField label="Category" name="categoryId" required choices={activeChoices(data.masters.categories, categoryId)} value={categoryId}
                    onChange={event => { setCategoryId(event.target.value); changeModel(''); }}/>
                <AssetField label="Manufacturer" name="manufacturerId" required choices={activeChoices(data.masters.manufacturers, manufacturerId)}
                    value={manufacturerId} onChange={event => { setManufacturerId(event.target.value); changeModel(''); }}/>
                <AssetField label="Model" name="modelId" required choices={activeChoices(models, modelId)} value={modelId}
                    disabled={!manufacturerId || !categoryId} placeholder={manufacturerId && categoryId && !models.length
                        ? 'No model for this manufacturer and category' : 'Select a model'}
                    onChange={event => changeModel(event.target.value)}/>
                {input('serialNumber', 'Serial number', { required: true, maxLength: 100 })}
                {input('description', 'Asset description', { as: 'textarea', maxLength: 2000 })}
            </AssetFormSection>
            <AssetFormSection title="Procurement">
                {input('purchaseDate', 'Purchase date', { type: 'date', max: assetDate() })}
                {input('purchaseCost', 'Purchase cost', { type: 'number', min: 0, step: '0.01', source: 'purchaseValue' })}
                <AssetField label="Currency" name="currency" choices={currencies} required defaultValue={asset?.currency ?? 'INR'}/>
                <AssetField label="Vendor" name="vendorId" choices={vendors} defaultValue={asset?.vendorId ?? ''} placeholder="No vendor"/>
                {input('invoiceNumber', 'Invoice number', { maxLength: 60 })}
                {input('purchaseOrderNumber', 'Purchase order number', { maxLength: 60, source: 'poNumber' })}
            </AssetFormSection>
            <AssetFormSection title="Ownership">
                <AssetOwnershipFields organization={data.organization} value={ownership} onChange={setOwnership}
                    required={false}/>
                <AssetField key={departmentId} label="Cost center" name="costCenterId" choices={costCenters}
                    defaultValue={asset && String(asset.departmentId) === departmentId ? asset.costCenterId : ''}
                    placeholder={departmentId ? 'No cost center' : 'Select a department first'} disabled={!departmentId}/>
                <AssetField label="Custodian" name="custodianEmployeeId" choices={custodians} defaultValue={asset?.custodianEmployeeId ?? ''}
                    placeholder="No custodian"/>
                <AssetField label="Location" name="locationId" required choices={activeChoices(data.masters.locations, asset?.locationId)}
                    defaultValue={asset?.locationId ?? ''} disabled={locationLocked}/>
                {asset?.employee && <p>Use Transfers &amp; Returns to change who holds this asset.</p>}
                {locationLocked && <p>Ownership is separate from the assigned employee. Use Transfers & Returns to change the location of an assigned asset.</p>}
            </AssetFormSection>
            <details className="asset-optional-details" ref={additional}>
                <summary>Additional details <span>(optional: technical details and lifecycle)</span></summary>
                <AssetFormSection title="Technical details">
                    {input('macAddress', 'MAC address', { maxLength: 17, placeholder: '00:1A:2B:3C:4D:5E' })}
                    {input('ipAddress', 'IP address', { maxLength: 45 })}
                    {modelId && <AssetSpecificationFields specifications={specifications} drafts={specificationDrafts}
                        update={updateSpecification} pending={pending} validateRequired={validateSpecifications}/>}
                    {input('configuration', 'Configuration and specifications', { as: 'textarea', maxLength: 4000,
                        placeholder: 'Additional technical notes' })}
                </AssetFormSection>
                <AssetFormSection title="Lifecycle">
                    {asset ? <AssetField label="Asset status" readOnly value={asset.status}/>
                        : <AssetField label="Asset status" name="status" choices={registrationStatuses} required
                            defaultValue={registrationStatuses[0]}/>}
                    <AssetField label="Condition" name="condition" choices={assetConditions} required defaultValue={asset?.condition || 'Good'}/>
                    <AssetField label="Capitalization" name="capitalization" required
                        choices={[capitalizationLabels.pending, capitalizationLabels.not_capitalized]}
                        defaultValue={asset?.capitalization === capitalizationLabels.not_capitalized ? capitalizationLabels.not_capitalized : capitalizationLabels.pending}/>
                    <AssetField label="Depreciation method" name="depreciationMethod" choices={Object.values(depreciationLabels)}
                        defaultValue={asset?.depreciationMethod ?? ''} placeholder="Not set"/>
                    {input('usefulLifeMonths', 'Useful life (months)', { type: 'number', min: 1, max: 600, step: 1, source: 'usefulLife' })}
                    {input('residualValue', 'Expected residual value', { type: 'number', min: 0, step: '0.01' })}
                    <AssetField label="Disposal date" value={asset?.disposalDate ?? ''} readOnly/>
                    {input('notes', 'Notes', { as: 'textarea', maxLength: 4000 })}
                </AssetFormSection>
            </details>
            {error && <p className="asset-ops-error" role="alert">{error}</p>}
            <AssetFormActions action={asset ? 'Save Changes' : 'Register Asset'} onClose={onClose} pending={pending}/>
        </form>
    </AssetDialog>;
}

function StatusHistory({ asset, actions }) {
    const [state, setState] = useState({ status: actions?.assetHistory ? 'loading' : 'idle', items: [] });
    useEffect(() => {
        if (!actions?.assetHistory) return undefined;
        const controller = new AbortController();
        actions.assetHistory(asset.recordId, controller.signal)
            .then(history => { if (!controller.signal.aborted) setState({ status: 'ready', items: history?.statusHistory ?? [] }); })
            .catch(error => { if (!controller.signal.aborted) setState({ status: 'error', items: [], error: error.message }); });
        return () => controller.abort();
    }, [actions, asset.recordId, asset.updatedAt]);
    if (state.status === 'idle') return null;
    return <section className="asset-ops-group">
        <h3>Status history</h3>
        {state.status === 'loading' && <p role="status">Loading status history…</p>}
        {state.status === 'error' && <p role="alert">Status history could not load. {state.error}</p>}
        {state.status === 'ready' && (state.items.length ? <ul>{state.items.map(item => <li key={item.id}>
            {[item.changedAt?.slice(0, 10), (item.fromStatus ? titleLabel(item.fromStatus) + ' → ' : '') + titleLabel(item.toStatus),
                item.reason, item.actorName].filter(Boolean).join(' · ')}
        </li>)}</ul> : <p>No status changes recorded.</p>)}
    </section>;
}

export function AssetDetail({ asset, data, actions, onClose }) {
    const currency = assetFinancialCurrency(asset);
    const maintenance = (data.records.maintenance ?? []).filter(request => request.assetId === asset.id);
    const events = [
        ...(data.records.assignments ?? []).filter(record => record.assetId === asset.id)
            .map(record => ({ key: 'a' + record.id, date: record.date, text: 'Assigned to ' + record.employee + ' (' + record.employeeId + ')' })),
        ...(data.records.returns ?? []).filter(record => record.assetId === asset.id)
            .map(record => ({ key: 'r' + record.id, date: record.date, text: 'Returned by ' + record.employee + ' · ' + record.status })),
    ].sort((first, second) => String(second.date).localeCompare(String(first.date)));
    const groups = [
        ['Identification', [['Asset ID', asset.id], ['Status', asset.status], ['Category', asset.category],
            ['Manufacturer', asset.manufacturer], ['Model', asset.model], ['Serial number', asset.serialNumber],
            ...[['Service tag', asset.serviceTag], ['Internal tag', asset.internalTag], ['Barcode or QR code', asset.barcode]]
                .filter(([, value]) => value),
            ['Description', asset.description]]],
        ['Technical details', [['MAC address', asset.macAddress], ['IP address', asset.ipAddress],
            ...technicalSpecificationDetails(data, asset), ['Configuration and specifications', asset.configuration]]],
        ['Procurement', [['Purchase date', asset.purchaseDate], ['Purchase cost', currency ? assetMoney(asset.purchaseValue, currency) : 'N/A'],
            ['Book value', formatReportCell(asset.bookValue, 'money', currency)],
            ['Warranty expiry', asset.warrantyEnd || 'Not recorded'],
            ['Vendor', asset.vendor], ['Purchase order number', asset.poNumber], ['Invoice number', asset.invoiceNumber]]],
        ['Organizational ownership', [['BUH', asset.buh], ['Division', asset.division], ['Department', asset.department],
            ['Cost center', asset.costCenter], ['Location', asset.location], ['Custodian', asset.custodian]]],
        ['Current assignment', [['Assigned employee', asset.employee ? asset.employee + ' (' + asset.employeeId + ')' : 'Unassigned'],
            ["Employee's BUH at assignment", asset.employee && asset.employeeBuh],
            ["Employee's division at assignment", asset.employee && asset.employeeDivision],
            ["Employee's department at assignment", asset.employee && asset.employeeDepartment],
            ['Assigned on', asset.assignedDate]]],
        ['Lifecycle', [['Condition', asset.condition], ['Capitalization', asset.capitalization], ['Depreciation method', asset.depreciationMethod],
            ['Useful life (months)', asset.usefulLife], ['Expected residual value', currency ? assetMoney(asset.residualValue, currency) : 'N/A'],
            ['Disposal date', asset.disposalDate], ['Notes', asset.notes]]],
    ];

    return <AssetDialog title={asset.name} onClose={onClose}>
        {groups.map(([title, entries]) => <section className="asset-ops-group" key={title}>
            <h3>{title}</h3><AssetFacts entries={entries}/>
        </section>)}
        {events.length > 0 && <section className="asset-ops-group">
            <h3>Assignment history</h3>
            <ul>{events.map(event => <li key={event.key}>{event.date} · {event.text}</li>)}</ul>
        </section>}
        {maintenance.length > 0 && <section className="asset-ops-group">
            <h3>Maintenance history</h3>
            <ul>{maintenance.map(request => <li key={request.id}>
                {request.ticketNumber} · {request.reportedDate} · {request.status} · {request.issue}
            </li>)}</ul>
        </section>}
        <StatusHistory asset={asset} actions={actions}/>
        <button type="button" className="asset-button" onClick={onClose}>Close</button>
    </AssetDialog>;
}
