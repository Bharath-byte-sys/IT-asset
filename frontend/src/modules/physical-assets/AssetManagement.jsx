import { Download, Eye, Pencil, Plus, Power, PowerOff, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { AssetField, AssetFormSection, SpecificationInput, specificationLabel, specificationDisplayValue } from './AssetRecordDialogs.jsx';
import { assetManagementSections as sections, managementExtras, masterSections, specificationExamples } from './AssetManagementConfig.js';
import { assetFinancialCurrency, maintenanceCostLabel, today as utcToday } from './AssetReportingData.js';
import { AmcDirectory } from './AmcDirectory.jsx';
import { MaintenanceRequestForm } from './MaintenanceRequestForm.jsx';
import { useFreshAssetLists } from './PhysicalAssetStore.jsx';

const status = value => String(value ?? '').trim().toLowerCase();
const amount = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const text = value => String(value ?? '').trim();
const day = 86_400_000;
const disposalCandidates = new Set(['Available', 'Retired', 'Damaged', 'Lost']);
const masterIsActive = record => !record.status || status(record.status) === 'active';
const currencyGroups = new Set(['disposal']);

function currencyCode(value) {
    const code = text(value).toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? code : null;
}

function recordCurrency(record, assets) {
    const assetCurrency = assets.find(asset => asset.id === record.assetId)?.currency;
    return currencyCode(record.currency) ?? currencyCode(assetCurrency) ?? 'INR';
}

function formatMoney(value, currency) {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, currencyDisplay: 'code' }).format(value);
}

