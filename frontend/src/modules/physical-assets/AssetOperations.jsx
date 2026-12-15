import { ClipboardCheck, Eye, FilePlus2, PackageCheck, Pencil, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SearchableSelect } from '../../components/common/SearchableSelect.jsx';
import { suggestVendorCode, vendorCategories } from '../admin/vendors/vendorValues.js';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import {
    AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection,
    assetConditions, assetDate, assetMoney,
} from './AssetRecordDialogs.jsx';
import { assignmentTypes, returnOutcomes, storedValue } from './physicalAssetData.js';

import { AssetApprovalWorkflow } from './AssetApprovals.jsx';
import { EmployeeAssetClearance } from './EmployeeAssetClearance.jsx';

export { AssetDetail, AssetForm } from './AssetRecordDialogs.jsx';

const missingOrganization = 'This employee has no active Department in the employee master. Update the employee record first.';

const assetChoices = assets => assets.map(asset => ({ id: asset.id, name: asset.id + ' · ' + asset.name }));
const employeeDisplay = (employee, id) => employee ? employee + (id ? ' (' + id + ')' : '') : 'Unassigned';

function AssetOperationForm({ title, action, onClose, onSubmit, disabled, preview = false, children }) {
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);

    async function submit(event) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setError('');
        setPending(true);
        try {
            await onSubmit(form);
            onClose();
        } catch (failure) {
            setError(failure.message || 'Could not save this record.');
            setPending(false);
        }
    }

    return <AssetDialog title={title} onClose={onClose} preview={preview}>
        <form className="asset-ops-form" onSubmit={submit}>
            {children}
            {error && <p className="asset-ops-error" role="alert">{error}</p>}
            <AssetFormActions action={action} onClose={onClose} disabled={disabled} pending={pending}/>
        </form>
    </AssetDialog>;
}

// Unique {id, name} choices sorted by name, built from the employees that can be assigned.
function organizationChoices(employees, idKey, nameKey) {
    const choices = new Map();
    for (const employee of employees) {
        if (employee[idKey] != null && !choices.has(String(employee[idKey]))) {
            choices.set(String(employee[idKey]), { id: String(employee[idKey]), name: employee[nameKey] || 'Unnamed' });
        }
    }
    return [...choices.values()].sort((first, second) => first.name.localeCompare(second.name));
}

// Division → Department → Employee: only the employees of the chosen department are listed, by name.
function EmployeeByDepartmentFields({ employees, value, onChange }) {
    const [divisionId, setDivisionId] = useState('');
    const [departmentId, setDepartmentId] = useState('');
    const divisions = organizationChoices(employees, 'divisionId', 'division');
    const departments = organizationChoices(employees.filter(employee => String(employee.divisionId) === divisionId),
        'departmentId', 'department');
    const members = employees.filter(employee => String(employee.divisionId) === divisionId
        && String(employee.departmentId) === departmentId)
        .map(employee => ({ id: String(employee.id), name: employee.name }))
        .sort((first, second) => first.name.localeCompare(second.name));
    return <>
        <AssetField label="Division" name="employeeDivisionId" choices={divisions} required value={divisionId} placeholder="Choose a division"
            onChange={event => { setDivisionId(event.target.value); setDepartmentId(''); onChange(''); }}/>
        <AssetField label="Department" name="employeeDepartmentId" choices={departments} required value={departmentId} disabled={!divisionId}
            placeholder={divisionId ? 'Choose a department' : 'Choose a division first'}
            onChange={event => { setDepartmentId(event.target.value); onChange(''); }}/>
        <AssetField label="Employee" name="employeeId" choices={members} required value={value} disabled={!departmentId}
            placeholder={!departmentId ? 'Choose a department first' : members.length ? 'Choose an employee' : 'No active employees in this department'}
            onChange={event => onChange(event.target.value)}/>
    </>;
}

function AccessoryFields({ options, name, legend, defaultChecked = false }) {
    if (!options.length) return null;
    return <fieldset className="asset-ops-section">
        <legend>{legend}</legend>
        <div className="asset-ops-checks">{options.map(accessory => <label key={accessory.id} className="organization-check">
            <input type="checkbox" name={name} value={accessory.id} defaultChecked={defaultChecked}/> {accessory.name}
        </label>)}</div>
    </fieldset>;
}

