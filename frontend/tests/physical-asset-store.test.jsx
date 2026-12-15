import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { apiClient } from '../src/api/client.js';
import { physicalAssetApi } from '../src/api/physicalAsset.api.js';
import { emptyAssetData } from '../src/modules/physical-assets/physicalAssetData.js';
import { useState } from 'react';
import { AssetDialog } from '../src/modules/physical-assets/AssetRecordDialogs.jsx';
import { PhysicalAssetProvider, usePhysicalAssets } from '../src/modules/physical-assets/PhysicalAssetStore.jsx';
import { PhysicalAssetWorkspace } from '../src/modules/physical-assets/PhysicalAssetWorkspace.jsx';
import { createFakePhysicalAssetApi, fixtureMasters } from './physical-asset-api.fixture.js';

function workspace(api, page, role, enabled = true) {
    return render(<MemoryRouter><PhysicalAssetProvider api={api} enabled={enabled}>
        <PhysicalAssetWorkspace page={page} role={role}/>
    </PhysicalAssetProvider></MemoryRouter>);
}

it('ships no hardware: the app starts empty until the API answers', () => {
    const data = emptyAssetData();
    expect(data.assets).toEqual([]);
    expect(data.employees).toEqual([]);
    expect(Object.values(data.records).every(rows => rows.length === 0)).toBe(true);
    expect(data.permissions).toEqual({ masters: false, register: false, assign: false, dispose: false, warranty: false, maintenance: false, verification: false });
});

it('loads the register from the API and follows the server’s action permissions', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters, actions: { masters: false, register: false, assign: true } });
    workspace(api, 'register', 'it_manager');
    expect(await screen.findByText('No assets are registered yet.')).toBeVisible();
    const main = screen.getByRole('region', { name: 'Asset inventory' });
    expect(within(main).getByRole('button', { name: 'Assign Asset' })).toBeVisible();
    expect(within(main).queryByRole('button', { name: 'Register Asset' })).toBeNull();
    expect(screen.queryByText('SAMPLE DATA')).toBeNull();
    expect(screen.queryByText('PREVIEW')).toBeNull();
});

it('shows API data after registration and restricts Depreciation to Admin', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    await api.createAsset({ name: 'Fixture Laptop', categoryId: 1, manufacturerId: 2, modelId: 3, serialNumber: 'FX-1', locationId: 4 });
    const first = workspace(api, 'register', 'admin');
    expect(await screen.findByRole('row', { name: /LTP-0001.*Fixture Laptop.*Northstar Fixture.*FX-1.*Fixture Store.*Available/ })).toBeVisible();
    first.unmount();

    // Owned by a department but unassigned: Employee shows "—" while Department, Division and BUH show the owning unit.
    await api.createAsset({ name: 'Owned Laptop', categoryId: 1, manufacturerId: 2, modelId: 3, serialNumber: 'FX-2', locationId: 4, departmentId: 21 });
    const owned = workspace(api, 'register', 'admin');
    const headers = (await screen.findAllByRole('columnheader')).map(cell => cell.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Employee', 'Owning Department', 'Owning Division', 'Owning BUH']));
    const cells = within(await screen.findByRole('row', { name: /LTP-0002/ })).getAllByRole('cell').map(cell => cell.textContent);
    expect(cells.slice(4, 8)).toEqual(['—', 'Fixture Engineering', 'Fixture Platform', 'Fixture BUH East']);
    owned.unmount();
    workspace(api, 'depreciation', 'it_manager');
    expect(await screen.findByText('Access denied')).toBeVisible();
    expect(screen.queryByText('PREVIEW')).toBeNull();
});

it('reports a failed load and retries without inventing records', async () => {
    const user = userEvent.setup();
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const lookups = api.lookups;
    api.lookups = vi.fn().mockRejectedValueOnce(new Error('Access denied')).mockImplementation(lookups);
    workspace(api, 'register', 'admin');
    expect(await screen.findByRole('alert')).toHaveTextContent('Physical assets could not load. Access denied');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No assets are registered yet.')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
});

it('does not call the API for the business-user dashboard', () => {
    const api = createFakePhysicalAssetApi();
    const spy = vi.spyOn(api, 'lookups');
    workspace(api, 'dashboard', 'business_user', false);
    expect(screen.getByText('COMING SOON')).toBeVisible();
    expect(spy).not.toHaveBeenCalled();
});

