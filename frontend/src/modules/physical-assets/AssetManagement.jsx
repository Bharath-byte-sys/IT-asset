import { Eye, Pencil, Plus, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { AssetField, AssetFormSection } from './AssetRecordDialogs.jsx';
import { assetManagementSections as sections, managementExtras, masterSections } from './AssetManagementConfig.js';

const status = value => String(value ?? '').trim().toLowerCase();
const amount = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const text = value => String(value ?? '').trim();
const day = 86_400_000;
const disposalCandidates = new Set(['Available', 'Retired', 'Damaged', 'Lost']);
const masterIsActive = record => !record.status || status(record.status) === 'active';
const currencyGroups = new Set(['maintenance', 'depreciation', 'disposal']);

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

function coverageStatus(record) {
    if (!record.endDate) return 'Without warranty';
    const current = today();
    if (record.startDate && record.startDate > current) return 'Upcoming';
    const days = (Date.parse(record.endDate) - Date.parse(current)) / day;
    if (days < 0) return 'Expired';
    if (days <= 30) return 'Expires in 30 days';
    if (days <= 60) return 'Expires in 60 days';
    return 'Active';
}

function matchesCoverage(record, filter) {
    if (filter === 'All') return true;
    if (filter === 'Expires in 60 days') return record.coverageStatus.startsWith('Expires');
    if (filter === 'Renewals due') {
        return Boolean(record.renewalDate && (Date.parse(record.renewalDate) - Date.parse(today())) / day <= 60);
    }
    return record.coverageStatus === filter;
}

function recordsFor(group, data) {
    if (masterSections.includes(group)) return data.masters[group] ?? [];
    const records = data.records[group] ?? [];
    if (group === 'amc') return records.map(record => ({ ...record, coverageStatus: coverageStatus(record) }));
    if (group !== 'warranties') return records;

    const covered = records.map(record => ({ ...record, coverageStatus: coverageStatus(record) }));
    const uncovered = data.assets.filter(asset => status(asset.status) !== 'disposed'
        && !records.some(record => record.assetId === asset.id))
        .map(asset => ({
            id: 'uncovered-' + asset.id, assetId: asset.id, readOnly: true, coverageStatus: 'Without warranty',
        }));
    return [...covered, ...uncovered];
}

function rowName(record, assets) {
    return record.name || record.ticketNumber || record.reference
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
    if (field.key === 'modelNumber' && !value) return record.code || '—';
    if (value == null || value === '') return '—';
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
    if (field.choices) return field.choices.map(choice => ({ value: choice, label: choice }));
    if (field.source === 'assets') {
        return data.assets.filter(asset => {
            if (asset.id === record.assetId || record.assetIds?.includes(asset.id)) return true;
            if (group === 'disposal') return disposalCandidates.has(asset.status) && !asset.employee;
            return group !== 'maintenance' || !['Disposed', 'Retired', 'Lost'].includes(asset.status);
        }).map(asset => ({ value: asset.id, label: asset.id + ' · ' + asset.name }));
    }
    const masters = data.masters[field.source] ?? [];
    const excluded = field.key === 'parentId' ? excludedParentIds(masters, record.id) : new Set();
    return masters
        .filter(item => !excluded.has(String(item.id))
            && (masterIsActive(item) || String(record[field.key]) === String(item.id)))
        .map(item => ({ value: String(item.id), label: item.name + (masterIsActive(item) ? '' : ' (inactive)') }));
}

function ManagementField({ field, record, group, data, change, disabled, readOnly, currency }) {
    const { key, label, type, required, hint, min, max, step, money, maxLength, pattern } = field;
    const value = record[key] ?? '';
    const options = (type === 'select' || type === 'multiselect') ? choicesFor(field, record, data, group) : [];
    const labelId = useId();
    const hintId = hint ? labelId + '-hint' : undefined;
    const accessibility = { 'aria-labelledby': labelId, 'aria-describedby': hintId };
    const input = { ...accessibility, disabled, required, value, onChange: event => change(key, event.currentTarget.value) };

    return <label className="asset-field">
        <span id={labelId}>{money ? label + ' (' + currency + ')' : label}</span>
        {type === 'textarea' && <textarea {...input} rows={3} maxLength={maxLength ?? 1000}/>}
        {type === 'checkbox' && <input type="checkbox" {...accessibility} checked={Boolean(value)} onChange={event => change(key, event.currentTarget.checked)}/>}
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
            <input type="file" {...accessibility} accept=".pdf,image/*" onChange={event => change(key, event.currentTarget.files[0]?.name ?? '')}/>
            <small>{value ? 'Selected: ' + value : 'Only the filename is kept in this preview.'}</small>
        </>}
        {!['textarea', 'checkbox', 'select', 'multiselect', 'file'].includes(type) && <input type={type} {...input}
            min={type === 'number' ? min ?? 0 : undefined} max={max}
            step={type === 'number' ? step ?? (money ? '0.01' : '1') : undefined}
            maxLength={type === 'text' ? maxLength ?? 150 : undefined} pattern={pattern} readOnly={readOnly}/>}
        {hint && <small id={hintId}>{readOnly ? 'Registered assets already use this prefix.' : hint}</small>}
    </label>;
}

