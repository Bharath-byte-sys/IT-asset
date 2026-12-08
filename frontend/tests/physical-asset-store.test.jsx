import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { apiClient } from '../src/api/client.js';
import { physicalAssetApi } from '../src/api/physicalAsset.api.js';
import { emptyAssetData } from '../src/modules/physical-assets/physicalAssetData.js';
import { PhysicalAssetProvider } from '../src/modules/physical-assets/PhysicalAssetStore.jsx';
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
    expect(data.permissions).toEqual({ masters: false, register: false, assign: false, dispose: false, warranty: false });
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

it('shows API data after registration and labels later-milestone pages as previews', async () => {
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
    workspace(api, 'maintenance', 'admin');
    expect(await screen.findByText('PREVIEW')).toBeVisible();
    expect(screen.getByText(/never change registered assets/)).toBeVisible();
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

it('labels sample hardware and keeps its value out of the official purchase totals', async () => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const base = { categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4, currency: 'INR' };
    await api.createAsset({ ...base, name: 'Official Laptop', serialNumber: 'REAL-1', purchaseCost: '1000' });
    await api.createAsset({ ...base, name: 'Demo Laptop', serialNumber: 'DEMO-2026-SN-0001', purchaseCost: '68000',
        notes: '[SAMPLE DATA] SAMPLE / NOT REAL COMPANY ASSET.' });
    const register = workspace(api, 'register', 'admin');
    const demo = await screen.findByRole('row', { name: /LTP-0002.*Demo Laptop.*SAMPLE/ });
    expect(within(demo).getByText('SAMPLE')).toBeVisible();
    expect(within(screen.getByRole('row', { name: /LTP-0001/ })).queryByText('SAMPLE')).toBeNull();
    expect(screen.getByText(/1 fictional test asset is included/)).toBeVisible();
    const card = label => screen.getByText(label, { exact: true }).closest('dt').nextElementSibling;
    expect(card('Purchase Value')).toHaveTextContent('₹1,000');
    expect(card('Sample / Test Value (not official)')).toHaveTextContent('68,000');
    register.unmount();

    workspace(api, 'dashboard', 'admin');
    await screen.findByText('Sample / Test Assets');
    expect(card('Total Purchase Value')).toHaveTextContent('1,000');
    expect(card('Total Purchase Value')).not.toHaveTextContent('69,000');
    expect(card('Sample / Test Purchase Value (not official)')).toHaveTextContent('68,000');
    expect(card('Total Registered Assets')).toHaveTextContent('2');
});
