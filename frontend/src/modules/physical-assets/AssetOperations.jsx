import { ClipboardCheck, Eye, FilePlus2, PackageCheck, Pencil, UserPlus } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { SearchableSelect } from '../../components/common/SearchableSelect.jsx';
import { suggestVendorCode, vendorCategories } from '../admin/vendors/vendorValues.js';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import {
    AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection,
    activeMasterNames, assetConditions, assetDate, assetMoney,
} from './AssetRecordDialogs.jsx';
import { assignmentTypes, returnOutcomes, storedValue } from './physicalAssetData.js';

import { AssetApprovalWorkflow } from './AssetApprovals.jsx';

export { AssetDetail, AssetForm } from './AssetRecordDialogs.jsx';

const missingOrganization = 'This employee has no active Department in the employee master. Update the employee record first.';

const assetChoices = assets => assets.map(asset => ({ id: asset.id, name: asset.id + ' · ' + asset.name }));
const assetIdentity = asset => ({ assetId: asset.id, assetName: asset.name, serialNumber: asset.serialNumber });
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

function EmployeeField({ employees, ...props }) {
    return <AssetField label="Employee" name="employeeId" choices={employees.map(employee => ({
        id: employee.id, name: employeeDisplay(employee.name, employee.id),
    }))} placeholder="Choose an employee" {...props}/>;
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
    const employees = data.employees.filter(employee => employee.active !== false && !employee.exitDate);
    const [employeeId, setEmployeeId] = useState('');
    const [assetId, setAssetId] = useState(preselected?.id ?? '');
    const employee = employees.find(item => String(item.id) === employeeId);
    const sampleAsset = assets.find(item => item.id === assetId)?.isSample;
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
            <EmployeeField employees={employees} required value={employeeId} onChange={event => setEmployeeId(event.target.value)}/>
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
        {sampleAsset && <p role="note" className="asset-test-note">This is fictional SAMPLE hardware, so it will be saved as a TEST
            assignment. It is not genuine custody and is excluded from exit clearance and official reports.</p>}
        <AccessoryFields options={data.masters.accessories.filter(item => item.status === 'Active')} name="accessories" legend="Accessories issued"/>
        {assets.length === 0 && <p role="status">No available assets can be assigned.</p>}
    </AssetOperationForm>;
}

const vendorLabel = vendor => vendor.name + (vendor.code ? ' — ' + vendor.code : '');
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const modelChoice = model => ({ id: model.id, name: [model.manufacturer, model.name].filter(Boolean).join(' ')
    + (model.modelNumber ? ' (' + model.modelNumber + ')' : '') + ' · ' + model.category });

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