function completedMonths(start, finish) {
    if (!start || !finish || start > finish) return null;
    const [firstYear, firstMonth, firstDay] = start.split('-').map(Number);
    const [lastYear, lastMonth, lastDay] = finish.split('-').map(Number);
    return Math.max(0, (lastYear - firstYear) * 12 + lastMonth - firstMonth - Number(lastDay < firstDay));
}

function depreciationPreview(record) {
    const months = completedMonths(record.startDate, record.asOfDate);
    const cost = Number(record.cost);
    const residual = Number(record.residualValue);
    const usefulLife = Number(record.usefulLife);
    const rate = Number(record.rate);
    if (!Number.isFinite(cost) || record.cost === '' || !Number.isFinite(residual) || residual > cost
        || !Number.isFinite(usefulLife) || usefulLife < 1 || months == null || !record.method || !record.frequency) return null;

    const elapsedMonths = Math.min(months, usefulLife * 12);
    const accountedMonths = record.frequency === 'Annual' ? Math.floor(elapsedMonths / 12) * 12 : elapsedMonths;
    if (record.method === 'Written-down value' && (!rate || rate <= 0 || rate > 100)) return null;

    const remaining = record.method === 'Written-down value'
        ? cost * (1 - rate / 100) ** (accountedMonths / 12)
        : cost - (cost - residual) * (accountedMonths / (usefulLife * 12));
    const netBookValue = amount(Math.max(residual, remaining));
    return { elapsedMonths: accountedMonths, accumulated: amount(cost - netBookValue), netBookValue };
}

function disposalPreview(record) {
    if (!record.assetId) return null;
    const netProceeds = amount(Number(record.saleValue || 0) - Number(record.charges || 0));
    return { netProceeds, gainLoss: amount(netProceeds - Number(record.bookValue || 0)) };
}