export function AssetAssignmentDialog({ asset: preselected, data, actions, onClose }) {
    const assets = data.assets.filter(asset => asset.status === 'Available' && !asset.assignmentId);
    // Only employees with a division and department in the employee master can receive an asset.
    const employees = data.employees.filter(employee => employee.active !== false && !employee.exitDate
        && employee.divisionId != null && employee.departmentId != null);
    const [employeeId, setEmployeeId] = useState('');
    const [assetId, setAssetId] = useState(preselected?.id ?? '');
    const employee = employees.find(item => String(item.id) === employeeId);
    const today = assetDate();

    async function submit(form) {
        const asset = assets.find(item => item.id === form.get('assetId'));
        const date = form.get('date');
        const expectedReturnDate = form.get('expectedReturnDate');
        if (!asset || !employee) throw new Error('Choose an available asset and an active employee.');
        if (!employee.department) throw new Error(missingOrganization);
        if (expectedReturnDate && expectedReturnDate < date) throw new Error('Expected return cannot precede assignment.');
        // The server takes BUH, division and department from the employee master; they are never inherited from the asset.
        await actions.assignAsset(asset.recordId, {
            employeeId: employee.recordId, assignedDate: date, expectedReturnDate: expectedReturnDate || null,
            assignmentType: storedValue(form.get('assignmentType')), condition: storedValue(form.get('condition')),
            remarks: String(form.get('notes')).trim() || null, acknowledged: Boolean(form.get('acknowledgement')),
            accessoryIds: form.getAll('accessories').map(Number),
        });
    }

    return <AssetOperationForm title="Assign Asset" action="Assign Asset" onClose={onClose} onSubmit={submit}
        disabled={!assets.length || !employees.length}>
        <AssetFormSection title="Assignment">
            <AssetField label="Asset" name="assetId" choices={assetChoices(assets)} required value={assetId}
                onChange={event => setAssetId(event.target.value)}/>
            <EmployeeByDepartmentFields employees={employees} value={employeeId} onChange={setEmployeeId}/>
            <AssetField label="Assignment date" name="date" type="date" defaultValue={today} max={today} required/>
            <AssetField label="Expected return date" name="expectedReturnDate" type="date"/>
            <AssetField label="Assignment type" name="assignmentType" choices={assignmentTypes} defaultValue="Permanent" required/>
            <AssetField label="Condition at handover" name="condition" choices={assetConditions} defaultValue={preselected?.condition || 'Good'} required/>
            <AssetField label="Handover remarks" name="notes" as="textarea" maxLength={500}/>
            <label className="organization-check">
                <input type="checkbox" name="acknowledgement"/> Employee acknowledged receipt
            </label>
        </AssetFormSection>
        {employee && <AssetFacts entries={[['BUH', employee.buh], ['Division', employee.division], ['Department', employee.department]]}/>}
        {employee && !employee.department && <p role="status">{missingOrganization}</p>}
        <AccessoryFields options={data.masters.accessories.filter(item => item.status === 'Active')} name="accessories" legend="Accessories issued"/>
        {assets.length === 0 && <p role="status">No available assets can be assigned.</p>}
    </AssetOperationForm>;
}

const vendorLabel = vendor => vendor.name + (vendor.code ? ' — ' + vendor.code : '');
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const modelChoice = model => ({ id: model.id, name: [model.manufacturer, model.name].filter(Boolean).join(' ')
    + (model.modelNumber ? ' (' + model.modelNumber + ')' : '') + ' · ' + model.category });

// Placeholder vendor used when a draft is saved without one.
const unspecifiedVendor = 'Not specified';
const procurementCurrencies = ['INR', 'USD', 'EUR', 'GBP'];
const maxProcurementQuantity = 100000;
const maxProcurementCents = 10n ** 18n - 1n;

function procurementLineCents({ quantity, unitCost }) {
    const count = Number(quantity);
    const amount = unitCost.trim();
    if (!/^\d+$/u.test(quantity) || count < 1 || count > maxProcurementQuantity || !/^\d{1,16}(\.\d{1,2})?$/u.test(amount)) return null;
    const [whole, fraction = ''] = amount.split('.');
    return BigInt(count) * BigInt(whole + fraction.padEnd(2, '0'));
}

function procurementAmount(cents) {
    const digits = String(cents).padStart(3, '0');
    return digits.slice(0, -2) + '.' + digits.slice(-2);
}

export function useVendorChoices(vendors) {
    return useCallback(async (_signal, { q, page }) => {
        const term = q.trim().toLowerCase();
        const matches = vendors.filter(vendor => !term || vendor.name.toLowerCase().includes(term)
            || String(vendor.code ?? '').toLowerCase().includes(term));
        const start = (page - 1) * 25;
        return { items: matches.slice(start, start + 25), pagination: { hasNext: matches.length > start + 25 } };
    }, [vendors]);
}