it('requires the warranty list before rendering asset coverage', async () => {
    const history = { assignments: [], returns: [] };
    vi.spyOn(apiClient, 'get')
        .mockResolvedValueOnce({ data: history })
        .mockResolvedValueOnce({ data: { ...history, warranties: [] } });
    await expect(physicalAssetApi.records()).rejects.toThrow('The API did not return the warranty list.');
    await expect(physicalAssetApi.records()).resolves.toMatchObject({ warranties: [] });
});

it('sends writes with a CSRF token to the physical asset routes', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { csrfToken: 'token-1' } });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { item: { id: 9 } } });
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue({ data: { item: { id: 9 } } });
    await physicalAssetApi.createAsset({ name: 'x' });
    await physicalAssetApi.updateMaster('models', 3, { name: 'y' });
    post.mockResolvedValueOnce({ data: { asset: { id: 9 }, assignmentId: 4 } });
    await physicalAssetApi.assignAsset(9, { employeeId: 1 });
    expect(get).toHaveBeenCalledWith('/auth/csrf');
    expect(post).toHaveBeenCalledWith('/physical-assets', { name: 'x' }, { headers: { 'X-CSRF-Token': 'token-1' } });
    expect(put).toHaveBeenCalledWith('/physical-assets/masters/models/3', { name: 'y' }, { headers: { 'X-CSRF-Token': 'token-1' } });
    expect(post).toHaveBeenLastCalledWith('/physical-assets/9/assignments', { employeeId: 1 }, { headers: { 'X-CSRF-Token': 'token-1' } });
    vi.restoreAllMocks();
});