function validate(group, record, previous, data) {
    if (record.startDate && record.endDate && record.endDate < record.startDate) return 'End date must be on or after the start date.';
    if (record.repairStartDate && record.repairCompletionDate && record.repairCompletionDate < record.repairStartDate) {
        return 'Repair completion cannot be earlier than the repair start.';
    }
    if (group === 'depreciation' && !depreciationPreview(record)) {
        return 'Check the dates, useful life, residual value, and any annual depreciation rate.';
    }
    if (!masterSections.includes(group)) {
        if (group === 'maintenance' && (data.records.maintenance ?? []).some(item =>
            item.id !== previous?.id && status(item.ticketNumber) === status(record.ticketNumber))) return 'This ticket number is already in use.';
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
        String(attribute.categoryId) === String(model.categoryId) &&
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

const attributeLabel = attribute => attribute.label + (attribute.unit ? ' (' + attribute.unit + ')' : '');
const booleanChoices = [{ id: 'true', name: 'Yes' }, { id: 'false', name: 'No' }];

function ModelSpecificationFields({ attributes, record, requireValues, update }) {
    if (!record.categoryId) return null;
    const saved = specificationValues(record);
    return <AssetFormSection title="Specifications">
        {attributes.length === 0 && <p>No model specifications are configured for this category.</p>}
        {attributes.map(attribute => {
            const id = String(attribute.id);
            const disabled = !masterIsActive(attribute);
            const isBoolean = attribute.dataType === 'boolean';
            const type = isBoolean ? undefined : attribute.dataType;
            return <AssetField key={id} label={attributeLabel(attribute)} type={type} disabled={disabled}
                required={!disabled && requireValues && attribute.required} value={saved.get(id) ?? ''}
                choices={isBoolean ? booleanChoices : undefined} maxLength={type === 'text' ? 500 : undefined}
                step={type === 'number' ? 'any' : undefined}
                onChange={event => update(attribute.id, event.currentTarget.value)}/>;
        })}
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
                const display = attribute.dataType === 'boolean'
                    ? booleanChoices.find(choice => choice.id === String(value))?.name ?? value : value;
                return <div key={attribute.id}><dt>{attributeLabel(attribute)}</dt><dd>{display ?? '\u2014'}</dd></div>;
            })}
        </dl> : <p>No model specifications are configured for this category.</p>}
    </section>;
}

function initialRecord(group, record) {
    const initial = { ...sections[group].initial, ...record };
    if (group === 'maintenance' && !record) initial.reportedDate = today();
    if (group === 'depreciation') initial.asOfDate ??= today();
    if (group === 'disposal' && !record) initial.date = today();
    return initial;
}