// Small vendor form used from New Procurement Draft. It saves through the existing Vendor API (POST /vendors).
function NewVendorPanel({ initialName, vendors, onSaved, onCancel, addVendor }) {
    const [name, setName] = useState(initialName);
    const [code, setCode] = useState(null);
    const [category, setCategory] = useState('');
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const knownCodes = useMemo(() => vendors.map(vendor => ({ vendorCode: vendor.code })), [vendors]);
    const vendorCode = code ?? suggestVendorCode(name, knownCodes);

    async function save() {
        const vendorName = name.trim().replace(/\s+/gu, ' ');
        const finalCode = vendorCode.trim();
        if (!vendorName || !finalCode || !category) return setError('Enter the vendor name, vendor code and vendor category.');
        const existing = vendors.find(vendor => sameText(vendor.name, vendorName));
        if (existing) return setError('A vendor named ' + existing.name + ' already exists. Choose it from the Vendor list.');
        if (vendors.some(vendor => sameText(vendor.code, finalCode))) return setError('Vendor code ' + finalCode + ' is already in use.');
        setError('');
        setSaving(true);
        try {
            const item = await addVendor({ vendorName, vendorCode: finalCode, vendorCategory: category });
            onSaved({ id: item.id, name: item.vendorName ?? vendorName, code: item.vendorCode ?? finalCode });
        } catch (failure) {
            setError(failure.response?.status === 403 ? 'You do not have permission to add vendors. Ask an administrator.'
                : failure.message || 'Could not add this vendor.');
            setSaving(false);
        }
    }

    return <fieldset className="asset-ops-section asset-new-vendor" aria-label="Add New Vendor">
        <legend>Add New Vendor</legend>
        <div className="asset-form-grid">
            <AssetField label="Vendor name" value={name} maxLength={255} onChange={event => setName(event.target.value)} autoFocus/>
            <AssetField label="Vendor code" value={vendorCode} maxLength={50} onChange={event => setCode(event.target.value)}/>
            <AssetField label="Vendor category" choices={vendorCategories} value={category} placeholder="Choose a category"
                onChange={event => setCategory(event.target.value)}/>
        </div>
        {error && <p className="asset-ops-error" role="alert">{error}</p>}
        <div className="admin-records-actions">
            <button type="button" className="asset-button" onClick={onCancel} disabled={saving}>Cancel</button>
            <button type="button" className="asset-button asset-button--primary" onClick={save} disabled={saving}>
                {saving ? 'Saving vendor…' : 'Save Vendor'}</button>
        </div>
    </fieldset>;
}

const procurementDocumentTypes = [{ id: 'invoice', name: 'Invoice' }, { id: 'purchase_order', name: 'Purchase order' },
    { id: 'other', name: 'Other evidence (tax, delivery, quotation)' }];
const procurementDocumentLabel = type => procurementDocumentTypes.find(item => item.id === type)?.name.split(' (')[0] ?? type;
const taxPattern = /^\d{1,16}(\.\d{1,2})?$/u;

async function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    try { link.click(); } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}

// Saved supporting evidence of a procurement, with downloads.
function ProcurementDocuments({ id, actions }) {
    const [documents, setDocuments] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
        if (!actions.procurementDocuments || id == null) return undefined;
        const controller = new AbortController();
        actions.procurementDocuments(id, controller.signal)
            .then(({ items }) => { if (!controller.signal.aborted) setDocuments(items); })
            .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
        return () => controller.abort();
    }, [actions, id]);
    if (!actions.procurementDocuments || id == null) return null;
    async function download(item) {
        setError('');
        try { await downloadBlob(await actions.downloadProcurementDocument(id, item.id), item.originalFilename); }
        catch (failure) { setError(failure.message || 'Could not download the document.'); }
    }
    return <div className="asset-procurement-documents">
        <strong>Saved evidence</strong>
        {error && <p role="alert" className="asset-ops-error">{error}</p>}
        {documents ? documents.length ? <ul>{documents.map(item => <li key={item.id}>
            <button type="button" className="asset-button" onClick={() => download(item)}>
                {procurementDocumentLabel(item.documentType)}: {item.originalFilename}
            </button>
        </li>)}</ul> : <p>No supporting documents attached.</p> : !error && <p role="status">Loading supporting documents…</p>}
    </div>;
}

