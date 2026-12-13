import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSyncExternalStore } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { AssetAssignmentDialog, AssetForm, AssetOperations } from '../src/modules/physical-assets/AssetOperations.jsx';
import { createPhysicalAssetStore } from '../src/modules/physical-assets/physicalAssetService.js';
import { PhysicalAssetProvider } from '../src/modules/physical-assets/PhysicalAssetStore.jsx';
import { PhysicalAssetWorkspace } from '../src/modules/physical-assets/PhysicalAssetWorkspace.jsx';
import { createFakePhysicalAssetApi, fixtureMasters } from './physical-asset-api.fixture.js';
import { fixtureAssetData } from './physical-asset.fixture.js';
import { assetReports } from '../src/modules/physical-assets/AssetReportingData.js';

const laptop = { name: 'Fixture Laptop', categoryId: 1, manufacturerId: 2, modelId: 3, serialNumber: 'FX-SN-001', locationId: 4,
    currency: 'INR', purchaseCost: '1000', status: 'available', condition: 'good' };

async function apiStore(seedAssets = []) {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    for (const asset of seedAssets) await api.createAsset(asset);
    const store = createPhysicalAssetStore({ api });
    await store.actions.load();
    return { api, store };
}

function Live({ store, render: view }) {
    return view(useSyncExternalStore(store.subscribe, store.getSnapshot));
}

function openPage(store, page) {
    return render(<Live store={store} render={data =>
        <AssetOperations page={page} data={data} actions={store.actions} canEdit canAssign/>}/>);
}

it('registers through the API, keeps the form when the serial is already registered and uses the generated Asset ID', async () => {
    const user = userEvent.setup();
    const { api, store } = await apiStore([laptop]);
    let closed = false;
    render(<AssetForm data={store.getSnapshot()} onClose={() => {}}
        onSave={async values => { await store.actions.saveAsset(values); closed = true; }}/>);
    const form = within(screen.getByRole('dialog', { name: 'Register Asset' }));
    expect(form.queryByLabelText(/Current assigned employee/i)).not.toBeInTheDocument();
    const model = form.getByLabelText('Model', { exact: true });
    expect(model).toBeDisabled();
    await user.type(form.getByLabelText('Asset name'), 'Second Fixture Laptop');
    await user.selectOptions(form.getByLabelText('Category', { exact: true }), 'Laptop');
    await user.selectOptions(form.getByLabelText('Manufacturer', { exact: true }), 'Northstar Fixture');
    await user.selectOptions(model, 'Fieldbook 14');
    const serial = form.getByLabelText('Serial number');
    await user.type(serial, 'fx-sn-001');
    await user.selectOptions(form.getByLabelText('BUH', { exact: true }), 'Fixture BUH East');
    await user.selectOptions(form.getByLabelText('Division', { exact: true }), 'Fixture Platform');
    await user.selectOptions(form.getByLabelText('Department', { exact: true }), 'Fixture Engineering');
    expect(within(form.getByLabelText('Cost center', { exact: true })).getAllByRole('option').map(option => option.textContent))
        .toEqual(['No cost center', 'FX-CC-01 — Platform Costs']);
    await user.selectOptions(form.getByLabelText('Cost center', { exact: true }), 'FX-CC-01 — Platform Costs');
    await user.selectOptions(form.getByLabelText('Vendor', { exact: true }), 'Fixture Hardware Vendor');
    await user.selectOptions(form.getByLabelText('Custodian', { exact: true }), 'Fixture Analyst (FX001)');
    await user.selectOptions(form.getByLabelText('Location', { exact: true }), 'Fixture Store');
    await user.selectOptions(form.getByLabelText('Asset status', { exact: true }), 'In Stock');

    await user.click(form.getByRole('button', { name: 'Register Asset' }));
    expect(await form.findByRole('alert')).toHaveTextContent('This serial number is already registered to LTP-0001.');
    expect(store.getSnapshot().assets).toHaveLength(1);
    expect(form.getByLabelText('Asset name')).toHaveValue('Second Fixture Laptop');
    await user.clear(serial);
    await user.type(serial, 'FX-SN-002');
    await user.click(form.getByRole('button', { name: 'Register Asset' }));
    await waitFor(() => expect(closed).toBe(true));
    expect(api.calls.at(-1)).toEqual(['createAsset', expect.objectContaining({
        categoryId: '1', manufacturerId: '2', modelId: '3', departmentId: '21', costCenterId: '31', vendorId: '41', locationId: '4',
        custodianEmployeeId: '101',
        status: 'in_stock', condition: 'good', capitalizationStatus: 'pending', serialNumber: 'FX-SN-002',
    })]);
    expect(api.calls.at(-1)[1]).not.toHaveProperty('assignedEmployeeId');
    expect(api.state.assignments).toHaveLength(0);
    expect(store.getSnapshot().assets.find(asset => asset.serialNumber === 'FX-SN-002')).toMatchObject({
        id: 'LTP-0002', status: 'In Stock', model: 'Fieldbook 14', vendor: 'Fixture Hardware Vendor',
        custodian: 'Fixture Analyst', employee: '',
        buh: 'Fixture BUH East', division: 'Fixture Platform', department: 'Fixture Engineering', costCenter: 'FX-CC-01 — Platform Costs',
    });
});

