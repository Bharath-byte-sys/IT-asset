import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSyncExternalStore } from 'react';
import { expect, it } from 'vitest';
import { AssetManagement } from '../src/modules/physical-assets/AssetManagement.jsx';
import { createPhysicalAssetStore } from '../src/modules/physical-assets/physicalAssetService.js';
import { createFakePhysicalAssetApi, fixtureMasters } from './physical-asset-api.fixture.js';
import { fixtureAssetData } from './physical-asset.fixture.js';

function renderManagement(store, page) {
    function Workspace() {
        const data = useSyncExternalStore(store.subscribe, store.getSnapshot);
        return <AssetManagement page={page} data={data} actions={store.actions} canEdit/>;
    }
    render(<Workspace/>);
}

function setup(page, { currency, previousPreviewCurrency, alternateCurrency } = {}) {
    const sample = fixtureAssetData();
    // One test-only assignment to a fixture employee, so assigned-asset guards have a case to check.
    const [employee] = sample.employees;
    sample.assets[0] = { ...sample.assets[0], status: 'Assigned', employee: employee.name, employeeId: employee.id,
        buh: employee.buh, division: employee.division, department: employee.department };
    if (currency) sample.assets = sample.assets.map(asset => ({ ...asset, currency }));
    if (alternateCurrency) sample.assets[1] = { ...sample.assets[1], currency: alternateCurrency };
    if (previousPreviewCurrency) sample.records.depreciation = [{
        id: 'old-preview', assetId: sample.assets.find(asset => asset.status === 'Retired').id,
        currency: previousPreviewCurrency, netBookValue: 9999,
    }];
    const store = createPhysicalAssetStore({ initialData: sample });
    renderManagement(store, page);
    return { store, user: userEvent.setup() };
}

const editField = (dialog, label, value) => fireEvent.change(dialog.getByLabelText(label, { exact: true }), { target: { value } });

it('saves masters through the API, shows its duplicate error and sends master references as ids', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const store = createPhysicalAssetStore({ api });
    await store.actions.load();
    renderManagement(store, 'masters');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add Category' }));
    let dialog = within(screen.getByRole('dialog', { name: 'Add Category' }));
    const advanced = dialog.getByText('Advanced Settings', { exact: true });
    expect(advanced.closest('details')).not.toHaveAttribute('open');
    for (const field of ['Name', 'Code', 'Status']) expect(dialog.getByLabelText(field, { exact: true })).toBeVisible();
    expect(dialog.queryByLabelText(/^Asset ID prefix/)).not.toBeInTheDocument();
    expect(dialog.getByLabelText('Parent category')).not.toBeVisible();
    editField(dialog, 'Name', 'Media equipment');
    editField(dialog, 'Code', 'lap');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('That code or name is already in use.');

    editField(dialog, 'Code', 'media.equipment');
    await user.click(advanced);
    expect(dialog.queryByLabelText(/^Asset ID prefix/)).not.toBeInTheDocument();
    expect(dialog.getByLabelText('Capitalization applicable')).not.toBeChecked();
    expect(dialog.getByLabelText('Depreciation applicable')).not.toBeChecked();
    editField(dialog, 'Code', 'MEDIA');
    editField(dialog, 'Parent category', '1');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls.at(-1)).toEqual(['createMaster', 'categories', expect.objectContaining({
        code: 'MEDIA', name: 'Media equipment', parentId: '1', status: 'active',
        capitalizationApplicable: false, depreciationApplicable: false, defaultUsefulLifeMonths: null })]);
    expect(api.calls.at(-1)[2]).not.toHaveProperty('assetCodePrefix');
    expect(store.getSnapshot().masters.categories).toContainEqual(expect.objectContaining({
        name: 'Media equipment', code: 'MEDIA', parent: 'Laptop', status: 'Active' }));
    expect(api.state.categories.find(item => item.code === 'MEDIA')).toHaveProperty('assetCodePrefix', 'MEDIA');
    expect(screen.getByRole('status')).toHaveTextContent('Category saved.');

    await user.type(screen.getByRole('searchbox', { name: 'Search categories' }), 'LTP');
    expect(screen.getByRole('row', { name: /LAP Laptop Active/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View Laptop', exact: true }));
    dialog = within(screen.getByRole('dialog', { name: 'Laptop' }));
    expect(dialog.queryByText('Asset ID prefix', { exact: true })).not.toBeInTheDocument();
    expect(dialog.getByText('Subcategories')).toBeInTheDocument();
    expect(dialog.getByText('Media equipment')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Close', exact: true }));
    await user.click(screen.getByRole('button', { name: 'Edit Laptop', exact: true }));
    dialog = within(screen.getByRole('dialog', { name: 'Edit Category' }));
    await user.click(dialog.getByText('Advanced Settings', { exact: true }));
    expect(dialog.queryByRole('option', { name: 'Media equipment' })).toBeNull();
    expect(dialog.getByLabelText('Parent category', { exact: true })).toHaveValue('');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: 'Models' }));
    await user.click(screen.getByRole('button', { name: 'Edit Fieldbook 14' }));
    dialog = within(screen.getByRole('dialog', { name: 'Edit Model' }));
    expect(dialog.getByLabelText('Manufacturer', { exact: true })).toHaveValue('2');
    editField(dialog, 'Product lifecycle', 'End of sale');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(store.getSnapshot().masters.models[0].status).toBe('End of sale'));
    expect(api.calls.at(-1)).toEqual(['updateMaster', 'models', 3, expect.objectContaining({
        manufacturerId: '2', categoryId: '1', status: 'end_of_sale' })]);
});