function ProcurementDialog({ record, data, onClose, actions, canAddVendor = false }) {
    const [taxAmount, setTaxAmount] = useState(record && Number(record.taxAmount) ? String(record.taxAmount) : '');
    const [files, setFiles] = useState([]);
    const [documentType, setDocumentType] = useState('invoice');
    // After a new draft is saved its id is kept, so a failed upload can be retried without creating a second draft.
    const savedId = useRef(record?.id ?? null);
    const uploaded = useRef(new Set());
    const [vendor, setVendor] = useState(() => record
        ? record.vendor === unspecifiedVendor ? null
            : data.vendors.find(item => String(item.id) === record.vendorId) ?? { id: record.vendorId, name: record.vendor }
        : null);
    const [newVendor, setNewVendor] = useState(null);
    const [currency, setCurrency] = useState(record?.currency ?? 'INR');
    const [lines, setLines] = useState(() => (record?.lines.length ? record.lines : [{ quantity: 1 }])
        .map(line => ({ id: line.id, modelId: String(line.modelId ?? ''), quantity: String(line.quantity), unitCost: String(line.unitCost ?? '') })));
    const namedVendors = useMemo(() => data.vendors.filter(item => item.name !== unspecifiedVendor), [data.vendors]);
    const loadVendors = useVendorChoices(namedVendors);
    const modelById = useMemo(() => new Map(data.masters.models.map(model => [String(model.id), model])), [data.masters.models]);
    const models = useMemo(() => data.masters.models.filter(model => model.status === 'Active').map(modelChoice)
        .sort((a, b) => a.name.localeCompare(b.name)), [data.masters.models]);
    const currencies = record?.currency && !procurementCurrencies.includes(record.currency)
        ? [...procurementCurrencies, record.currency] : procurementCurrencies;
    const amounts = lines.map(procurementLineCents);
    const amountsValid = amounts.every(amount => amount != null);
    const taxText = taxAmount.trim();
    const taxValid = !taxText || taxPattern.test(taxText);
    const taxCents = taxValid && taxText ? BigInt(taxText.split('.')[0] + (taxText.split('.')[1] ?? '').padEnd(2, '0')) : 0n;
    const subtotal = amountsValid ? amounts.reduce((sum, amount) => sum + amount, 0n) : null;
    const total = subtotal != null && taxValid ? subtotal + taxCents : null;
    const totalValid = total != null && total <= maxProcurementCents;
    const currencyValid = currencies.includes(currency);

    function updateLine(index, key, value) {
        setLines(current => current.map((line, position) => position === index ? { ...line, [key]: value } : line));
    }

    async function submit(form) {
        if (newVendor !== null) throw new Error('Save or cancel the new vendor first.');
        if (!currencyValid) throw new Error('Choose a currency.');
        if (lines.some(line => modelById.get(line.modelId)?.status !== 'Active')) throw new Error('Choose an active asset model for each line.');
        if (!amountsValid) throw new Error('Enter a whole quantity from 1 to 100,000 and a unit cost with up to two decimals.');
        if (!taxValid) throw new Error('Enter the tax amount as a positive amount with up to two decimals.');
        if (!totalValid) throw new Error('The purchase total is too large.');
        const invoiceDate = form.get('invoiceDate');
        if (invoiceDate && form.get('purchaseDate') && invoiceDate < form.get('purchaseDate')) {
            throw new Error('Invoice date cannot be before the purchase date.');
        }
        if (savedId.current == null || record) {
            const saved = await actions.saveProcurement({
                vendorId: vendor?.id ?? null, poNumber: String(form.get('poNumber')).trim(), purchaseDate: form.get('purchaseDate'), currency,
                invoiceNumber: String(form.get('invoiceNumber') ?? ''), invoiceDate, taxAmount: taxText,
                notes: String(form.get('notes') ?? ''),
                lines: lines.map(line => ({ ...(line.id != null && { id: line.id }), modelId: line.modelId,
                    quantity: Number(line.quantity), unitCost: line.unitCost.trim() })),
            }, record?.id);
            savedId.current = record?.id ?? saved?.id ?? null;
        }
        for (const file of files) {
            const key = file.name + ':' + file.size + ':' + file.lastModified;
            if (uploaded.current.has(key)) continue;
            try {
                await actions.uploadProcurementDocument(savedId.current, file, documentType);
                uploaded.current.add(key);
            } catch (failure) {
                throw new Error('The procurement draft was saved, but ' + file.name + ' could not be uploaded: '
                    + (failure.message || 'upload failed') + ' Fix the file and press Save again to retry the upload.');
            }
        }
    }

    return <AssetOperationForm title={record ? 'Edit Procurement Draft' : 'New Procurement Draft'} action="Save"
        onClose={onClose} onSubmit={submit} disabled={newVendor !== null}>
        <AssetFormSection title="Purchase details">
            <SearchableSelect label="Vendor" placeholder="Optional: search active vendors" load={loadVendors} selected={vendor}
                onChange={setVendor} optionLabel={vendorLabel} emptyMessage="No matching active vendor."
                createOption={canAddVendor ? { label: typed => 'Add New Vendor: \u201c' + typed + '\u201d', onCreate: typed => setNewVendor(typed) } : undefined}/>
            <AssetField label="Purchase order number" name="poNumber" defaultValue={record?.poNumber ?? ''} maxLength={60}/>
            <AssetField label="Purchase date" name="purchaseDate" type="date" defaultValue={record?.purchaseDate ?? ''} max={assetDate()}/>
            <AssetField label="Currency" name="currency" choices={currencies} value={currency}
                onChange={event => setCurrency(event.target.value)} required/>
        </AssetFormSection>
        {newVendor !== null && <NewVendorPanel initialName={newVendor} vendors={data.vendors} addVendor={actions.addVendor}
            onCancel={() => setNewVendor(null)} onSaved={saved => { setVendor(saved); setNewVendor(null); }}/>}
        {lines.map((line, index) => {
            const model = modelById.get(line.modelId);
            const saved = record?.lines[index];
            const isSavedModel = saved && String(saved.modelId) === line.modelId;
            const choices = line.modelId && model?.status !== 'Active'
                ? [...models, { id: line.modelId, name: (model?.name ?? saved?.modelName ?? 'Saved model') + ' (inactive)' }]
                : models;
            return <AssetFormSection key={line.id ?? 'new'} title={lines.length > 1 ? 'Purchase line ' + (index + 1) : 'Asset details'}>
                <AssetField label="Asset model / item" name="modelId" choices={choices} placeholder="Choose an asset model" required
                    value={line.modelId} onChange={event => updateLine(index, 'modelId', event.target.value)}/>
                <AssetField label="Category" value={model?.category ?? (isSavedModel ? saved.categoryName : '') ?? ''} readOnly/>
                <AssetField label="Manufacturer" value={model?.manufacturer ?? (isSavedModel ? saved.manufacturerName : '') ?? ''} readOnly/>
                <AssetField label="Quantity" name="quantity" type="number" value={line.quantity} min={1} max={maxProcurementQuantity} step={1} required
                    onChange={event => updateLine(index, 'quantity', event.target.value)}/>
                <AssetField label="Unit cost" name="unitCost" type="number" value={line.unitCost} min={0} step="0.01" required
                    onChange={event => updateLine(index, 'unitCost', event.target.value)}/>
            </AssetFormSection>;
        })}
        <AssetFormSection title="Invoice, tax and supporting evidence">
            <AssetField label="Invoice number" name="invoiceNumber" defaultValue={record?.invoiceNumber ?? ''} maxLength={60}/>
            <AssetField label="Invoice date" name="invoiceDate" type="date" defaultValue={record?.invoiceDate ?? ''} max={assetDate()}/>
            <AssetField label="Tax amount" name="taxAmount" type="number" min={0} step="0.01" value={taxAmount}
                placeholder="0.00" onChange={event => setTaxAmount(event.target.value)}/>
            <AssetField label="Notes" name="notes" as="textarea" maxLength={2000} defaultValue={record?.notes ?? ''}/>
            {actions.uploadProcurementDocument && <>
                <AssetField label="Document type" name="documentType" choices={procurementDocumentTypes} value={documentType} required
                    onChange={event => setDocumentType(event.target.value)}/>
                <label className="asset-field">Supporting documents
                    <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv"
                        onChange={event => { setFiles([...event.target.files]); uploaded.current = new Set(); }}/>
                    <small>PDF, PNG, JPEG, XLSX or CSV. Uploaded documents are kept as permanent evidence.</small>
                </label>
            </>}
            {record && <ProcurementDocuments id={record.id} actions={actions}/>}
        </AssetFormSection>
        <AssetFacts entries={[
            ['Subtotal', subtotal != null && subtotal <= maxProcurementCents && currencyValid ? assetMoney(procurementAmount(subtotal), currency) : '—'],
            ['Tax', taxValid && currencyValid ? assetMoney(procurementAmount(taxCents), currency) : 'Enter a valid tax amount'],
            ['Total purchase cost', totalValid && currencyValid ? assetMoney(procurementAmount(total), currency)
                : total != null && !totalValid ? 'Purchase total is too large' : 'Enter quantity, unit cost and currency']]}/>
        {!canAddVendor && <p className="asset-ops-hint">Only administrators can add vendors. Ask one to add a missing vendor.</p>}
        <p className="asset-ops-hint">Invoice, tax and evidence are optional on the draft; Post confirms the invoice during purchase verification.</p>
    </AssetOperationForm>;
}

