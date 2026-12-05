import { X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SearchableSelect } from '../../components/common/SearchableSelect.jsx';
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

export function AssetForm({ asset, data, onSave, onClose }) {
    const [categoryId, setCategoryId] = useState(asset?.categoryId ?? '');
    const [manufacturerId, setManufacturerId] = useState(asset?.manufacturerId ?? '');
    const [modelId, setModelId] = useState(asset?.modelId ?? '');
    const [ownership, setOwnership] = useState({
        buh: asset?.buh ?? '', division: asset?.division ?? '', department: asset?.department ?? '',
    });
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);
    const [assignee, setAssignee] = useState(null);
    const [registrationStatus, setRegistrationStatus] = useState(registrationStatuses[0]);
    const assignableEmployees = useMemo(() => data.employees.filter(employee => employee.active !== false && !employee.exitDate), [data.employees]);
    const loadEmployees = useEmployeeChoices(assignableEmployees);
    const models = data.masters.models.filter(item => item.manufacturerId === manufacturerId && item.categoryId === categoryId);
    const title = asset ? 'Edit Asset' : 'Register Asset';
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

    async function submit(event) {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(event.currentTarget));
        if (!String(values.name ?? '').trim() || !String(values.serialNumber ?? '').trim()) {
            setError('Enter an asset name and serial number.');
            return;
        }
        Object.assign(values, { categoryId, manufacturerId, modelId, departmentId });
        if (!asset && assignee) {
            if (!assignee.department) {
                setError('This employee has no active Department in the employee master. Update the employee record first.');
                return;
            }
            if (values.status !== registrationStatuses[0]) {
                setError('Register the asset as Available to assign it to an employee.');
                return;
            }
            values.assignedEmployeeId = String(assignee.recordId);
        }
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
        <form className="asset-ops-form" onSubmit={submit}>
            <AssetFormSection title="Identification">
                <AssetField label="Asset ID" value={asset?.id ?? 'Generated on registration'} readOnly/>
                {input('name', 'Asset name', { required: true, maxLength: 200 })}
                <AssetField label="Category" name="categoryId" required choices={activeChoices(data.masters.categories, categoryId)} value={categoryId}
                    onChange={event => { setCategoryId(event.target.value); setModelId(''); }}/>
                <AssetField label="Manufacturer" name="manufacturerId" required choices={activeChoices(data.masters.manufacturers, manufacturerId)}
                    value={manufacturerId} onChange={event => { setManufacturerId(event.target.value); setModelId(''); }}/>
                <AssetField label="Model" name="modelId" required choices={activeChoices(models, modelId)} value={modelId}
                    disabled={!manufacturerId || !categoryId} placeholder={manufacturerId && categoryId && !models.length
                        ? 'No model for this manufacturer and category' : 'Select a model'}
                    onChange={event => setModelId(event.target.value)}/>
                {input('serialNumber', 'Serial number', { required: true, maxLength: 100 })}
                {input('serviceTag', 'Service tag', { maxLength: 100 })}
                {input('internalTag', 'Internal tag', { maxLength: 60 })}
                {input('barcode', 'Barcode or QR code', { maxLength: 120 })}
                {input('description', 'Asset description', { as: 'textarea', maxLength: 2000 })}
            </AssetFormSection>
            <AssetFormSection title="Technical details">
                {input('macAddress', 'MAC address', { maxLength: 17, placeholder: '00:1A:2B:3C:4D:5E' })}
                {input('ipAddress', 'IP address', { maxLength: 45 })}
                {input('configuration', 'Configuration and specifications', { as: 'textarea', maxLength: 4000,
                    placeholder: 'Processor, RAM, storage, operating system and other specifications' })}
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
                {asset ? <>
                    <AssetField label="Current assigned employee" value={asset.employee ? employeeOptionLabel({ name: asset.employee, id: asset.employeeId })
                        : 'Unassigned'} readOnly/>
                    {asset.employee && <p>Use Transfers &amp; Returns to change who holds this asset.</p>}
                </> : <SearchableSelect label="Current assigned employee" placeholder="Unassigned — search name, Employee ID or email"
                    load={loadEmployees} selected={assignee} onChange={setAssignee} optionLabel={employeeOptionLabel}
                    isOptionDisabled={employee => !employee.department} emptyMessage="No matching active employee."/>}
                {!asset && assignee && <AssetFacts entries={[["Assigned employee's BUH", assignee.buh],
                    ["Assigned employee's Division", assignee.division], ["Assigned employee's Department", assignee.department]]}/>}
                {!asset && assignee && <p role="status">{assignee.department
                    ? 'The asset is registered and assigned to this employee. The owning organization above stays as selected.'
                    : 'This employee has no active Department in the employee master and cannot be assigned an asset.'}</p>}
                {locationLocked && <p>Ownership is separate from the assigned employee. Use Transfers & Returns to change the location of an assigned asset.</p>}
            </AssetFormSection>
            <AssetFormSection title="Lifecycle">
                {asset ? <AssetField label="Asset status" readOnly value={asset.status}/>
                    : <AssetField label="Asset status" name="status" choices={registrationStatuses} required value={assignee ? registrationStatuses[0] : registrationStatus}
                        disabled={Boolean(assignee)} onChange={event => setRegistrationStatus(event.target.value)}/>}
                {!asset && assignee && <input type="hidden" name="status" value={registrationStatuses[0]}/>}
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
    const events = [
        ...(data.records.assignments ?? []).filter(record => record.assetId === asset.id)
            .map(record => ({ key: 'a' + record.id, date: record.date, text: 'Assigned to ' + record.employee + ' (' + record.employeeId + ')' })),
        ...(data.records.returns ?? []).filter(record => record.assetId === asset.id)
            .map(record => ({ key: 'r' + record.id, date: record.date, text: 'Returned by ' + record.employee + ' · ' + record.status })),
    ].sort((first, second) => String(second.date).localeCompare(String(first.date)));
    const groups = [
        ['Identification', [['Asset ID', asset.id], ['Data class', asset.isSample ? 'SAMPLE / TEST — fictional, not company data' : 'Official'],
            ['Status', asset.status], ['Category', asset.category],
            ['Manufacturer', asset.manufacturer], ['Model', asset.model], ['Serial number', asset.serialNumber],
            ['Service tag', asset.serviceTag], ['Internal tag', asset.internalTag], ['Barcode or QR code', asset.barcode],
            ['Description', asset.description]]],
        ['Technical details', [['MAC address', asset.macAddress], ['IP address', asset.ipAddress],
            ['Configuration and specifications', asset.configuration]]],
        ['Procurement', [['Purchase date', asset.purchaseDate], ['Purchase cost', assetMoney(asset.purchaseValue, asset.currency)],
            ['Warranty expiry', asset.warrantyEnd || 'Not recorded'],
            ['Vendor', asset.vendor], ['Purchase order number', asset.poNumber], ['Invoice number', asset.invoiceNumber]]],
        ['Organizational ownership', [['BUH', asset.buh], ['Division', asset.division], ['Department', asset.department],
            ['Cost center', asset.costCenter], ['Location', asset.location], ['Custodian', asset.custodian]]],
        ['Current assignment', [['Assigned employee', asset.employee ? asset.employee + ' (' + asset.employeeId + ')' : 'Unassigned'],
            ["Employee's BUH at assignment", asset.employee && asset.employeeBuh],
            ["Employee's division at assignment", asset.employee && asset.employeeDivision],
            ["Employee's department at assignment", asset.employee && asset.employeeDepartment],
            ['Assigned on', asset.assignedDate],
            ['Custody type', asset.employee && (asset.assignmentIsTest ? 'TEST assignment of sample hardware — not genuine custody' : 'Official')]]],
        ['Lifecycle', [['Condition', asset.condition], ['Capitalization', asset.capitalization], ['Depreciation method', asset.depreciationMethod],
            ['Useful life (months)', asset.usefulLife], ['Expected residual value', assetMoney(asset.residualValue, asset.currency)],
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
        <StatusHistory asset={asset} actions={actions}/>
        <button type="button" className="asset-button" onClick={onClose}>Close</button>
    </AssetDialog>;
}