function ProcurementDialog({ record, data, onClose, actions, canAddVendor = false }) {
    const [vendor, setVendor] = useState(() => record
        ? data.vendors.find(item => String(item.id) === record.vendorId) ?? { id: record.vendorId, name: record.vendor }
        : null);
    const [newVendor, setNewVendor] = useState(null);
    const [currency, setCurrency] = useState(record?.currency ?? 'INR');
    const [lines, setLines] = useState(() => (record?.lines.length ? record.lines : [{ quantity: 1 }])
        .map(line => ({ id: line.id, modelId: String(line.modelId ?? ''), quantity: String(line.quantity), unitCost: String(line.unitCost ?? '') })));
    const loadVendors = useVendorChoices(data.vendors);
    const modelById = useMemo(() => new Map(data.masters.models.map(model => [String(model.id), model])), [data.masters.models]);
    const models = useMemo(() => data.masters.models.filter(model => model.status === 'Active').map(modelChoice)
        .sort((a, b) => a.name.localeCompare(b.name)), [data.masters.models]);
    const currencies = record?.currency && !procurementCurrencies.includes(record.currency)
        ? [...procurementCurrencies, record.currency] : procurementCurrencies;
    const amounts = lines.map(procurementLineCents);
    const amountsValid = amounts.every(amount => amount != null);
    const total = amountsValid ? amounts.reduce((sum, amount) => sum + amount, 0n) : null;
    const totalValid = total != null && total <= maxProcurementCents;
    const currencyValid = currencies.includes(currency);

    function updateLine(index, key, value) {
        setLines(current => current.map((line, position) => position === index ? { ...line, [key]: value } : line));
    }

    async function submit(form) {
        if (newVendor !== null) throw new Error('Save or cancel the new vendor first.');
        if (!Number.isSafeInteger(Number(vendor?.id)) || Number(vendor.id) < 1) throw new Error('Choose a vendor.');
        if (!currencyValid) throw new Error('Choose a currency.');
        if (lines.some(line => modelById.get(line.modelId)?.status !== 'Active')) throw new Error('Choose an active asset model for each line.');
        if (!amountsValid) throw new Error('Enter a whole quantity from 1 to 100,000 and a unit cost with up to two decimals.');
        if (!totalValid) throw new Error('The purchase total is too large.');
        await actions.saveProcurement({
            vendorId: vendor.id, poNumber: String(form.get('poNumber')).trim(), purchaseDate: form.get('purchaseDate'), currency,
            lines: lines.map(line => ({ ...(line.id != null && { id: line.id }), modelId: line.modelId,
                quantity: Number(line.quantity), unitCost: line.unitCost.trim() })),
        }, record?.id);
    }

    return <AssetOperationForm title={record ? 'Edit Procurement Draft' : 'New Procurement Draft'} action="Save Draft"
        onClose={onClose} onSubmit={submit} disabled={newVendor !== null}>
        <AssetFormSection title="Purchase details">
            <SearchableSelect label="Vendor" placeholder="Search active vendors" load={loadVendors} selected={vendor}
                onChange={setVendor} optionLabel={vendorLabel} required emptyMessage="No matching active vendor."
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
        <AssetFacts entries={[['Total purchase cost', totalValid && currencyValid ? assetMoney(procurementAmount(total), currency)
            : total != null && !totalValid ? 'Purchase total is too large' : 'Enter quantity, unit cost and currency']]}/>
        {!canAddVendor && <p className="asset-ops-hint">Only administrators can add vendors. Ask one to add a missing vendor.</p>}
        <p className="asset-ops-hint">Invoice, tax and supporting evidence are recorded during purchase verification.</p>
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
        {asset?.assignmentIsTest && <p role="note" className="asset-test-note">This is a TEST return. It is excluded from employee exit clearance.</p>}
        {!assigned.length && <p role="status">No assets are currently assigned.</p>}
    </AssetOperationForm>;
}

function belongsToEmployee(record, employee) {
    return record.employeeId ? record.employeeId === employee.id : record.employee === employee.name;
}

function CheckoutList({ returns, assets }) {
    return <section className="asset-ops-group">
        <h3>Return checklist</h3>
        <div className="asset-table-wrap">
            <table className="admin-records-table">
                <thead><tr><th>Asset</th><th>Serial number</th><th>Return status</th></tr></thead>
                <tbody>
                    {assets.map(asset => <tr key={asset.id}><td>{asset.id} · {asset.name}</td><td>{asset.serialNumber}</td><td>Outstanding</td></tr>)}
                    {returns.map(record => <tr key={record.id}>
                        <td>{record.assetId} · {record.assetName}</td><td>{record.serialNumber}</td>
                        <td>{record.missingAccessories?.length ? 'Returned with missing items' : 'Returned'}{record.damage ? ' · Damage recorded' : ''}</td>
                    </tr>)}
                    {assets.length + returns.length === 0 && <tr><td colSpan={3}>No assigned assets or recorded returns.</td></tr>}
                </tbody>
            </table>
        </div>
    </section>;
}