it('preserves the stored prefix and advanced settings when editing a category code without a prefix field', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    Object.assign(api.state.categories[0], { assetCodePrefixLocked: true, description: 'Saved hardware policy' });
    const store = createPhysicalAssetStore({ api });
    await store.actions.load();
    renderManagement(store, 'masters');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Edit Laptop', exact: true }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Category' }));
    const advanced = dialog.getByText('Advanced Settings', { exact: true });
    expect(advanced.closest('details')).not.toHaveAttribute('open');
    editField(dialog, 'Code', 'LAPTOP');
    await user.click(advanced);
    expect(dialog.queryByLabelText(/^Asset ID prefix/)).not.toBeInTheDocument();
    expect(dialog.getByLabelText('Capitalization applicable')).toBeChecked();
    expect(dialog.getByLabelText('Depreciation applicable')).toBeChecked();
    expect(dialog.getByLabelText('Default useful life (months)')).toHaveValue(36);
    await user.click(advanced);
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls.at(-1)).toEqual(['updateMaster', 'categories', 1, expect.objectContaining({
        code: 'LAPTOP', capitalizationApplicable: true, depreciationApplicable: true,
        defaultUsefulLifeMonths: 36, description: 'Saved hardware policy', trackingRequired: true,
    })]);
    expect(api.calls.at(-1)[3]).not.toHaveProperty('assetCodePrefix');
    expect(api.state.categories[0]).toHaveProperty('assetCodePrefix', 'LTP');
    expect(screen.getByRole('row', { name: /LAPTOP Laptop Active/ })).toBeInTheDocument();
});

it('uses the selected category specification definitions and only saves changed model values', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    api.state.models[0].specifications = [
        { attributeId: 11, value: '16.00' },
        { attributeId: 12, value: 'false' },
        { attributeId: 13, value: 'Retained value' },
    ];
    const lookups = api.lookups;
    api.lookups = async () => {
        const data = await lookups();
        data.masters.specificationAttributes = [
            { id: 11, categoryId: 1, label: 'Memory', dataType: 'number', unit: 'GB', required: true, status: 'active' },
            { id: 12, categoryId: 1, label: 'Touchscreen', dataType: 'boolean', status: 'active' },
            { id: 13, categoryId: 1, label: 'Former specification', dataType: 'text', status: 'inactive' },
            { id: 14, categoryId: 2, label: 'Screen resolution', dataType: 'text', status: 'active' },
        ];
        return data;
    };
    const store = createPhysicalAssetStore({ api });
    await store.actions.load();
    renderManagement(store, 'masters');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Models' }));
    await user.click(screen.getByRole('button', { name: 'View Fieldbook 14' }));
    let dialog = within(screen.getByRole('dialog', { name: 'Fieldbook 14' }));
    expect(dialog.getByText('16.00')).toBeInTheDocument();
    expect(dialog.getByText('No', { exact: true })).toBeInTheDocument();
    expect(dialog.getByText('Retained value')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Close', exact: true }));

    await user.click(screen.getByRole('button', { name: 'Edit Fieldbook 14' }));
    dialog = within(screen.getByRole('dialog', { name: 'Edit Model' }));
    expect(dialog.getByLabelText('Former specification')).toBeDisabled();
    expect(dialog.queryByLabelText('Screen resolution')).toBeNull();
    expect(dialog.getByLabelText('Memory (GB)')).toHaveValue(16);
    editField(dialog, 'Touchscreen', 'true');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls.at(-1)).toEqual(['updateMaster', 'models', 3, expect.objectContaining({
        manufacturerId: '2', categoryId: '1', specifications: [{ attributeId: 12, value: 'true' }],
    })]);
});