it('shows authorized hardware together and displays posted book values without changing purchase prices', async () => {
    const user = userEvent.setup();
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const base = { categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4, currency: 'INR' };
    await api.createAsset({ ...base, name: 'Office Laptop', serialNumber: 'REAL-1', purchaseCost: '1000' });
    await api.createAsset({ ...base, name: 'Training Laptop', serialNumber: 'DEMO-2026-SN-0001', purchaseCost: '68000',
        currency: 'USD', notes: '[SAMPLE DATA] SAMPLE / NOT REAL COMPANY ASSET.' });
    Object.assign(api.state.assets[0], { netBookValue: '725.25', accumulatedDepreciation: '274.75' });
    Object.assign(api.state.assets[1], { netBookValue: '0.00', accumulatedDepreciation: '68000.00' });
    const register = workspace(api, 'register', 'admin');
    const training = await screen.findByRole('row', { name: /LTP-0002.*Training Laptop/u });
    expect(within(training).queryByText('SAMPLE', { exact: true })).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Book Value', exact: true })).toBeVisible();
    expect(within(training).getByRole('cell', { name: /^USD\s*0(?:\.00)?$/u })).toBeVisible();
    expect(screen.getByRole('row', { name: /LTP-0001.*Office Laptop/u })).toBeVisible();
    expect(screen.queryByText(/fictional test assets?/u)).toBeNull();
    expect(screen.queryByText('Sample / Test Value (not official)', { exact: true })).toBeNull();
    const card = label => screen.getByText(label, { exact: true, selector: 'dt, dt *' }).closest('dt').nextElementSibling;
    expect(card('Purchase Value')).toHaveTextContent('1,000');
    expect(card('Purchase Value')).toHaveTextContent('68,000');
    await user.click(within(training).getByRole('button', { name: 'View LTP-0002', exact: true }));
    const detail = within(screen.getByRole('dialog', { name: 'Training Laptop', exact: true }));
    expect(detail.queryByText('Data class', { exact: true })).toBeNull();
    expect(detail.getByText('Purchase cost', { exact: true }).nextElementSibling).toHaveTextContent('68,000');
    expect(detail.getByText('Book value', { exact: true }).nextElementSibling).toHaveTextContent(/USD\s*0/u);
    register.unmount();

    const dashboard = workspace(api, 'dashboard', 'admin');
    await waitFor(() => expect(card('Total Registered Assets')).toHaveTextContent('2'));
    expect(card('Total Purchase Value')).toHaveTextContent(/INR\s*1,000/u);
    expect(card('Total Purchase Value')).toHaveTextContent(/USD\s*68,000/u);
    expect(card('Current Book Value')).toHaveTextContent(/INR\s*725\.25/u);
    expect(card('Current Book Value')).toHaveTextContent(/USD\s*0/u);
    const inventory = within(screen.getByRole('table', { name: 'Asset Inventory', exact: true }));
    expect(inventory.getByRole('row', { name: /Office Laptop.*725\.25/u })).toBeVisible();
    expect(inventory.getByRole('row', { name: /Training Laptop.*USD\s*0$/u })).toBeVisible();
    await api.createAsset({ ...base, name: 'Laptop Without Posting', serialNumber: 'REAL-2', purchaseCost: '500' });
    await user.click(screen.getByRole('button', { name: 'Refresh', exact: true }));
    await waitFor(() => expect(card('Total Registered Assets')).toHaveTextContent('3'));
    // An asset without posted depreciation is left out of the total instead of hiding it.
    expect(card('Current Book Value')).toHaveTextContent(/INR\s*725\.25/u);
    expect(card('Current Book Value')).toHaveTextContent(/USD\s*0/u);
    expect(screen.getByText(/Posted depreciation for 2 of 3 selected assets/u)).toBeVisible();
    expect(card('Total Purchase Value')).toHaveTextContent(/INR\s*1,500/u);
    expect(card('Total Purchase Value')).toHaveTextContent(/USD\s*68,000/u);
    Object.assign(api.state.assets[2], { netBookValue: '500.00', accumulatedDepreciation: '0.00' });
    await user.click(screen.getByRole('button', { name: 'Refresh', exact: true }));
    await waitFor(() => expect(card('Current Book Value')).toHaveTextContent(/INR\s*1,225\.25/u));
    api.state.assets[2].currency = null;
    await user.click(screen.getByRole('button', { name: 'Refresh', exact: true }));
    // Without a currency the posted value cannot be added to any currency total.
    await waitFor(() => expect(screen.getByText(/Posted depreciation for 2 of 3 selected assets/u)).toBeVisible());
    expect(card('Current Book Value')).toHaveTextContent(/INR\s*725\.25/u);
    expect(screen.queryByText('Sample / Test Assets', { exact: true })).toBeNull();
    dashboard.unmount();
    workspace(api, 'register', 'admin');
    const missingCurrency = await screen.findByRole('row', { name: /LTP-0003.*Laptop Without Posting/u });
    expect(within(missingCurrency).getByRole('cell', { name: 'N/A', exact: true })).toBeVisible();
    await user.click(within(missingCurrency).getByRole('button', { name: 'View LTP-0003', exact: true }));
    const unknown = within(screen.getByRole('dialog', { name: 'Laptop Without Posting', exact: true }));
    expect(unknown.getByText('Book value', { exact: true }).nextElementSibling).toHaveTextContent('N/A');
    expect(unknown.getByText('Purchase cost', { exact: true }).nextElementSibling).toHaveTextContent('N/A');
    expect(api.calls.map(([action]) => action)).toEqual(['createAsset', 'createAsset', 'createAsset']);
});

it('lists an asset added elsewhere when a pop-up opens, without leaving the page', async () => {
    const user = userEvent.setup();
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    await api.createAsset({ name: 'First Laptop', categoryId: 1, manufacturerId: 2, modelId: 3, serialNumber: 'FX-1', locationId: 4 });
    function Probe() {
        const { data } = usePhysicalAssets('probe');
        const [open, setOpen] = useState(false);
        return <div><p>{data.assets.length} assets</p><button type="button" onClick={() => setOpen(true)}>Open pop-up</button>
            {open && <AssetDialog title="Any pop-up" onClose={() => setOpen(false)}><p>Hello</p></AssetDialog>}</div>;
    }
    render(<PhysicalAssetProvider api={api}><Probe/></PhysicalAssetProvider>);
    expect(await screen.findByText('1 assets')).toBeVisible();
    // Another user or tab registers an asset while this page stays open.
    await api.createAsset({ name: 'Second Laptop', categoryId: 1, manufacturerId: 2, modelId: 3, serialNumber: 'FX-2', locationId: 4 });
    expect(screen.getByText('1 assets')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Open pop-up' }));
    expect(await screen.findByText('2 assets')).toBeVisible();
});