function ClearanceDialog({ data, onClose, actions }) {
    const [employeeId, setEmployeeId] = useState('');
    const employee = data.employees.find(person => String(person.id) === employeeId);
    // TEST assignments of sample hardware never count as custody to clear on exit.
    const assets = employee ? data.assets.filter(asset => asset.status === 'Assigned' && !asset.assignmentIsTest && !asset.isSample
        && belongsToEmployee(asset, employee)) : [];
    const returns = employee ? (data.records.returns ?? []).filter(record => !record.isTest && belongsToEmployee(record, employee)) : [];

    function submit(form) {
        if (!employee) throw new Error('Choose an employee to review their assigned assets.');
        const reviewItems = returns.filter(record => record.damage || record.missingAccessories?.length);
        const status = assets.length ? 'Pending return' : reviewItems.length ? 'Exceptions to review' : 'Ready for review';
        const prior = (data.records.clearance ?? []).find(record => record.employeeId === employee.id);
        actions.saveRecord('clearance', { id: prior?.id, employee: employee.name, employeeId: employee.id, department: employee.department,
            date: form.get('date'), notes: String(form.get('notes')).trim(), outstanding: assets.length, status,
            items: assets.map(item => item.id + ' · ' + item.serialNumber).concat(reviewItems.map(item => item.assetId + ' · inspection exception')) });
    }

    return <AssetOperationForm preview title="Employee Exit Checklist" action="Save Checklist" onClose={onClose} onSubmit={submit}>
        <AssetFormSection title="Exit details">
            <EmployeeField employees={data.employees} required value={employeeId} onChange={event => setEmployeeId(event.target.value)}/>
            <AssetField label="Exit date" name="date" type="date" defaultValue={assetDate()} required/>
            <AssetField label="Notes" name="notes" as="textarea" maxLength={800}/>
        </AssetFormSection>
        {employee && <CheckoutList assets={assets} returns={returns}/>}
    </AssetOperationForm>;
}