it('assigns and returns through the API without touching ownership, and the history is still there after a reload', async () => {
    const user = userEvent.setup();
    // Owned by Fixture Engineering (BUH East) with Fixture Analyst as custodian; assigned to an employee of another department.
    const { api, store } = await apiStore([{ ...laptop, departmentId: 21, costCenterId: 31, custodianEmployeeId: 101 }]);
    const ownership = { buh: 'Fixture BUH East', division: 'Fixture Platform', department: 'Fixture Engineering',
        costCenter: 'FX-CC-01 — Platform Costs', custodian: 'Fixture Analyst' };
    const asset = store.getSnapshot().assets[0];
    const first = render(<AssetAssignmentDialog asset={asset} data={store.getSnapshot()} actions={store.actions} onClose={() => {}}/>);
    const assignment = within(screen.getByRole('dialog', { name: 'Assign Asset' }));
    await user.selectOptions(assignment.getByLabelText('Division', { exact: true }), '12');
    await user.selectOptions(assignment.getByLabelText('Department', { exact: true }), '22');
    await user.selectOptions(assignment.getByLabelText('Employee', { exact: true }), 'FX002');
    await user.click(assignment.getByRole('checkbox', { name: 'Charger' }));
    await user.click(assignment.getByRole('checkbox', { name: 'Laptop bag' }));
    await user.click(assignment.getByRole('checkbox', { name: 'Employee acknowledged receipt' }));
    await user.click(assignment.getByRole('button', { name: 'Assign Asset' }));
    await waitFor(() => expect(store.getSnapshot().assets[0].status).toBe('Assigned'));
    expect(api.calls.at(-1)).toEqual(['assignAsset', asset.recordId, expect.objectContaining({
        employeeId: 102, assignmentType: 'permanent', condition: 'good', acknowledged: true, accessoryIds: [5, 6] })]);
    expect(store.getSnapshot().assets[0]).toMatchObject({ employee: 'Fixture Engineer', employeeId: 'FX002', ...ownership,
        employeeBuh: 'Fixture BUH West', employeeDivision: 'Fixture Operations', employeeDepartment: 'Fixture Support' });
    // The employee's organization at the time of assignment is kept on the assignment record instead.
    expect(store.getSnapshot().records.assignments[0]).toMatchObject({ employee: 'Fixture Engineer',
        buh: 'Fixture BUH West', division: 'Fixture Operations', department: 'Fixture Support' });
    first.unmount();

    const returns = openPage(store, 'transfers');
    await user.click(screen.getByRole('button', { name: 'Record Return' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Record Asset Return' }));
    expect(dialog.queryByText('PREVIEW')).toBeNull();
    await user.selectOptions(dialog.getByLabelText('Asset', { exact: true }), asset.id);
    expect(dialog.getByRole('textbox', { name: 'Employee', exact: true })).toHaveValue('Fixture Engineer');
    expect(dialog.getByRole('textbox', { name: 'Employee', exact: true })).toHaveAttribute('readonly');
    expect(dialog.getByRole('textbox', { name: 'Received By', exact: true })).toHaveValue('Fixture Account');
    expect(dialog.getByRole('textbox', { name: 'Received By', exact: true })).toHaveAttribute('readonly');
    expect(dialog.getByRole('textbox', { name: 'Damage details', exact: true })).not.toBeRequired();
    const issued = within(dialog.getByRole('group', { name: 'Issued accessories', exact: true }));
    await user.selectOptions(issued.getByRole('combobox', { name: 'Charger', exact: true }), 'Returned');
    await user.selectOptions(issued.getByRole('combobox', { name: 'Laptop bag', exact: true }), 'Missing');
    await user.selectOptions(dialog.getByLabelText('Outcome', { exact: true }), 'Under Repair');
    await user.click(dialog.getByRole('button', { name: 'Record Return' }));
    await waitFor(() => expect(store.getSnapshot().assets[0].status).toBe('Under Repair'));
    expect(api.calls.at(-1)).toEqual(['returnAsset', asset.recordId, {
        assignmentId: api.state.assignments[0].id, returnDate: expect.any(String), condition: 'good', outcome: 'under_repair',
        damageDetails: null, inspectionRemarks: null,
        returnedItems: api.state.items.map(item => ({ assignmentItemId: item.id, quantityReturned: item.name === 'Charger' ? 1 : 0 })),
    }]);
    expect(store.getSnapshot().assets[0]).toMatchObject({ employee: '', employeeDepartment: '', ...ownership });
    expect(store.getSnapshot().records.returns[0]).toMatchObject({ accessories: ['Charger'], missingAccessories: ['Laptop bag'],
        returnStatus: 'Partial', receivedBy: 'Fixture Account' });
    returns.unmount();

    // A new store on the same API stands in for a browser refresh.
    const reloaded = createPhysicalAssetStore({ api });
    await reloaded.actions.load();
    openPage(reloaded, 'assignments');
    expect(screen.getByRole('row', { name: new RegExp(asset.id + '.*Fixture Engineer.*Returned') })).toBeVisible();
    expect(reloaded.getSnapshot().assets[0]).toMatchObject({ id: 'LTP-0001', status: 'Under Repair', employee: '', ...ownership });
});

it('lists employees by division and department only, and shows the server message for a second assignment', async () => {
    const user = userEvent.setup();
    const { api, store } = await apiStore([laptop]);
    const asset = store.getSnapshot().assets[0];
    render(<AssetAssignmentDialog asset={asset} data={store.getSnapshot()} actions={store.actions} onClose={() => {}}/>);
    const dialog = within(screen.getByRole('dialog', { name: 'Assign Asset' }));
    const options = label => within(dialog.getByLabelText(label, { exact: true })).getAllByRole('option').map(option => option.textContent);
    const employee = dialog.getByLabelText('Employee', { exact: true });
    // No full employee list: Department and Employee wait for the previous choice; the employee without a department is never offered.
    expect(options('Division')).toEqual(['Choose a division', 'Fixture Operations', 'Fixture Platform']);
    expect(dialog.getByLabelText('Department', { exact: true })).toBeDisabled();
    expect(employee).toBeDisabled();
    expect(options('Employee')).toEqual(['Choose a department first']);
    await user.selectOptions(dialog.getByLabelText('Division', { exact: true }), '11');
    expect(options('Department')).toEqual(['Choose a department', 'Fixture Engineering']);
    await user.selectOptions(dialog.getByLabelText('Department', { exact: true }), '21');
    expect(options('Employee')).toEqual(['Choose an employee', 'Fixture Analyst']);
    await user.selectOptions(dialog.getByLabelText('Division', { exact: true }), '12');
    expect(employee).toBeDisabled();
    await user.selectOptions(dialog.getByLabelText('Department', { exact: true }), '22');
    expect(options('Employee')).toEqual(['Choose an employee', 'Fixture Engineer']);
    expect(api.calls.some(([name]) => name === 'assignAsset')).toBe(false);

    // Another user assigned the asset after this dialog opened: the API refuses the second assignment.
    await api.assignAsset(asset.recordId, { employeeId: 101, assignedDate: '2026-12-01' });
    await user.selectOptions(employee, 'FX002');
    await user.click(dialog.getByRole('button', { name: 'Assign Asset' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('already assigned to an employee');
    expect(api.state.assignments.filter(item => item.status === 'active')).toHaveLength(1);
});

it('keeps ownership editable on an assigned asset but locks its location', async () => {
    const user = userEvent.setup();
    const { api, store } = await apiStore([laptop]);
    await store.actions.assignAsset(store.getSnapshot().assets[0].recordId, { employeeId: 101, assignedDate: '2026-12-01' });
    const asset = store.getSnapshot().assets[0];
    let saved = false;
    render(<AssetForm asset={asset} data={store.getSnapshot()} onClose={() => {}}
        onSave={async values => { await store.actions.saveAsset(values, asset.recordId); saved = true; }}/>);
    const form = within(screen.getByRole('dialog', { name: 'Edit Asset' }));
    expect(form.getByLabelText('Location', { exact: true })).toBeDisabled();
    expect(form.getByLabelText('BUH', { exact: true })).toBeEnabled();
    await user.selectOptions(form.getByLabelText('BUH', { exact: true }), 'Fixture BUH West');
    await user.selectOptions(form.getByLabelText('Division', { exact: true }), 'Fixture Operations');
    await user.selectOptions(form.getByLabelText('Department', { exact: true }), 'Fixture Support');
    await user.type(form.getByLabelText('Notes'), 'Checked');
    await user.click(form.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toBe(true));
    expect(api.calls.at(-1)).toEqual(['updateAsset', asset.recordId, expect.objectContaining({
        departmentId: '22', locationId: '4', notes: 'Checked' })]);
    expect(api.calls.at(-1)[2]).not.toHaveProperty('status');
    expect(store.getSnapshot().assets[0]).toMatchObject({ status: 'Assigned', employee: 'Fixture Analyst',
        buh: 'Fixture BUH West', division: 'Fixture Operations', department: 'Fixture Support' });
});

// Transfers are persisted and approved through the API: see physical-asset-approvals.test.jsx.
it('shows persisted physical verifications without edit actions when the grant is absent', async () => {
    const user = userEvent.setup();
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const asset = await api.createAsset(laptop);
    await api.createVerification({
        assetId: asset.id, verificationDate: '2026-12-08', result: 'missing',
        observedSerialNumber: null, observedLocationId: null, physicalCondition: null,
        findings: 'Fixture verification found no asset.', requestKey: '00000000-0000-4000-8000-000000000001',
    });
    const readLookups = api.lookups;
    api.lookups = async () => {
        const lookups = await readLookups();
        return { ...lookups, actions: { ...lookups.actions, verification: false } };
    };
    render(<MemoryRouter><PhysicalAssetProvider api={api} enabled>
        <PhysicalAssetWorkspace page="verification" role="it_manager"/>
    </PhysicalAssetProvider></MemoryRouter>);

    const saved = await screen.findByRole('row', { name: /Fixture Laptop.*Missing/u });
    expect(screen.queryByText('PREVIEW', { exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verify Asset', exact: true })).toBeNull();
    await user.click(within(saved).getByRole('button', { name: 'View Fixture Laptop', exact: true }));
    const view = within(screen.getByRole('dialog'));
    expect(view.getByText('Fixture verification found no asset.', { exact: true })).toBeVisible();
    expect(view.getByText('Fixture Account', { exact: true })).toBeVisible();
    expect(api.state.assets[0]).toMatchObject({ status: 'available', locationId: 4, serialNumber: 'FX-SN-001' });
});

it('finalizes persisted physical clearance when there is no custody to return', async () => {
    const user = userEvent.setup();
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const store = createPhysicalAssetStore({ api });
    await store.actions.load();
    openPage(store, 'clearance');
    await user.click(await screen.findByRole('button', { name: 'Create Exit Checklist', exact: true }));
    let checklist = within(screen.getByRole('dialog', { name: 'Employee Exit Checklist', exact: true }));
    await user.selectOptions(await checklist.findByRole('combobox', { name: 'Employee', exact: true }), '101');
    expect(await checklist.findByText('No physical returns require clearance.')).toBeVisible();
    await user.click(checklist.getByRole('button', { name: 'Save Checklist', exact: true }));
    checklist = within(screen.getByRole('dialog', { name: 'Employee Exit Checklist', exact: true }));
    const finalize = await checklist.findByRole('button', { name: 'Finalize Clearance', exact: true });
    expect(finalize).toBeEnabled();
    expect(checklist.queryByRole('button', { name: 'Authorize exception', exact: true })).toBeNull();
    await user.click(finalize);
    const saved = await api.getClearance(1);
    expect(saved).toMatchObject({ employeeId: 101, outstandingCount: 0, status: 'cleared', items: [] });
    expect(checklist.getByText('Status', { exact: true }).nextElementSibling).toHaveTextContent('Cleared');
    expect(checklist.queryByRole('button', { name: 'Edit checklist', exact: true })).toBeNull();
});

it('keeps internal test custody while displaying all authorized assignments and allocation rows', async () => {
    const user = userEvent.setup();
    const { api, store } = await apiStore([
        { ...laptop, serialNumber: 'DEMO-2026-SN-0001', notes: '[SAMPLE DATA] SAMPLE / NOT REAL COMPANY ASSET.' },
        { ...laptop, serialNumber: 'REAL-1', name: 'Official Laptop' },
    ]);
    const [sample, real] = store.getSnapshot().assets;
    const first = render(<AssetAssignmentDialog asset={sample} data={store.getSnapshot()} actions={store.actions} onClose={() => {}}/>);
    const dialog = within(screen.getByRole('dialog', { name: 'Assign Asset' }));
    expect(dialog.queryByText(/TEST assignment/u)).toBeNull();
    await user.selectOptions(dialog.getByLabelText('Division', { exact: true }), '12');
    await user.selectOptions(dialog.getByLabelText('Department', { exact: true }), '22');
    await user.selectOptions(dialog.getByLabelText('Employee', { exact: true }), 'FX002');
    await user.click(dialog.getByRole('button', { name: 'Assign Asset' }));
    await waitFor(() => expect(store.getSnapshot().assets[0].status).toBe('Assigned'));
    first.unmount();
    await store.actions.assignAsset(real.recordId, { employeeId: 101, assignedDate: '2026-12-01' });

    const snapshot = store.getSnapshot();
    expect(snapshot.assets[0]).toMatchObject({ employee: 'Fixture Engineer', assignmentIsTest: true, department: '' });
    expect(snapshot.assets[1]).toMatchObject({ employee: 'Fixture Analyst', assignmentIsTest: false });
    expect(snapshot.records.assignments.map(row => [row.assetId, row.isTest]))
        .toEqual(expect.arrayContaining([[sample.id, true], [real.id, false]]));

    const page = openPage(store, 'assignments');
    const history = screen.getByRole('row', { name: new RegExp(sample.id + '.*Fixture Engineer') });
    expect(history).toBeVisible();
    expect(within(history).queryByText(/TEST assignment|not genuine custody/u)).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Custody', exact: true })).toBeNull();
    page.unmount();

    // Employee organization still comes from the assigned employee.
    const allocation = assetReports.find(report => report.id === 'allocation');
    const rows = allocation.rows(snapshot.assets, snapshot.records, { now: '2026-12-03' });
    expect(rows.map(row => [row.id, row.employee, row.department])).toEqual([
        [sample.id, 'Fixture Engineer', 'Fixture Support'], [real.id, 'Fixture Analyst', 'Fixture Engineering'],
    ]);
    expect(api.state.assignments.find(row => row.assetId === sample.recordId).isTest).toBe(true);
});