function AccessoryReturn({ item }) {
    const [outcome, setOutcome] = useState('Returned');
    const name = item.name || 'Accessory #' + item.id;
    const grouped = item.quantity > 1;
    return <div className="asset-form-grid">
        <AssetField label={grouped ? name + ' (' + item.quantity + ' issued)' : name}
            name={'accessoryOutcome-' + item.id} choices={grouped ? ['Returned', 'Missing', 'Partial'] : ['Returned', 'Missing']}
            value={outcome} onChange={event => setOutcome(event.target.value)} required/>
        {outcome === 'Partial' && <AssetField label={'Returned quantity for ' + name} name={'accessoryQuantity-' + item.id}
            type="number" min={1} max={item.quantity - 1} step={1} defaultValue={1} required/>}
    </div>;
}

function ReturnDialog({ data, actions, onClose }) {
    const assigned = data.assets.filter(asset => asset.status === 'Assigned' && asset.assignmentId);
    const [assetId, setAssetId] = useState('');
    const asset = assigned.find(item => item.id === assetId);
    const assignment = (data.records.assignments ?? []).find(record => record.id === asset?.assignmentId
        && record.assetRecordId === asset.recordId && record.status === 'Assigned');
    const accessories = assignment?.items ?? [];

    async function submit(form) {
        const date = form.get('date');
        const condition = form.get('condition');
        const outcome = form.get('outcome');
        if (!asset || !assignment) throw new Error('Choose a currently assigned asset.');
        if (asset.assignedDate && date < asset.assignedDate) throw new Error('Return date cannot precede assignment.');
        if (condition === 'Damaged' && outcome === 'Available') throw new Error('Choose an inspection, repair or retirement outcome for a damaged asset.');
        const returnedItems = accessories.map(item => {
            const selection = form.get('accessoryOutcome-' + item.id);
            const quantityReturned = selection === 'Returned' ? item.quantity : selection === 'Missing' ? 0
                : Number(form.get('accessoryQuantity-' + item.id));
            return { assignmentItemId: item.id, quantityReturned };
        });
        await actions.returnAsset(asset.recordId, {
            assignmentId: assignment.id, returnDate: date, condition: storedValue(condition), outcome: storedValue(outcome),
            damageDetails: String(form.get('damage')).trim() || null, inspectionRemarks: String(form.get('notes')).trim() || null,
            returnedItems,
        });
    }

    return <AssetOperationForm title="Record Asset Return" action="Record Return" onClose={onClose} onSubmit={submit}
        disabled={!assigned.length}>
        <AssetFormSection title="Return inspection">
            <AssetField label="Asset" name="assetId" choices={assetChoices(assigned)} value={assetId}
                onChange={event => setAssetId(event.target.value)} required/>
            <AssetField label="Employee" value={assignment?.employee ?? ''} readOnly/>
            <AssetField label="Received By" value={data.receiverName ?? ''} placeholder="Signed-in user" readOnly/>
            <AssetField label="Return date" name="date" type="date" defaultValue={assetDate()} min={asset?.assignedDate || undefined}
                max={assetDate()} required/>
            <AssetField label="Physical condition" name="condition" choices={assetConditions} defaultValue="Good" required/>
            <AssetField label="Outcome" name="outcome" choices={returnOutcomes} defaultValue="Available" required/>
            <AssetField label="Damage details" name="damage" as="textarea" maxLength={1000}/>
            <AssetField label="Inspection remarks" name="notes" as="textarea" maxLength={1000}/>
        </AssetFormSection>
        {assignment && <AssetFormSection title="Issued accessories" key={assignment.id}>
            {accessories.map(item => <AccessoryReturn key={item.id} item={item}/>)}
            {!accessories.length && <p>No accessories were issued with this assignment.</p>}
        </AssetFormSection>}
        {!assigned.length && <p role="status">No assets are currently assigned.</p>}
    </AssetOperationForm>;
}