function StocktakeDialog({ data, onClose, actions }) {
    const eligible = data.assets.filter(asset => asset.status !== 'Disposed');
    const [assetId, setAssetId] = useState('');
    const asset = eligible.find(item => item.id === assetId);

    function submit(form) {
        if (!asset) throw new Error('Choose an asset to verify.');
        const condition = form.get('condition');
        const observedLocation = form.get('observedLocation');
        const observedSerialNumber = String(form.get('observedSerialNumber')).trim();
        const status = observedSerialNumber.toLowerCase() === asset.serialNumber.toLowerCase() && observedLocation === asset.location
            && condition === 'Confirmed present' ? 'Matched' : 'Discrepancy';
        actions.saveRecord('stocktake', { ...assetIdentity(asset), location: asset.location, observedLocation, observedSerialNumber,
            date: form.get('date'), condition, notes: String(form.get('notes')).trim(), status });
    }

    return <AssetOperationForm preview title="Verify Physical Asset" action="Record Finding" onClose={onClose} onSubmit={submit}
        disabled={!eligible.length}>
        <AssetFormSection title="Observation">
            <AssetField label="Asset" choices={assetChoices(eligible)} required value={assetId}
                onChange={event => setAssetId(event.target.value)}/>
            <AssetField label="Verification date" name="date" type="date" defaultValue={assetDate()} max={assetDate()} required/>
            <AssetField key={assetId + 'serial'} label="Observed serial number" name="observedSerialNumber" maxLength={100}
                defaultValue={asset?.serialNumber}/>
            <AssetField key={assetId + 'location'} label="Observed location" name="observedLocation"
                choices={activeMasterNames(data.masters.locations, asset?.location)} defaultValue={asset?.location}/>
            <AssetField label="Observed condition" name="condition" choices={['Confirmed present', 'Damage noted', 'Not found']}
                defaultValue="Confirmed present" required/>
            <AssetField label="Findings" name="notes" as="textarea" maxLength={800}/>
        </AssetFormSection>
        {asset && <AssetFacts entries={[['Expected serial number', asset.serialNumber], ['Expected location', asset.location]]}/>}
    </AssetOperationForm>;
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
            ['Unit cost', record => record.unitCost == null ? '' : assetMoney(record.unitCost, record.currency)], ['Created by', 'createdBy']],
        empty: 'No procurement drafts have been saved.',
    },
    assignments: {
        kind: 'assignments', live: true, title: 'Assignment History', action: 'Assign Asset', dialog: AssetAssignmentDialog, icon: UserPlus,
        columns: [...commonAssetColumns, ['Serial number', 'serialNumber'], ['Employee', record => employeeDisplay(record.employee, record.employeeId)],
            ['Department', 'department'], ['Assigned date', 'date'], ['Expected return', 'expectedReturnDate'], ['Status', 'status'],
            ['Custody', 'custody']],
        details: [['BUH', 'buh'], ['Division', 'division'], ['Assignment type', 'assignmentType'],
            ['Condition', 'condition'], ['Acknowledgement', 'acknowledgement'], ['Accessories', record => record.accessories?.join(', ')],
            ['Handover remarks', 'notes'], ['Assigned by', 'assignedBy']],
        empty: 'No assignments have been recorded.',
    },
    returns: {
        kind: 'returns', live: true, title: 'Asset Returns', action: 'Record Return', dialog: ReturnDialog, icon: PackageCheck,
        columns: [...commonAssetColumns, ['Returned by', 'employee'], ['Return date', 'date'], ['Condition', 'condition'], ['Outcome', 'status'], ['Custody', 'custody']],
        details: [['Received by', 'receivedBy'], ['Return status', 'returnStatus'], ['Accessories returned', record => record.accessories?.join(', ')],
            ['Missing accessories', record => record.missingAccessories?.join(', ')], ['Damage details', 'damage'], ['Inspection remarks', 'notes']],
        empty: 'No asset returns have been recorded.',
    },
    clearance: {
        kind: 'clearance', title: 'Employee Exit Checklists', action: 'Create Exit Checklist', dialog: ClearanceDialog, icon: ClipboardCheck,
        columns: [['Employee', record => employeeDisplay(record.employee, record.employeeId)], ['Department', 'department'],
            ['Exit date', 'date'], ['Outstanding assets', 'outstanding'], ['Status', 'status']],
        details: [['Checklist', record => record.items?.join('; ')], ['Notes', 'notes']],
        empty: 'No exit checklists in this session.',
    },
    verification: {
        kind: 'stocktake', title: 'Stocktake Findings', action: 'Verify Asset', dialog: StocktakeDialog, icon: ClipboardCheck,
        columns: [...commonAssetColumns, ['Expected location', 'location'], ['Observed location', 'observedLocation'], ['Date', 'date'],
            ['Condition', 'condition'], ['Result', 'status']],
        details: [['Expected serial number', 'serialNumber'], ['Observed serial number', 'observedSerialNumber'], ['Findings', 'notes']],
        empty: 'No stocktake findings in this session.',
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
                        return <td key={label}>{field === 'status' && value ? <span className="asset-badge">{value}</span>
                            : value === '' || value == null ? '—' : value}</td>;
                    })}
                    <td>
                        <ActionIconButton icon={Eye} label="View"
                            aria-label={'View ' + (record.assetName || record.employee || record.id)}
                            onClick={() => setOpen({ mode: 'view', record })}/>
                        {config.editDraft && canEdit && record.status === 'Draft' && record.editable !== false &&
                            <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + record.reference}
                                onClick={() => setOpen({ mode: 'edit', record })}/>}
                    </td>
                </tr>)}</tbody>
            </table>
        </div> : <p className="asset-empty">{config.empty}</p>}
        {open && open.mode !== 'view' && <Drawer record={open.record} data={data} actions={actions}
            canAddVendor={canAddVendor} onClose={() => setOpen(null)}/>}
        {open?.mode === 'view' && <AssetDialog title={open.record.assetName ?? open.record.employee ?? config.title} preview={!config.live}
            onClose={() => setOpen(null)}>
            <AssetFacts entries={[...config.columns, ...config.details].map(([label, field]) => [label, readValue(open.record, field)])}/>
            <button className="asset-button" type="button" onClick={() => setOpen(null)}>Close</button>
        </AssetDialog>}
    </section>;
}

export function AssetOperations({ page, data, actions, canEdit, canAssign = false, canRegister = false, canAddVendor = false, role }) {
    // Transfers are persisted and approved through the API (PRD §5.8); returns stay on the same page.
    if (page === 'transfers') {
        return <div className="asset-operations">
            <AssetApprovalWorkflow kind="transfers" data={data} actions={actions} role={role} canRequest={canAssign}/>
            <OperationPanel config={operationPages.returns} data={data} actions={actions} canEdit={canAssign}/>
        </div>;
    }
    const config = operationPages[page];
    if (!config) return null;
    const allowed = config.permission === 'register' ? canRegister : config.live ? canAssign : canEdit;
    return <div className="asset-operations">
        <OperationPanel key={page} config={config} data={data} actions={actions} canEdit={allowed} canAddVendor={canAddVendor}/>
        {page === 'transfers' && <OperationPanel config={operationPages.returns} data={data} actions={actions} canEdit={canAssign}/>}
    </div>;
}