it('tracks a repair as a preview without changing the registered asset', async () => {
    const { store, user } = setup('maintenance', { currency: 'USD' });
    const asset = store.getSnapshot().assets.find(item => item.status === 'Available');
    await user.click(screen.getByRole('button', { name: 'Add Maintenance Request' }));
    let dialog = within(screen.getByRole('dialog'));
    editField(dialog, 'Ticket number', 'REPAIR-TEST');
    editField(dialog, 'Asset', asset.id);
    editField(dialog, 'Issue description', 'Fictional power fault');
    editField(dialog, 'Repair cost (USD)', '125.50');
    editField(dialog, 'Status', 'In progress');
    await user.click(dialog.getByRole('button', { name: 'Save preview entry' }));
    expect(store.getSnapshot().assets.find(item => item.id === asset.id)).toEqual(asset);

    await user.click(screen.getByRole('button', { name: 'Edit REPAIR-TEST' }));
    dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Asset', { exact: true })).toBeDisabled();
    editField(dialog, 'Status', 'Resolved');
    await user.click(dialog.getByRole('button', { name: 'Save preview entry' }));
    expect(store.getSnapshot().assets.find(item => item.id === asset.id)).toEqual(asset);
    expect(store.getSnapshot().records.maintenance.find(item => item.ticketNumber === 'REPAIR-TEST')).toEqual(expect.objectContaining({
        currency: 'USD', cost: 125.5,
        statusHistory: [expect.objectContaining({ status: 'In progress' }), expect.objectContaining({ status: 'Resolved' })],
    }));
    expect(screen.getByText(/USD\s+125\.50/)).toBeInTheDocument();
});

it('calculates a straight-line depreciation preview without posting or changing an asset value', async () => {
    const { store, user } = setup('depreciation', { currency: 'EUR' });
    const asset = store.getSnapshot().assets[0];
    await user.click(screen.getByRole('button', { name: 'Add Depreciation Preview' }));
    const dialog = within(screen.getByRole('dialog'));
    editField(dialog, 'Asset', asset.id);
    editField(dialog, 'Capitalized cost (EUR)', '100000');
    editField(dialog, 'Residual value (EUR)', '10000');
    editField(dialog, 'Useful life (years)', '5');
    editField(dialog, 'Start date', '2025-01-01');
    editField(dialog, 'Calculate as of', '2026-01-01');
    expect(dialog.getByText(/EUR\s+18,000\.00/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Save preview' }));
    expect(store.getSnapshot().records.depreciation).toEqual([expect.objectContaining({
        assetId: asset.id, accumulated: 18000, netBookValue: 82000, currency: 'EUR', status: 'Preview',
    })]);
    expect(store.getSnapshot().assets.find(item => item.id === asset.id)).toEqual(asset);
});

it('keeps disposal requests in draft and excludes assigned assets from selection', async () => {
    const { store, user } = setup('disposal', { currency: 'GBP', previousPreviewCurrency: 'USD' });
    const asset = store.getSnapshot().assets.find(item => item.status === 'Retired');
    const assigned = store.getSnapshot().assets.find(item => item.status === 'Assigned');
    await user.click(screen.getByRole('button', { name: 'Add Disposal Request' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByRole('option', { name: assigned.id + ' · ' + assigned.name })).toBeNull();
    editField(dialog, 'Asset', asset.id);
    expect(dialog.getByLabelText('Estimated book value (GBP)')).toHaveValue(asset.bookValue);
    editField(dialog, 'Estimated sale value (GBP)', '500');
    editField(dialog, 'Disposal reason', 'End of sample service life');
    editField(dialog, 'Disposal method', 'E-waste recycling');
    await user.click(dialog.getByRole('button', { name: 'Save draft' }));
    expect(store.getSnapshot().records.disposal).toEqual([expect.objectContaining({ assetId: asset.id, currency: 'GBP', netProceeds: 500, status: 'Draft' })]);
    expect(store.getSnapshot().assets.find(item => item.id === asset.id).status).toBe('Retired');
});


it('uses INR as a fallback and clears residual values when changing currencies', async () => {
    const { store, user } = setup('depreciation', { alternateCurrency: 'USD' });
    const asset = store.getSnapshot().assets.find(item => !item.currency || item.currency === 'INR');
    await user.click(screen.getByRole('button', { name: 'Add Depreciation Preview' }));
    const dialog = within(screen.getByRole('dialog'));
    editField(dialog, 'Asset', asset.id);
    expect(dialog.getByLabelText('Capitalized cost (INR)')).toHaveValue(asset.purchaseValue);
    editField(dialog, 'Residual value (INR)', '123');
    const alternate = store.getSnapshot().assets.find(item => item.currency === 'USD');
    editField(dialog, 'Asset', alternate.id);
    expect(dialog.getByLabelText('Capitalized cost (USD)')).toHaveValue(alternate.purchaseValue);
    expect(dialog.getByLabelText('Residual value (USD)')).toHaveValue(0);
});