function StocktakeDialog({ data, onClose, actions }) {
    const eligible = data.assets.filter(asset => asset.status !== 'Disposed');
    const [assetId, setAssetId] = useState('');
    const [serial, setSerial] = useState('');
    const [locationId, setLocationId] = useState('');
    const [result, setResult] = useState('');
    const [requestKey] = useState(() => crypto.randomUUID());
    const asset = eligible.find(item => item.id === assetId);
    const missing = result === 'Missing';
    const date = assetDate();
    const locations = data.masters.locations.filter(item =>
        item.status === 'Active' || String(item.id) === asset?.locationId);
    const discrepancies = asset && !missing && serial.trim() && locationId
        ? [
            !sameText(serial, asset.serialNumber) && 'Serial number differs',
            locationId !== asset.locationId && 'Location differs',
        ].filter(Boolean) : null;

    async function submit(form) {
        if (!asset) throw new Error('Choose an asset to verify.');
        if (!missing && !discrepancies) throw new Error('Enter the observed serial number and location.');
        if (result === 'Matched' && discrepancies.length) {
            throw new Error('Serial number or location differs from the register. Select Mismatch.');
        }
        if (result === 'Mismatch' && !discrepancies.length) {
            throw new Error('Observed serial number and location match the register. Select Matched.');
        }
        await actions.saveVerification({
            requestKey,
            assetId: asset.recordId,
            verificationDate: form.get('date'),
            observedSerialNumber: missing ? null : serial.trim(),
            observedLocationId: missing ? null : locationId,
            physicalCondition: missing ? null : storedValue(form.get('condition')),
            result: storedValue(result),
            findings: String(form.get('notes')).trim() || null,
        });
    }

    return <AssetOperationForm title="Verify Physical Asset" action="Save Verification" onClose={onClose} onSubmit={submit}
        disabled={!eligible.length}>
        <AssetFormSection title="Verification">
            <AssetField label="Asset" choices={assetChoices(eligible)} required value={assetId}
                onChange={event => {
                    setAssetId(event.target.value);
                    setSerial('');
                    setLocationId('');
                    setResult('');
                }}/>
            <AssetField label="Verification Date" name="date" type="date" defaultValue={date} max={date} required/>
            <AssetField label="Verified By" value={data.receiverName ?? ''} readOnly/>
            <AssetField label="Verification Result" choices={['Matched', 'Mismatch', 'Missing']} required value={result}
                onChange={event => {
                    const value = event.target.value;
                    setResult(value);
                    if (value === 'Missing') {
                        setSerial('');
                        setLocationId('');
                    }
                }}/>
        </AssetFormSection>
        <AssetFormSection title="Asset details">
            <AssetField label="Registered Serial Number" value={asset?.serialNumber ?? ''} readOnly/>
            <AssetField label="Observed Serial Number" maxLength={100} value={serial} disabled={missing}
                required={!missing} onChange={event => setSerial(event.target.value)}/>
            <AssetField label="Registered Location" value={asset ? asset.location || 'Not recorded' : ''} readOnly/>
            <AssetField label="Observed Location" choices={locations} value={locationId} disabled={missing}
                required={!missing} onChange={event => setLocationId(event.target.value)}/>
            <AssetField key={assetId + (missing ? '-missing' : '-present')} label="Physical Condition" name="condition" choices={['Good', 'Fair', 'Damaged']}
                disabled={missing} required={!missing}/>
            <div className="asset-verification-findings">
                <AssetField label="Findings" name="notes" as="textarea" maxLength={500}/>
            </div>
        </AssetFormSection>
        {discrepancies && <p className="asset-verification-comparison" role="status">
            {discrepancies.length ? discrepancies.join(' · ') : 'Serial number and location match the register.'}
        </p>}
    </AssetOperationForm>;
}