function GroupForm({ group, record, data, actions, onClose }) {
    const config = sections[group];
    const [values, setValues] = useState(() => initialRecord(group, record));
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);
    const advancedSettings = useRef(null);
    const isMaster = masterSections.includes(group);
    const fields = sectionFields(config, values);
    const basicFields = config.basicFields ? fields.filter(field => config.basicFields.includes(field.key)) : fields;
    const advancedFields = fields.filter(field => !basicFields.includes(field));
    const autoPrefix = group === 'categories' && !record && values.assetCodePrefix == null;
    const formValues = autoPrefix ? {
        ...values, assetCodePrefix: text(values.code).toUpperCase().replace(/[^A-Z0-9]/gu, '').slice(0, 10),
    } : values;
    const attributes = group === 'models' ? modelAttributes(data, values) : [];
    const specificationChanges = changedSpecifications(attributes, values, record);
    const selectedAsset = data.assets.find(asset => asset.id === values.assetId);
    const currency = recordCurrency(values, data.assets);
    const preview = group === 'depreciation' ? depreciationPreview(values) : group === 'disposal' ? disposalPreview(values) : null;

    function change(key, value) {
        setError('');
        setValues(current => {
            const next = { ...current, [key]: value };
            if (key === 'assetId' && currencyGroups.has(group)) {
                const asset = data.assets.find(item => item.id === value);
                const savedCurrency = record?.assetId === value ? currencyCode(record.currency) : null;
                next.currency = savedCurrency ?? currencyCode(asset?.currency);
                const nextCurrency = recordCurrency(next, data.assets);
                if (recordCurrency(current, data.assets) !== nextCurrency) {
                    if (group === 'maintenance') next.cost = '';
                    if (group === 'depreciation') next.residualValue = asset?.residualValue ?? 0;
                    if (group === 'disposal') Object.assign(next, { saleValue: 0, charges: 0 });
                }
                if (group === 'depreciation') {
                    next.cost = asset?.purchaseValue ?? '';
                    next.startDate = asset?.purchaseDate ?? '';
                }
                if (group === 'disposal') {
                    const previews = (data.records.depreciation ?? []).filter(item =>
                        item.assetId === value && recordCurrency(item, data.assets) === nextCurrency);
                    next.bookValue = previews.at(-1)?.netBookValue ?? asset?.bookValue ?? asset?.purchaseValue ?? '';
                }
            }
            return next;
        });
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
        const next = normalizedRecord(config, formValues);
        if (specificationChanges.length) next.specifications = specificationChanges;
        if (sectionFields(config, next).some(({ key, required }) => required && (next[key] === '' || next[key] == null))) {
            setError('Complete the required fields.');
            return;
        }
        const reason = validate(group, next, record, data);
        if (reason) { setError(reason); return; }

        setPending(true);
        try {
            if (isMaster) {
                await actions.saveMaster(group, next, record?.id);
            } else {
                // Preview entries stay in this session and never change a registered asset's status or warranty.
                if (currencyGroups.has(group)) next.currency = currency;
                if (group === 'disposal') Object.assign(next, disposalPreview(next), { status: 'Draft' });
                if (group === 'depreciation') Object.assign(next, depreciationPreview(next), { status: 'Preview' });
                if (group === 'maintenance') {
                    next.statusHistory = record?.statusHistory ?? [];
                    if (record?.status !== next.status) next.statusHistory = [...next.statusHistory, { status: next.status, date: today() }];
                }
                actions.saveRecord(group, next);
            }
            onClose(true);
        } catch (error) {
            if (advancedSettings.current && error.code?.startsWith('ASSET_CATEGORY_PREFIX_')) {
                advancedSettings.current.open = true;
            }
            setError(error.message || 'Could not save this record.');
            setPending(false);
        }
    }

    function renderField(field) {
        return <ManagementField key={field.key} field={field} record={formValues} group={group} data={data}
            change={change} currency={currency} disabled={Boolean(record && group === 'maintenance' && field.key === 'assetId')}
            readOnly={field.key === 'assetCodePrefix' && Boolean(record?.assetCodePrefixLocked)}/>;
    }

    return <form onSubmit={submit}>
        <div className="asset-form-grid">{basicFields.map(renderField)}</div>
        {advancedFields.length > 0 && <details className="asset-category-advanced" ref={advancedSettings}
            onInvalid={event => { event.currentTarget.open = true; }}>
            <summary>Advanced Settings</summary>
            <div className="asset-form-grid">{advancedFields.map(renderField)}</div>
        </details>}
        {group === 'models' && <ModelSpecificationFields
            attributes={attributes} record={values} update={updateSpecification}
            requireValues={!record || String(record.categoryId) !== String(values.categoryId) || specificationChanges.length > 0}/>}
        {selectedAsset?.serialNumber && ['maintenance', 'disposal'].includes(group) && <p>Serial number: {selectedAsset.serialNumber}</p>}
        {preview && <dl className="admin-records-details" aria-live="polite">
            {Object.entries(preview).map(([key, value]) => <div key={key}>
                <dt>{managementExtras[key]?.label || 'Months included'}</dt>
                <dd>{managementExtras[key]?.money ? formatMoney(value, currency) : value}</dd>
            </div>)}
        </dl>}
        {error && <p role="alert" className="organization-form-error">{error}</p>}
        <div className="admin-records-actions">
            <button type="submit" className="asset-button asset-button--primary" disabled={pending}>
                {pending ? 'Saving…' : config.action || (isMaster ? 'Save' : 'Save preview entry')}
            </button>
            <button type="button" className="asset-button" onClick={() => onClose(false)} disabled={pending}>Cancel</button>
        </div>
    </form>;
}