function today() {
    return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function sectionFields(config, record) {
    return config.fields.filter(({ when }) => !when || when(record));
}

function normalizedRecord(config, form) {
    const fields = sectionFields(config, form).map(({ key, type }) => {
        if (type === 'checkbox') return [key, Boolean(form[key])];
        if (type === 'multiselect') return [key, form[key] ?? []];
        if (type === 'number') return [key, form[key] === '' || form[key] == null ? '' : Number(form[key])];
        return [key, text(form[key])];
    });
    return { ...Object.fromEntries(fields), ...(form.id != null && { id: form.id }) };
}

function fieldsFor(config, keys) {
    return keys.map(key => config.fields.find(field => field.key === key) ?? managementExtras[key]);
}

function coverageStatus(record, current = today()) {
    if (record.status === 'Superseded' || record.status === 'Void') return record.status;
    if (!record.endDate) return 'Without warranty';
    if (record.startDate && record.startDate > current) return 'Upcoming';
    const days = (Date.parse(record.endDate) - Date.parse(current)) / day;
    if (days < 0) return 'Expired';
    if (days <= 30) return 'Expires in 30 days';
    if (days <= 60) return 'Expires in 60 days';
    return 'Active';
}

function matchesCoverage(record, filter, group) {
    if (filter === 'All') return true;
    if (filter === 'Active' && group === 'warranties' && record.coverageStatus.startsWith('Expires')) return true;
    if (filter === 'Expires in 60 days') return record.coverageStatus.startsWith('Expires');
    return record.coverageStatus === filter;
}

function recordsFor(group, data, filter) {
    if (masterSections.includes(group)) return data.masters[group] ?? [];
    const records = data.records[group] ?? [];
    if (group !== 'warranties') return records;

    const current = utcToday();
    const covered = records.map(record => ({ ...record, coverageStatus: coverageStatus(record, current) }));
    const currentCoverage = new Set(covered.filter(record =>
        matchesCoverage(record, 'Active', group)).map(record => record.assetId));
    const recorded = new Set(records.map(record => record.assetId));
    const coveredAssets = filter === 'Without warranty' ? currentCoverage : recorded;
    const uncovered = data.assets.filter(asset => status(asset.status) !== 'disposed' && !coveredAssets.has(asset.id))
        .map(asset => ({
            id: 'uncovered-' + asset.id, assetId: asset.id,
            withoutWarranty: true, readOnly: true, coverageStatus: 'Without warranty',
        }));
    return filter === 'Without warranty' ? uncovered : [...covered, ...uncovered];
}

function rowName(record, assets) {
    return record.name || record.label || record.ticketNumber || record.reference
        || assets.find(asset => asset.id === record.assetId)?.name || record.assetId || String(record.id);
}

function valueFor(field, record, assets) {
    const value = record[field.displayKey ?? field.key];
    if (field.source === 'assets' && Array.isArray(value)) {
        return value.map(id => assets.find(asset => asset.id === id)?.name || id).join(', ') || '—';
    }
    if (field.key === 'assetId') {
        const asset = assets.find(item => item.id === value);
        return asset ? asset.id + ' · ' + asset.name : value || '—';
    }
    if (field.type === 'checkbox') return value ? 'Yes' : 'No';
    const choiceLabel = field.choices?.find(choice => typeof choice === 'object' && choice.value === value)?.label;
    if (choiceLabel != null) return choiceLabel;
    if (field.key === 'cost' && Array.isArray(record.costs)) return maintenanceCostLabel(record.costs) || '—';
    if (field.key === 'modelNumber' && !value) return record.code || '—';
    if (value == null || value === '') return ['bookValue', 'gainLoss'].includes(field.key) ? 'N/A' : '—';
    if (field.money && Number.isFinite(Number(value))) return formatMoney(Number(value), recordCurrency(record, assets));
    return value;
}

function excludedParentIds(items, recordId) {
    if (recordId == null) return new Set();
    const children = new Map();
    for (const item of items) {
        const parent = String(item.parentId ?? '');
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(String(item.id));
    }
    const root = String(recordId);
    const excluded = new Set([root]);
    const parents = [root];
    while (parents.length) {
        for (const child of children.get(parents.pop()) ?? []) {
            if (excluded.has(child)) continue;
            excluded.add(child);
            parents.push(child);
        }
    }
    return excluded;
}

function choicesFor(field, record, data, group) {
    if (field.choices) return field.choices.map(choice => typeof choice === 'string' ? { value: choice, label: choice } : choice);
    if (field.source === 'assets') {
        return data.assets.filter(asset => {
            if (asset.id === record.assetId || record.assetIds?.includes(asset.id)) return true;
            if (group === 'disposal') return disposalCandidates.has(asset.status) && !asset.employee;
            return true;
        }).map(asset => ({
            value: asset.id,
            label: asset.id + ' · ' + asset.name,
        }));
    }
    const masters = data.masters[field.source] ?? [];
    const excluded = field.key === 'parentId' ? excludedParentIds(masters, record.id) : new Set();
    return masters
        .filter(item => !excluded.has(String(item.id))
            && (masterIsActive(item) || String(record[field.key]) === String(item.id)))
        .map(item => ({ value: String(item.id), label: item.name + (masterIsActive(item) ? '' : ' (inactive)') }));
}

function ManagementField({ field, record, group, data, change, disabled, currency, onFile }) {
    const { key, label, type, required, min, max, step, money, maxLength, pattern } = field;
    const value = record[key] ?? '';
    const options = (type === 'select' || type === 'multiselect') ? choicesFor(field, record, data, group) : [];
    const labelId = useId();
    const accessibility = { 'aria-labelledby': labelId };
    const input = { ...accessibility, disabled, required, value, onChange: event => change(key, event.currentTarget.value) };

    return <label className="asset-field">
        <span id={labelId}>{money ? label + ' (' + currency + ')' : label}</span>
        {type === 'textarea' && <textarea {...input} rows={3} maxLength={maxLength ?? 1000}/>}
        {type === 'checkbox' && <input type="checkbox" {...accessibility} disabled={disabled} checked={Boolean(value)}
            onChange={event => change(key, event.currentTarget.checked)}/>}
        {type === 'select' && <select {...input}>
            <option value="">{required ? 'Choose ' + label.toLowerCase() : 'Select if applicable'}</option>
            {value && !options.some(option => option.value === value) && <option value={value}>{record[field.displayKey] || value}</option>}
            {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>}
        {type === 'multiselect' && <select {...accessibility} multiple size={4} value={value || []}
            onChange={event => change(key, Array.from(event.currentTarget.selectedOptions, option => option.value))}>
            {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>}
        {type === 'file' && <>
            <input type="file" {...accessibility} disabled={disabled} accept={onFile ? '.pdf,.png,.jpg,.jpeg,.xlsx,.csv' : '.pdf,image/*'}
                onChange={event => {
                    const file = event.currentTarget.files[0];
                    if (onFile) onFile(file ?? null);
                    else change(key, file?.name ?? '');
                }}/>
            <small>{onFile ? 'PDF, PNG, JPEG, XLSX, or CSV. Up to 25 MB.'
                : value ? 'Selected: ' + value : 'Only the filename is kept in this preview.'}</small>
        </>}
        {!['textarea', 'checkbox', 'select', 'multiselect', 'file'].includes(type) && <input type={type} {...input}
            min={type === 'number' ? min ?? 0 : undefined} max={max}
            step={type === 'number' ? step ?? (money ? '0.01' : '1') : undefined}
            pattern={pattern} maxLength={type === 'text' ? maxLength ?? 150 : undefined}/>}
    </label>;
}

function disposalPreview(record) {
    if (!record.assetId) return null;
    const netProceeds = amount(Number(record.saleValue || 0) - Number(record.charges || 0));
    const hasBookValue = record.bookValue != null && record.bookValue !== '' && Number.isFinite(Number(record.bookValue));
    return { netProceeds, gainLoss: hasBookValue ? amount(netProceeds - Number(record.bookValue)) : null };
}

function validate(group, record, previous, data) {
    if (record.startDate && record.endDate && record.endDate < record.startDate) return 'End date must be on or after the start date.';
    if (!masterSections.includes(group)) {
        if (group === 'disposal' && previous?.assetId !== record.assetId && (data.records.disposal ?? []).some(item => item.assetId === record.assetId)) {
            return 'This asset already has a disposal request in this session.';
        }
        return '';
    }
    // The API checks duplicate codes and names, category and location cycles, and models already in use.
    return '';
}

const specificationValues = record => new Map((record?.specifications ?? []).map(spec => [String(spec.attributeId), spec.value]));

function modelAttributes(data, model) {
    const saved = specificationValues(model);
    return (data.masters.specificationAttributes ?? []).filter(attribute =>
        String(attribute.categoryId) === String(model.categoryId) && attribute.appliesTo !== 'asset' &&
        (masterIsActive(attribute) || saved.has(String(attribute.id))));
}

function changedSpecifications(attributes, values, saved) {
    const previous = specificationValues(saved);
    const current = specificationValues(values);
    return attributes.filter(attribute => {
        const id = String(attribute.id);
        return masterIsActive(attribute) && current.get(id) !== previous.get(id);
    })
        .map(attribute => ({ attributeId: attribute.id, value: text(current.get(String(attribute.id))) || null }))
        .filter(spec => spec.value !== (previous.get(String(spec.attributeId)) ?? null));
}

function ModelSpecificationFields({ attributes, record, requireValues, update }) {
    if (!record.categoryId) return null;
    const saved = specificationValues(record);
    return <AssetFormSection title="Specifications">
        {attributes.length === 0 && <p>No model specifications are configured for this category.</p>}
        {attributes.map(attribute => <SpecificationInput key={attribute.id} attribute={attribute}
            disabled={!masterIsActive(attribute)} required={masterIsActive(attribute) && requireValues && attribute.required}
            value={saved.get(String(attribute.id)) ?? ''} onChange={value => update(attribute.id, value)}/>)}
    </AssetFormSection>;
}

function ModelSpecificationDetails({ data, record }) {
    const saved = specificationValues(record);
    const attributes = modelAttributes(data, record);
    return <section>
        <h3>Specifications</h3>
        {attributes.length ? <dl className="admin-records-details">
            {attributes.map(attribute => {
                const value = saved.get(String(attribute.id));
                return <div key={attribute.id}><dt>{specificationLabel(attribute)}</dt>
                    <dd>{specificationDisplayValue(attribute, value)}</dd></div>;
            })}
        </dl> : <p>No model specifications are configured for this category.</p>}
    </section>;
}

function initialRecord(group, record) {
    const initial = { ...sections[group].initial, ...record };
    if (group === 'disposal' && !record) initial.date = today();
    return initial;
}

function WarrantyDocuments({ id, actions }) {
    const [documents, setDocuments] = useState(null);
    const [error, setError] = useState('');
    const [downloading, setDownloading] = useState(null);

    useEffect(() => {
        const controller = new AbortController();
        actions.warrantyDocuments(id, controller.signal)
            .then(({ items }) => { if (!controller.signal.aborted) setDocuments(items); })
            .catch(error => { if (!controller.signal.aborted) setError(error.message); });
        return () => controller.abort();
    }, [actions, id]);

    async function download(item) {
        setError('');
        setDownloading(item.id);
        try {
            const blob = await actions.downloadWarrantyDocument(id, item.id);
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = item.originalFilename;
            document.body.appendChild(link);
            try { link.click(); }
            finally {
                link.remove();
                window.setTimeout(() => URL.revokeObjectURL(url), 0);
            }
        } catch (error) {
            setError(error.message || 'Could not download the warranty document.');
        } finally {
            setDownloading(null);
        }
    }

    return <section className="asset-form-grid">
        <h3>Supporting documents</h3>
        {error && <p role="alert" className="organization-form-error">{error}</p>}
        {documents ? documents.length ? <ul>
            {documents.map(item => <li key={item.id}>
                <button type="button" className="asset-button" disabled={downloading != null} onClick={() => download(item)}>
                    <Download size={16} aria-hidden="true"/> Download {item.originalFilename}
                </button>
            </li>)}
        </ul> : <p>No supporting documents attached.</p>
            : !error && <p role="status">Loading supporting documents…</p>}
    </section>;
}

function GroupForm({ group, record, initialAssetId, data, actions, onClose, pending, setPending }) {
    const config = sections[group];
    const [values, setValues] = useState(() => ({
        ...initialRecord(group, record),
        ...(initialAssetId && { assetId: initialAssetId }),
    }));
    const [error, setError] = useState('');
    const isMaster = masterSections.includes(group);
    const isWarranty = group === 'warranties';
    const [warrantyFile, setWarrantyFile] = useState(null);
    const [warrantyId, setWarrantyId] = useState(record?.id);
    const fields = sectionFields(config, values);
    const basicFields = config.basicFields ? fields.filter(field => config.basicFields.includes(field.key)) : fields;
    const advancedFields = fields.filter(field => !basicFields.includes(field));
    const attributes = group === 'models' ? modelAttributes(data, values) : [];
    const examples = group === 'specificationAttributes' && !record
        ? specificationExamples[data.masters.categories.find(category => String(category.id) === values.categoryId)?.code] ?? []
        : [];
    const specificationChanges = changedSpecifications(attributes, values, record);
    const selectedAsset = data.assets.find(asset => asset.id === values.assetId);
    const currency = recordCurrency(values, data.assets);
    const preview = group === 'disposal' ? disposalPreview(values) : null;

    function change(key, value) {
        setError('');
        setValues(current => {
            const next = { ...current, [key]: value };
            if (key === 'assetId' && currencyGroups.has(group)) {
                const asset = data.assets.find(item => item.id === value);
                const savedCurrency = record?.assetId === value ? currencyCode(record.currency) : null;
                const assetCurrency = assetFinancialCurrency(asset);
                next.currency = savedCurrency ?? assetCurrency;
                const nextCurrency = recordCurrency(next, data.assets);
                if (recordCurrency(current, data.assets) !== nextCurrency) {
                    if (group === 'disposal') Object.assign(next, { saleValue: 0, charges: 0 });
                }
                if (group === 'disposal') {
                    next.bookValue = assetCurrency && assetCurrency === nextCurrency ? asset?.bookValue ?? '' : '';
                }
            }
            return next;
        });
    }

    function selectExample(key) {
        const example = examples.find(option => option.key === key);
        if (example) setValues(current => ({ ...current, ...example, unit: example.unit ?? '' }));
        setError('');
    }

    function updateSpecification(attributeId, value) {
        setError('');
        setValues(current => ({
            ...current,
            specifications: [
                ...(current.specifications ?? []).filter(spec => String(spec.attributeId) !== String(attributeId)),
                { attributeId, value },
            ],
        }));
    }

    async function submit(event) {
        event.preventDefault();
        const next = normalizedRecord(config, values);
        if (specificationChanges.length) next.specifications = specificationChanges;
        if (sectionFields(config, next).some(({ key, required }) => required && (next[key] === '' || next[key] == null))) {
            setError('Complete the required fields.');
            return;
        }
        const reason = validate(group, next, record, data);
        if (reason) { setError(reason); return; }

        setPending(true);
        let attaching = false;
        try {
            if (isMaster) {
                await actions.saveMaster(group, next, record?.id);
            } else if (isWarranty) {
                const saved = await actions.saveWarranty(next, warrantyId);
                setWarrantyId(saved.id);
                if (warrantyFile) {
                    attaching = true;
                    await actions.uploadWarrantyDocument(saved.id, warrantyFile);
                }
            } else {
                if (currencyGroups.has(group)) next.currency = currency;
                if (group === 'disposal') Object.assign(next, disposalPreview(next), { status: 'Draft' });
                actions.saveRecord(group, next);
            }
            onClose(true, next.assetId);
        } catch (error) {
            setError(attaching ? 'Warranty saved. Attachment failed. ' + (error.message || 'Try Save again.')
                : error.message || 'Could not save this record.');
            setPending(false);
        }
    }

    function renderField(field) {
        const assetLocked = field.key === 'assetId' && isWarranty && warrantyId != null;
        return <ManagementField key={field.key} field={field} record={values} group={group} data={data}
            change={change} currency={currency} disabled={Boolean(assetLocked || isWarranty && pending || field.immutable && record)}
            onFile={isWarranty ? file => { setWarrantyFile(file); setError(''); } : undefined}/>;
    }

    return <form onSubmit={submit}>
        {examples.length > 0 && <AssetField label="Specification example" value=""
            choices={examples.map(example => ({ id: example.key, name: example.label }))}
            placeholder="Choose an example or enter your own" onChange={event => selectExample(event.currentTarget.value)}/>}
        <div className="asset-form-grid">{basicFields.map(renderField)}</div>
        {advancedFields.length > 0 && <details className="asset-category-advanced"
            onInvalid={event => { event.currentTarget.open = true; }}>
            <summary>Advanced Settings</summary>
            <div className="asset-form-grid">{advancedFields.map(renderField)}</div>
        </details>}
        {group === 'models' && <ModelSpecificationFields
            attributes={attributes} record={values} update={updateSpecification}
            requireValues={!record || String(record.categoryId) !== String(values.categoryId) || specificationChanges.length > 0}/>}
        {selectedAsset?.serialNumber && group === 'disposal' && <p>Serial number: {selectedAsset.serialNumber}</p>}
        {preview && <dl className="admin-records-details" aria-live="polite">
            {Object.entries(preview).map(([key, value]) => <div key={key}>
                <dt>{managementExtras[key]?.label || 'Months included'}</dt>
                <dd>{value == null ? 'N/A' : managementExtras[key]?.money ? formatMoney(value, currency) : value}</dd>
            </div>)}
        </dl>}
        {error && <p role="alert" className="organization-form-error">{error}</p>}
        <div className="admin-records-actions">
            <button type="submit" className="asset-button asset-button--primary" disabled={pending}>
                {pending ? 'Saving…' : config.action || (isMaster || isWarranty ? 'Save' : 'Save preview entry')}
            </button>
            <button type="button" className="asset-button" onClick={() => onClose(false)} disabled={pending}>Cancel</button>
        </div>
    </form>;
}

function ManagementDialog({ group, data, actions, selection, onClose }) {
    useFreshAssetLists();
    const config = sections[group];
    const { record, mode, initialAssetId } = selection;
    const heading = useId();
    const dialog = useRef(null);
    const [pending, setPending] = useState(false);
    const isMaintenance = group === 'maintenance';
    const dismissDisabled = (group === 'warranties' || isMaintenance) && pending;
    useEffect(() => {
        const element = dialog.current;
        if (element.showModal) element.showModal();
        else element.setAttribute('open', '');
        return () => { if (element.open) element.close?.(); };
    }, []);
    const detailFields = record == null ? [] : [
        ...sectionFields(config, record).filter(field => group !== 'warranties' || field.type !== 'file'),
        ...fieldsFor(config, config.columns.filter(key => !config.fields.some(field => field.key === key))),
    ];
    if (group === 'disposal' && record) detailFields.push(managementExtras.gainLoss);
    const subcategories = group === 'categories' && record
        ? data.masters.categories.filter(category => String(category.parentId) === String(record.id)) : [];

    return <dialog ref={dialog} className="admin-records-dialog" aria-labelledby={heading}
        onCancel={event => { event.preventDefault(); if (!dismissDisabled) onClose(false); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close dialog"
                onClick={() => onClose(false)} disabled={dismissDisabled}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>{mode === 'view' ? rowName(record, data.assets) : (mode === 'edit' ? 'Edit ' : 'Add ') + config.item}</h2>
            {mode === 'view' ? <>
                <dl className="admin-records-details">
                    {detailFields.map(field => <div key={field.key}>
                        <dt>{field.label}</dt><dd>{valueFor(field, record, data.assets)}</dd>
                    </div>)}
                    {subcategories.length > 0 && <div>
                        <dt>Subcategories</dt><dd>{subcategories.map(category => category.name).join(', ')}</dd>
                    </div>}
                </dl>
                {group === 'warranties' && record.assetRecordId && <WarrantyDocuments id={record.id} actions={actions}/>}
                {group === 'models' && <ModelSpecificationDetails data={data} record={record}/>}
                {group === 'maintenance' && record.statusHistory?.length > 0 && <section>
                    <h3>Status history</h3>
                    <ul>{record.statusHistory.map((event, index) => <li key={index}>
                        {event.date} · {event.status}{event.remarks ? ' · ' + event.remarks : ''}
                    </li>)}</ul>
                </section>}
                <button type="button" className="asset-button" onClick={() => onClose(false)}>Close</button>
            </> : isMaintenance ? <MaintenanceRequestForm record={record} data={data} actions={actions} onClose={onClose}
                pending={pending} setPending={setPending}/>
                : <GroupForm group={group} record={record} initialAssetId={initialAssetId}
                data={data} actions={actions} onClose={onClose} pending={pending} setPending={setPending}/>}
        </div>
    </dialog>;
}

// Where an inactive master stops being offered; existing records keep their saved value.
const statusEffects = {
    categories: 'new assets, models, subcategories and specification attributes',
    manufacturers: 'new assets and models',
    models: 'asset registration and procurement',
    locations: 'asset registration, transfers and physical verification',
    accessories: 'asset assignments',
    specificationAttributes: 'model and asset specification forms',
};

// Confirms and saves a master status change through the same update API as Edit.
function MasterStatusDialog({ group, record, actions, onClose }) {
    const config = sections[group];
    const heading = useId();
    const dialog = useRef(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const deactivating = masterIsActive(record);
    const action = deactivating ? 'Deactivate' : 'Reactivate';
    const name = record.name || record.label || String(record.id);
    useEffect(() => {
        const element = dialog.current;
        if (element.showModal) element.showModal();
        else element.setAttribute('open', '');
        return () => { if (element.open) element.close?.(); };
    }, []);
    async function confirm() {
        setPending(true);
        setError('');
        try {
            // Specifications are left out so a status change never rewrites model specification values.
            await actions.saveMaster(group, { ...record, specifications: undefined, status: deactivating ? 'Inactive' : 'Active' }, record.id);
            onClose(action === 'Deactivate' ? 'deactivated' : 'reactivated');
        } catch (cause) {
            setError(cause?.response?.data?.error?.message || cause?.message || 'Could not change the status.');
            setPending(false);
        }
    }
    return <dialog ref={dialog} className="admin-records-dialog" aria-labelledby={heading}
        onCancel={event => { event.preventDefault(); if (!pending) onClose(null); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close dialog"
                onClick={() => onClose(null)} disabled={pending}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>{action} {config.item.toLowerCase()}?</h2>
            <p>{deactivating
                ? <><strong>{name}</strong> will no longer be offered in {statusEffects[group]}. Records that already use it keep it, and you can reactivate it at any time.</>
                : <><strong>{name}</strong> will be offered again in {statusEffects[group]}.</>}</p>
            {error && <p role="alert" className="organization-form-error">{error}</p>}
            <div className="admin-records-actions">
                <button type="button" className={'asset-button ' + (deactivating ? 'asset-button--danger' : 'asset-button--primary')}
                    onClick={confirm} disabled={pending}>{pending ? 'Saving…' : action}</button>
                <button type="button" className="asset-button" onClick={() => onClose(null)} disabled={pending}>Cancel</button>
            </div>
        </div>
    </dialog>;
}

function ManagementDirectory({ group, data, actions, canEdit }) {
    const config = sections[group];
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('All');
    const [selection, setSelection] = useState(null);
    const [saved, setSaved] = useState(false);
    const [statusRecord, setStatusRecord] = useState(null);
    const [statusChanged, setStatusChanged] = useState('');
    const heading = useId();
    const columns = fieldsFor(config, config.columns);
    const searchFields = masterSections.includes(group) ? config.fields : columns;
    const search = status(query);
    const hasCoverage = group === 'warranties';
    const persisted = masterSections.includes(group) || ['warranties', 'maintenance'].includes(group);
    const visible = recordsFor(group, data, filter).filter(record =>
        (!hasCoverage || matchesCoverage(record, filter, group))
        && (searchFields.some(field => status(valueFor(field, record, data.assets)).includes(search))
            || (group === 'categories' && status(record.assetCodePrefix).includes(search))));
    const coverageFilters = ['All', 'Active', 'Expires in 30 days', 'Expires in 60 days', 'Expired', 'Upcoming', 'Without warranty'];

    function open(selection) {
        setSaved(false);
        setStatusChanged('');
        setSelection(selection);
    }

    function close(updated, savedAssetId) {
        if (updated) {
            setSaved(true);
            if (selection.initialAssetId) {
                setFilter('All');
                setQuery(savedAssetId);
            }
        }
        setSelection(null);
    }

    return <section className="asset-panel" aria-labelledby={heading}>
        <div className="asset-toolbar">
            <div><h2 id={heading}>{config.title}</h2>{config.description && <p>{config.description}</p>}</div>
            {canEdit && <button type="button" className="asset-button asset-button--primary" onClick={() => open({ mode: 'add' })}>
                <Plus size={17} aria-hidden="true"/> Add {config.item}
            </button>}
        </div>
        <div className="asset-toolbar">
            <label className="asset-field">
                <span>Search {config.title.toLowerCase()}</span>
                <div className="asset-search"><Search size={17} aria-hidden="true"/>
                    <input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)}/>
                </div>
            </label>
            {hasCoverage && <label className="asset-field">
                <span>Coverage</span>
                <select value={filter} onChange={event => setFilter(event.currentTarget.value)}>
                    {coverageFilters.map(option => <option key={option}>{option}</option>)}
                </select>
            </label>}
        </div>
        {statusChanged && <p role="status">{statusChanged}</p>}
        {saved && <p role="status">{persisted ? config.item + ' saved.' : 'Preview entry saved for this session.'}</p>}
        {visible.length ? <AdminDataTable headingId={heading} columns={[...columns.map(field => config.columnLabels?.[field.key] ?? field.label), 'Actions']}
            paginationKey={[group, query, filter].join('/')}>
            {visible.map(record => <tr key={record.id}>
                {columns.map(field => <td key={field.key}>
                    {['status', 'coverageStatus'].includes(field.key)
                        ? <span className="asset-badge">{valueFor(field, record, data.assets)}</span>
                        : valueFor(field, record, data.assets)}
                </td>)}
                <td><div className="admin-records-actions">
                    {canEdit && record.withoutWarranty
                        ? <ActionIconButton icon={Plus} label="Add Warranty" aria-label={'Add Warranty ' + record.assetId}
                            onClick={() => open({ mode: 'add', initialAssetId: record.assetId })}/>
                        : <ActionIconButton icon={Eye} label="View" aria-label={'View ' + rowName(record, data.assets)}
                            onClick={() => open({ mode: 'view', record })}/>}
                    {canEdit && !record.readOnly && <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + rowName(record, data.assets)}
                        onClick={() => open({ mode: 'edit', record })}/>}
                    {canEdit && masterSections.includes(group) && (masterIsActive(record)
                        ? <ActionIconButton icon={PowerOff} label="Deactivate" tone="danger" aria-label={'Deactivate ' + rowName(record, data.assets)}
                            onClick={() => { setSaved(false); setStatusChanged(''); setStatusRecord(record); }}/>
                        : <ActionIconButton icon={Power} label="Reactivate" aria-label={'Reactivate ' + rowName(record, data.assets)}
                            onClick={() => { setSaved(false); setStatusChanged(''); setStatusRecord(record); }}/>)}
                </div></td>
            </tr>)}
        </AdminDataTable> : <p className="asset-empty">{query || filter !== 'All' ? 'No records match your filters.'
            : persisted ? 'No ' + config.title.toLowerCase() + ' yet.' : 'No preview entries in this session.'}</p>}
        {statusRecord && <MasterStatusDialog group={group} record={statusRecord} actions={actions} onClose={result => {
            if (result) setStatusChanged(config.item + ' ' + (statusRecord.name || statusRecord.label || '') + ' ' + result + '.');
            setStatusRecord(null);
        }}/>}
        {selection && <ManagementDialog group={group} data={data} actions={actions} selection={selection} onClose={close}/>}
    </section>;
}

export function AssetManagement({ page, data, actions, canEdit, canEditWarranty = canEdit }) {
    const [master, setMaster] = useState('categories');
    const [coverage, setCoverage] = useState('warranties');
    const group = page === 'masters' ? master : page === 'warranty' ? coverage : page;
    const tabs = page === 'masters' ? masterSections : page === 'warranty' ? ['warranties', 'amc'] : [];
    const selectTab = page === 'masters' ? setMaster : setCoverage;
    return <>
        {tabs.length > 0 && <div className="asset-toolbar" role="group" aria-label={page === 'masters' ? 'Asset masters' : 'Coverage types'}>
            {tabs.map(tab => <button key={tab} type="button" aria-pressed={group === tab}
                className={'asset-button' + (group === tab ? ' asset-button--primary' : '')} onClick={() => selectTab(tab)}>{sections[tab].title}</button>)}
        </div>}
        {group === 'amc' ? <AmcDirectory api={actions.amcApi} data={data}/>
            : <ManagementDirectory key={group} group={group} data={data} actions={actions}
                canEdit={group === 'warranties' ? canEditWarranty : canEdit}/>}
    </>;
}