// Post records the supplier invoice and closes the draft; Cancel withdraws it. Both keep the record (Phase 2 PRD §5.5 Section C).
function ProcurementDecisionDialog({ record, action, actions, onClose }) {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    async function submit(event) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const payload = action === 'post'
            ? { invoiceNumber: fields.get('invoiceNumber').trim(), invoiceDate: fields.get('invoiceDate') }
            : { reason: fields.get('reason').trim() };
        setPending(true); setError('');
        try { await actions.decideProcurement(record.id, action, payload); onClose(); }
        catch (failure) { setError(failure.message || 'The procurement could not be updated.'); }
        finally { setPending(false); }
    }
    return <AssetDialog title={(action === 'post' ? 'Post ' : 'Cancel ') + record.reference} onClose={() => { if (!pending) onClose(); }}>
        <form className="asset-ops-form" onSubmit={submit}>
            {action === 'post' ? <AssetFormSection title="Supplier invoice">
                <AssetField label="Invoice number" name="invoiceNumber" maxLength={60} required disabled={pending}
                    defaultValue={record.invoiceNumber ?? ''}/>
                <AssetField label="Invoice date" name="invoiceDate" type="date" required disabled={pending}
                    defaultValue={record.invoiceDate ?? ''} max={assetDate()}/>
                <ProcurementDocuments id={record.id} actions={actions}/>
            </AssetFormSection> : <AssetFormSection title="Cancellation">
                <AssetField label="Cancellation reason" name="reason" maxLength={255} disabled={pending}/>
            </AssetFormSection>}
            {error && <p role="alert" className="asset-ops-error">{error}</p>}
            <AssetFormActions action={action === 'post' ? 'Post procurement' : 'Cancel procurement'}
                onClose={() => { if (!pending) onClose(); }} pending={pending}/>
        </form>
    </AssetDialog>;
}

const commonAssetColumns = [['Asset ID', 'assetId'], ['Asset', 'assetName']];
const operationPages = {
    procurement: {
        kind: 'procurement', live: true, permission: 'register', title: 'Procurement Drafts', action: 'New Procurement Draft',
        dialog: ProcurementDialog, icon: FilePlus2, editDraft: true,
        columns: [['Reference', 'reference'], ['Purchase order', 'poNumber'], ['Vendor', 'vendor'], ['Asset model / item', 'assetName'],
            ['Purchase date', 'purchaseDate'], ['Quantity', 'quantity'],
            ['Total purchase cost', record => assetMoney(record.purchaseValue, record.currency)], ['Status', 'status']],
        details: [['Category', 'category'], ['Manufacturer', 'manufacturer'],
            ['Unit cost', record => record.unitCost == null ? '' : assetMoney(record.unitCost, record.currency)],
            ['Invoice number', 'invoiceNumber'], ['Invoice date', 'invoiceDate'],
            ['Tax amount', record => assetMoney(record.taxAmount, record.currency)], ['Notes', 'notes'], ['Created by', 'createdBy']],
        empty: 'No procurement drafts have been saved.',
    },
    assignments: {
        kind: 'assignments', live: true, title: 'Assignment History', action: 'Assign Asset', dialog: AssetAssignmentDialog, icon: UserPlus,
        columns: [...commonAssetColumns, ['Serial number', 'serialNumber'], ['Employee', record => employeeDisplay(record.employee, record.employeeId)],
            ['Department', 'department'], ['Assigned date', 'date'], ['Expected return', 'expectedReturnDate'], ['Status', 'status']],
        details: [['BUH', 'buh'], ['Division', 'division'], ['Assignment type', 'assignmentType'],
            ['Condition', 'condition'], ['Acknowledgement', 'acknowledgement'], ['Accessories', record => record.accessories?.join(', ')],
            ['Handover remarks', 'notes'], ['Assigned by', 'assignedBy']],
        empty: 'No assignments have been recorded.',
    },
    returns: {
        kind: 'returns', live: true, title: 'Asset Returns', action: 'Record Return', dialog: ReturnDialog, icon: PackageCheck,
        columns: [...commonAssetColumns, ['Returned by', 'employee'], ['Return date', 'date'], ['Condition', 'condition'], ['Outcome', 'status']],
        details: [['Received by', 'receivedBy'], ['Return status', 'returnStatus'], ['Accessories returned', record => record.accessories?.join(', ')],
            ['Missing accessories', record => record.missingAccessories?.join(', ')], ['Damage details', 'damage'], ['Inspection remarks', 'notes']],
        empty: 'No asset returns have been recorded.',
    },
    verification: {
        kind: 'stocktake', live: true, permission: 'verification', title: 'Stocktake Findings',
        action: 'Verify Asset', dialog: StocktakeDialog, icon: ClipboardCheck,
        columns: [...commonAssetColumns, ['Registered Location', 'location'], ['Observed Location', 'observedLocation'],
            ['Verification Date', 'date'], ['Physical Condition', 'condition'], ['Verification Result', 'status']],
        details: [['Stocktake', 'stocktakeCode'], ['Registered Serial Number', 'serialNumber'],
            ['Observed Serial Number', 'observedSerialNumber'], ['Verified By', 'verifiedBy'],
            ['Discrepancies', 'discrepancies'], ['Findings', 'notes']],
        empty: 'No physical verifications have been saved.',
    },
};

