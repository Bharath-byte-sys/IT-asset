import { ClipboardCheck, Eye, FilePlus2, PackageCheck, Repeat2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import {
    AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection, AssetOwnershipFields,
    activeMasterNames, assetConditions, assetDate, assetMoney,
} from './AssetRecordDialogs.jsx';
import { assignmentTypes, returnOutcomes, storedValue } from './physicalAssetData.js';

export { AssetDetail, AssetForm } from './AssetRecordDialogs.jsx';

const openTransferStatuses = ['Available', 'Assigned', 'Under Inspection'];
const blankOwnership = { buh: '', division: '', department: '' };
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

function ProcurementDialog({ onClose, actions }) {
    function submit(form) {
        const fields = Object.fromEntries(form);
        const quantity = Number(fields.quantity);
        const unitCost = Number(fields.unitCost);
        const tax = Number(fields.tax);
        if (!fields.vendor.trim() || !fields.assetName.trim() || !fields.poNumber.trim()) {
            throw new Error('Enter a vendor, purchase order number and item.');
        }
        const purchaseValue = Math.round((quantity * unitCost + tax) * 100) / 100;
        actions.saveRecord('procurement', { ...fields, quantity, unitCost, tax, purchaseValue, status: 'Draft',
            vendor: fields.vendor.trim(), assetName: fields.assetName.trim(), poNumber: fields.poNumber.trim() });
    }

    return <AssetOperationForm preview title="New Procurement Draft" action="Save Draft" onClose={onClose} onSubmit={submit}>
        <AssetFormSection title="Purchase details">
            <AssetField label="Vendor" name="vendor" required maxLength={150}/>
            <AssetField label="Purchase order number" name="poNumber" required maxLength={100}/>
            <AssetField label="Invoice number" name="invoiceNumber" maxLength={100}/>
            <AssetField label="Purchase date" name="purchaseDate" type="date" defaultValue={assetDate()} required/>
            <AssetField label="Currency" name="currency" choices={['INR', 'USD', 'EUR', 'GBP']} defaultValue="INR" required/>
            <AssetField label="Item" name="assetName" required maxLength={150}/>
            <AssetField label="Quantity" name="quantity" type="number" defaultValue={1} min={1} step={1} required/>
            <AssetField label="Unit cost" name="unitCost" type="number" min={0} step="0.01" required/>
            <AssetField label="Tax total" name="tax" type="number" min={0} step="0.01" defaultValue={0}/>
            <AssetField label="Notes" name="notes" as="textarea" maxLength={800}/>
        </AssetFormSection>
        <p>Procurement drafts are a preview of a later milestone. They stay in this browser session.</p>
    </AssetOperationForm>;
}

function TransferDialog({ data, actions, onClose }) {
    const eligible = data.assets.filter(asset => openTransferStatuses.includes(asset.status));
    const [assetId, setAssetId] = useState('');
    const [ownership, setOwnership] = useState(blankOwnership);
    const [employeeId, setEmployeeId] = useState('');
    const current = eligible.find(asset => asset.id === assetId);
    const employees = data.employees.filter(employee => employee.active !== false && !employee.exitDate);

    function selectAsset(id) {
        const asset = eligible.find(item => item.id === id);
        setAssetId(id);
        setOwnership(asset ? { buh: asset.buh, division: asset.division, department: asset.department } : blankOwnership);
        setEmployeeId('');
    }

    function selectEmployee(id) {
        setEmployeeId(id);
        const employee = employees.find(item => String(item.id) === id);
        if (employee?.department) setOwnership({ buh: employee.buh, division: employee.division, department: employee.department });
    }

    function submit(form) {
        if (!current) throw new Error('Choose an eligible asset.');
        const employee = employees.find(item => String(item.id) === employeeId);
        const newLocation = form.get('location');
        const reason = String(form.get('reason')).trim();
        if (!reason) throw new Error('Enter a transfer reason.');
        if (employee && !employee.department) throw new Error(missingOrganization);
        if (employee?.department && (ownership.department !== employee.department || ownership.division !== employee.division
            || ownership.buh !== employee.buh)) throw new Error('Choose the receiving employee’s organization.');
        const newEmployee = employee?.name ?? current.employee;
        if (newEmployee === current.employee && newLocation === current.location && ownership.department === current.department
            && ownership.division === current.division && ownership.buh === current.buh) {
            throw new Error('Choose a destination different from current custody or location.');
        }
        actions.saveRecord('transfers', { ...assetIdentity(current), previousEmployee: current.employee, newEmployee,
            previousDepartment: current.department, newDepartment: ownership.department, previousDivision: current.division,
            newDivision: ownership.division, previousBuh: current.buh, newBuh: ownership.buh, previousLocation: current.location,
            newLocation, date: form.get('date'), reason, status: 'Pending review' });
    }

    return <AssetOperationForm preview title="Request Asset Transfer" action="Save Request" onClose={onClose}
        onSubmit={submit} disabled={!eligible.length}>
        <AssetFormSection title="Asset and destination">
            <AssetField label="Asset" name="assetId" choices={assetChoices(eligible)} value={assetId}
                onChange={event => selectAsset(event.target.value)} required/>
            <EmployeeField label="Receiving employee" employees={employees} value={employeeId}
                onChange={event => selectEmployee(event.target.value)} placeholder="Keep current employee"/>
            <AssetOwnershipFields organization={data.organization} value={ownership} onChange={setOwnership}/>
            <AssetField key={assetId} label="Destination location" name="location" choices={activeMasterNames(data.masters.locations, current?.location)}
                defaultValue={current?.location} required/>
            <AssetField label="Transfer date" name="date" type="date" defaultValue={assetDate()} required/>
            <AssetField label="Transfer reason" name="reason" as="textarea" maxLength={800} required/>
        </AssetFormSection>
        {current && <AssetFacts entries={[['Current employee', current.employee], ['Current department', current.department],
            ['Current division', current.division], ['Current BUH', current.buh], ['Current location', current.location]]}/>}
        <p>Requests stay pending in this preview. Current custody changes after an approved transfer.</p>
    </AssetOperationForm>;
}

function ReturnDialog({ data, actions, onClose }) {
    const assigned = data.assets.filter(asset => asset.status === 'Assigned' && asset.assignmentId);
    const [assetId, setAssetId] = useState('');
    const asset = assigned.find(item => item.id === assetId);
    const assignment = (data.records.assignments ?? []).find(record => record.id === asset?.assignmentId);
    const accessories = assignment?.items ?? [];

    async function submit(form) {
        const date = form.get('date');
        const condition = form.get('condition');
        const outcome = form.get('outcome');
        if (!asset) throw new Error('Choose a currently assigned asset.');
        if (asset.assignedDate && date < asset.assignedDate) throw new Error('Return date cannot precede assignment.');
        if (condition === 'Damaged' && outcome === 'Available') throw new Error('Choose an inspection, repair or retirement outcome for a damaged asset.');
        // Unchecked accessories are recorded as missing; the signed-in user is recorded as the receiver.
        await actions.returnAsset(asset.recordId, {
            returnDate: date, condition: storedValue(condition), outcome: storedValue(outcome),
            damageDetails: String(form.get('damage')).trim() || null, inspectionRemarks: String(form.get('notes')).trim() || null,
            returnedItemIds: form.getAll('accessories').map(Number),
        });
    }

    return <AssetOperationForm title="Record Asset Return" action="Record Return" onClose={onClose} onSubmit={submit}
        disabled={!assigned.length}>
        <AssetFormSection title="Return inspection">
            <AssetField label="Asset" name="assetId" choices={assetChoices(assigned)} value={assetId}
                onChange={event => setAssetId(event.target.value)} required/>
            <AssetField label="Employee" value={asset?.employee ?? ''} readOnly/>
            <AssetField label="Return date" name="date" type="date" defaultValue={assetDate()} min={asset?.assignedDate || undefined}
                max={assetDate()} required/>
            <AssetField label="Physical condition" name="condition" choices={assetConditions} defaultValue="Good" required/>
            <AssetField label="Outcome" name="outcome" choices={returnOutcomes} defaultValue="Available" required/>
            <AssetField label="Damage details" name="damage" as="textarea" maxLength={1000}/>
            <AssetField label="Inspection remarks" name="notes" as="textarea" maxLength={1000}/>
        </AssetFormSection>
        <AccessoryFields key={assetId} options={accessories} name="accessories" legend="Accessories returned" defaultChecked/>
        {!!accessories.length && <p>Unchecked items will be marked missing.</p>}
        <p>You will be recorded as the person who received the asset.</p>
        {!assigned.length && <p role="status">No assets are currently assigned.</p>}
    </AssetOperationForm>;
}

function CheckoutList({ records, assets, employee }) {
    if (!employee) return null;
    const completed = records.filter(record => record.employeeId === employee.id || record.employee === employee.name);
    return <section className="asset-ops-group">
        <h3>Return checklist</h3>
        <div className="asset-table-wrap">
            <table className="admin-records-table">
                <thead><tr><th>Asset</th><th>Serial number</th><th>Return status</th></tr></thead>
                <tbody>
                    {assets.map(asset => <tr key={asset.id}><td>{asset.id} · {asset.name}</td><td>{asset.serialNumber}</td><td>Outstanding</td></tr>)}
                    {completed.map(record => <tr key={record.id}>
                        <td>{record.assetId} · {record.assetName}</td><td>{record.serialNumber}</td>
                        <td>{record.missingAccessories?.length ? 'Returned with missing items' : 'Returned'}{record.damage ? ' · Damage recorded' : ''}</td>
                    </tr>)}
                    {assets.length + completed.length === 0 && <tr><td colSpan={3}>No assigned assets or recorded returns.</td></tr>}
                </tbody>
            </table>
        </div>
    </section>;
}

function ClearanceDialog({ data, onClose, actions }) {
    const [employeeId, setEmployeeId] = useState('');
    const employee = data.employees.find(person => String(person.id) === employeeId);
    // TEST assignments of sample hardware never count as custody to clear on exit.
    const assets = employee ? data.assets.filter(asset => asset.status === 'Assigned' && !asset.assignmentIsTest && !asset.isSample &&
        (asset.employeeId === employee.id || asset.employee === employee.name)) : [];

    function submit(form) {
        if (!employee) throw new Error('Choose an employee to review their assigned assets.');
        const returns = (data.records.returns ?? []).filter(record => !record.isTest
            && (record.employeeId === employee.id || record.employee === employee.name));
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
        <CheckoutList assets={assets} records={data.records.returns ?? []} employee={employee}/>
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
        kind: 'procurement', title: 'Procurement Drafts', action: 'New Procurement Draft', dialog: ProcurementDialog, icon: FilePlus2,
        columns: [['Purchase order', 'poNumber'], ['Vendor', 'vendor'], ['Item', 'assetName'], ['Purchase date', 'purchaseDate'],
            ['Quantity', 'quantity'], ['Purchase value', record => assetMoney(record.purchaseValue, record.currency)], ['Status', 'status']],
        details: [['Invoice number', 'invoiceNumber'], ['Unit cost', record => assetMoney(record.unitCost, record.currency)], ['Notes', 'notes']],
        empty: 'No procurement drafts in this session.',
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
    transfers: {
        kind: 'transfers', title: 'Transfer Requests', action: 'Request Transfer', dialog: TransferDialog, icon: Repeat2,
        columns: [...commonAssetColumns, ['Previous employee', 'previousEmployee'], ['Receiving employee', 'newEmployee'],
            ['Previous location', 'previousLocation'], ['Destination location', 'newLocation'], ['Transfer date', 'date'], ['Status', 'status']],
        details: [['Previous department', 'previousDepartment'], ['Destination department', 'newDepartment'],
            ['Previous division', 'previousDivision'], ['Destination division', 'newDivision'], ['Previous BUH', 'previousBuh'],
            ['Destination BUH', 'newBuh'], ['Reason', 'reason']],
        empty: 'No transfer requests in this session.',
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

function OperationPanel({ config, data, actions, canEdit }) {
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
                    <td><ActionIconButton icon={Eye} label="View"
                        aria-label={'View ' + (record.assetName || record.employee || record.id)}
                        onClick={() => setOpen({ mode: 'view', record })}/></td>
                </tr>)}</tbody>
            </table>
        </div> : <p className="asset-empty">{config.empty}</p>}
        {open?.mode === 'add' && <Drawer data={data} actions={actions} onClose={() => setOpen(null)}/>}
        {open?.mode === 'view' && <AssetDialog title={open.record.assetName ?? open.record.employee ?? config.title} preview={!config.live}
            onClose={() => setOpen(null)}>
            <AssetFacts entries={[...config.columns, ...config.details].map(([label, field]) => [label, readValue(open.record, field)])}/>
            <button className="asset-button" type="button" onClick={() => setOpen(null)}>Close</button>
        </AssetDialog>}
    </section>;
}

export function AssetOperations({ page, data, actions, canEdit, canAssign = false }) {
    const config = operationPages[page];
    if (!config) return null;
    return <div className="asset-operations">
        <OperationPanel key={page} config={config} data={data} actions={actions} canEdit={config.live ? canAssign : canEdit}/>
        {page === 'transfers' && <OperationPanel config={operationPages.returns} data={data} actions={actions} canEdit={canAssign}/>}
    </div>;
}