function ManagementDialog({ group, data, actions, selection, onClose }) {
    const config = sections[group];
    const { record, mode } = selection;
    const heading = useId();
    const dialog = useRef(null);
    useEffect(() => {
        const element = dialog.current;
        if (element.showModal) element.showModal();
        else element.setAttribute('open', '');
        return () => { if (element.open) element.close?.(); };
    }, []);
    const detailFields = record == null ? [] : [
        ...sectionFields(config, record),
        ...fieldsFor(config, config.columns.filter(key => !config.fields.some(field => field.key === key))),
    ];
    if (group === 'disposal' && record) detailFields.push(managementExtras.gainLoss);
    const subcategories = group === 'categories' && record
        ? data.masters.categories.filter(category => String(category.parentId) === String(record.id)) : [];

    return <dialog ref={dialog} className="admin-records-dialog" aria-labelledby={heading}
        onCancel={event => { event.preventDefault(); onClose(false); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close dialog"
                onClick={() => onClose(false)}><X size={20} aria-hidden="true"/></button>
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
                {group === 'models' && <ModelSpecificationDetails data={data} record={record}/>}
                {group === 'maintenance' && record.statusHistory?.length > 0 && <section>
                    <h3>Status history</h3>
                    <ul>{record.statusHistory.map((event, index) => <li key={index}>{event.date} · {event.status}</li>)}</ul>
                </section>}
                <button type="button" className="asset-button" onClick={() => onClose(false)}>Close</button>
            </> : <GroupForm group={group} record={record} data={data} actions={actions} onClose={onClose}/>}
        </div>
    </dialog>;
}

function ManagementDirectory({ group, data, actions, canEdit }) {
    const config = sections[group];
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('All');
    const [selection, setSelection] = useState(null);
    const [saved, setSaved] = useState(false);
    const heading = useId();
    const columns = fieldsFor(config, config.columns);
    const searchFields = masterSections.includes(group) ? config.fields : columns;
    const search = status(query);
    const hasCoverage = ['warranties', 'amc'].includes(group);
    const visible = recordsFor(group, data).filter(record =>
        (!hasCoverage || matchesCoverage(record, filter))
        && searchFields.some(field => status(valueFor(field, record, data.assets)).includes(search)));
    const coverageFilters = ['All', 'Active', 'Expires in 30 days', 'Expires in 60 days', 'Expired',
        group === 'warranties' ? 'Without warranty' : 'Renewals due'];

    function open(selection) {
        setSaved(false);
        setSelection(selection);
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
        {saved && <p role="status">{masterSections.includes(group) ? config.item + ' saved.' : 'Preview entry saved for this session.'}</p>}
        {visible.length ? <AdminDataTable headingId={heading} columns={[...columns.map(field => config.columnLabels?.[field.key] ?? field.label), 'Actions']}
            paginationKey={[group, query, filter].join('/')}>
            {visible.map(record => <tr key={record.id}>
                {columns.map(field => <td key={field.key}>
                    {['status', 'coverageStatus'].includes(field.key)
                        ? <span className="asset-badge">{valueFor(field, record, data.assets)}</span>
                        : valueFor(field, record, data.assets)}
                </td>)}
                <td><div className="admin-records-actions">
                    <ActionIconButton icon={Eye} label="View" aria-label={'View ' + rowName(record, data.assets)}
                        onClick={() => open({ mode: 'view', record })}/>
                    {canEdit && !record.readOnly && <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + rowName(record, data.assets)}
                        onClick={() => open({ mode: 'edit', record })}/>}
                </div></td>
            </tr>)}
        </AdminDataTable> : <p className="asset-empty">{query || filter !== 'All' ? 'No records match your filters.'
            : masterSections.includes(group) ? 'No ' + config.title.toLowerCase() + ' yet.' : 'No preview entries in this session.'}</p>}
        {selection && <ManagementDialog group={group} data={data} actions={actions} selection={selection}
            onClose={updated => { setSelection(null); if (updated) setSaved(true); }}/>}
    </section>;
}

export function AssetManagement({ page, data, actions, canEdit }) {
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
        <ManagementDirectory key={group} group={group} data={data} actions={actions} canEdit={canEdit}/>
    </>;
}