function readValue(record, field) {
    return typeof field === 'function' ? field(record) : record[field];
}

function OperationPanel({ config, data, actions, canEdit, canAddVendor = false }) {
    const [open, setOpen] = useState(null);
    const records = data.records[config.kind] ?? [];
    const Drawer = config.dialog;
    const Icon = config.icon;

    return <section className="asset-panel asset-operations-panel" aria-label={config.title}>
        <div className="asset-toolbar">
            <h2>{config.title}</h2>
            {canEdit && <button type="button" className="asset-button asset-button--primary" onClick={() => setOpen({ mode: 'add' })}>
                <Icon size={16} aria-hidden="true"/> {config.action}
            </button>}
        </div>
        {records.length ? <div className="asset-table-wrap">
            <table className="admin-records-table">
                <thead><tr>{config.columns.map(([label]) => <th key={label} scope="col">{label}</th>)}
                    <th scope="col">Actions</th>
                </tr></thead>
                <tbody>{records.map(record => <tr key={record.id}>
                    {config.columns.map(([label, field]) => {
                        const value = readValue(record, field);
                        return <td key={label}>{field === 'status' && value ? <span className="asset-badge" data-state={config.kind === 'stocktake' ? value : undefined}>{value}</span>
                            : value === '' || value == null ? '—' : value}
                        </td>;
                    })}
                    <td>
                        <ActionIconButton icon={Eye} label="View"
                            aria-label={'View ' + (record.assetName || record.employee || record.id)}
                            onClick={() => setOpen({ mode: 'view', record })}/>
                        {config.editDraft && canEdit && record.status === 'Draft' && record.editable !== false &&
                            <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + record.reference}
                                onClick={() => setOpen({ mode: 'edit', record })}/>}
                        {config.kind === 'procurement' && canEdit && record.status === 'Draft' && actions.decideProcurement && <>
                            {record.editable !== false && <button type="button" className="asset-button"
                                onClick={() => setOpen({ mode: 'post', record })}>Post</button>}
                            <button type="button" className="asset-button" onClick={() => setOpen({ mode: 'cancel', record })}>Cancel</button>
                        </>}
                    </td>
                </tr>)}</tbody>
            </table>
        </div> : <p className="asset-empty">{config.empty}</p>}
        {(open?.mode === 'post' || open?.mode === 'cancel') && <ProcurementDecisionDialog record={open.record} action={open.mode}
            actions={actions} onClose={() => setOpen(null)}/>}
        {open && !['view', 'post', 'cancel'].includes(open.mode) && <Drawer record={open.record} data={data} actions={actions}
            canAddVendor={canAddVendor} onClose={() => setOpen(null)}/>}
        {open?.mode === 'view' && <AssetDialog title={open.record.assetName ?? open.record.employee ?? config.title} preview={!config.live}
            onClose={() => setOpen(null)}>
            <AssetFacts entries={[...config.columns, ...config.details].map(([label, field]) => [label, readValue(open.record, field)])}/>
            {config.kind === 'procurement' && <ProcurementDocuments id={open.record.id} actions={actions}/>}
            <button className="asset-button" type="button" onClick={() => setOpen(null)}>Close</button>
        </AssetDialog>}
    </section>;
}

export function AssetOperations({ page, data, actions, canEdit, canAssign = false, canRegister = false, canAddVendor = false, role }) {
    if (page === 'clearance') return <div className="asset-operations">
        <EmployeeAssetClearance api={actions.clearanceApi}/>
    </div>;
    // Transfers are persisted and approved through the API (PRD §5.8); returns stay on the same page.
    if (page === 'transfers') {
        return <div className="asset-operations">
            <AssetApprovalWorkflow kind="transfers" data={data} actions={actions} role={role} canRequest={canAssign}/>
            <OperationPanel config={operationPages.returns} data={data} actions={actions} canEdit={canAssign}/>
        </div>;
    }
    const config = operationPages[page];
    if (!config) return null;
    const allowed = { register: canRegister, verification: Boolean(data.permissions?.verification) }[config.permission]
        ?? (config.live ? canAssign : canEdit);
    return <div className="asset-operations">
        <OperationPanel key={page} config={config} data={data} actions={actions} canEdit={allowed} canAddVendor={canAddVendor}/>
        {page === 'transfers' && <OperationPanel config={operationPages.returns} data={data} actions={actions} canEdit={canAssign}/>}
    </div>;
}
