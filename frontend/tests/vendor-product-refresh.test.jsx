import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { announceDataChange, useDataRefresh } from '../src/api/data-changes.js';
import { vendorApi } from '../src/api/vendor.api.js';
import { VendorDialog } from '../src/modules/admin/vendors/VendorDialog.jsx';

const categories = [{ id: 2, categoryName: 'Software Subscriptions', status: 'active' }, { id: 29, categoryName: 'Retired', status: 'inactive' }];
const otherTabSaved = () => window.dispatchEvent(new StorageEvent('storage', { key: 'assetcentral.data-changed', newValue: 'x' }));

beforeEach(() => {
    vi.spyOn(vendorApi, 'listProductCategories').mockResolvedValue(categories);
    vi.spyOn(vendorApi, 'addVendor').mockResolvedValue({ id: 45 });
    vi.spyOn(vendorApi, 'addProduct').mockResolvedValue({ id: 46 });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function openAdd() {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(<VendorDialog mode="add" directoryVendors={[]} onSaved={onSaved} onClose={onClose} handleSessionError={() => false}/>);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Vendor Name'), 'Microsoft');
    await screen.findByRole('option', { name: 'Software Subscriptions' });
    return { user, onSaved, onClose };
}

it('saves the product and category entered with a new vendor', async () => {
    const { user, onSaved } = await openAdd();
    expect(screen.queryByRole('option', { name: 'Retired' })).toBeNull();
    await user.type(screen.getByLabelText('Product Name'), 'Microsoft 365');
    await user.selectOptions(screen.getByLabelText('Product Category'), '2');
    await user.click(screen.getByRole('button', { name: 'Save Vendor' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Vendor and product saved.'));
    expect(vendorApi.addProduct).toHaveBeenCalledExactlyOnceWith({ productName: 'Microsoft 365', vendorId: 45, categoryId: 2 });
});

it.each(['', '2'])('saves only the vendor when no product name is entered (category %j)', async categoryId => {
    const { user, onSaved } = await openAdd();
    if (categoryId) await user.selectOptions(screen.getByLabelText('Product Category'), categoryId);
    await user.click(screen.getByRole('button', { name: 'Save Vendor' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Vendor saved.'));
    expect(vendorApi.addProduct).not.toHaveBeenCalled();
});

it('saves a named product without a category when adding a vendor', async () => {
    const { user, onSaved } = await openAdd();
    const name = screen.getByLabelText('Product Name');
    expect(name).not.toBeRequired();
    expect(screen.getByLabelText('Product Category')).not.toBeRequired();
    await user.type(name, 'Microsoft 365');
    await user.click(screen.getByRole('button', { name: 'Save Vendor' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Vendor and product saved.'));
    expect(vendorApi.addProduct).toHaveBeenCalledExactlyOnceWith({ productName: 'Microsoft 365', vendorId: 45, categoryId: null });
});

it('can add a product without a category when editing a vendor', async () => {
    const vendor = { id: 45, vendorName: 'Microsoft', status: 'active', contacts: [], products: [], subscriptions: [] };
    vi.spyOn(vendorApi, 'getVendor').mockResolvedValue({ item: vendor, actions: { edit: true } });
    vi.spyOn(vendorApi, 'updateVendor').mockResolvedValue(vendor);
    const onSaved = vi.fn();
    render(<VendorDialog mode="edit" vendor={vendor} directoryVendors={[]} onSaved={onSaved}
        onClose={vi.fn()} handleSessionError={() => false}/>);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Product Name'), 'Microsoft 365');
    await user.click(screen.getByRole('button', { name: 'Save Vendor' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Vendor and product saved.'));
    expect(vendorApi.updateVendor).toHaveBeenCalledExactlyOnceWith(45, { vendorName: 'Microsoft' });
    expect(vendorApi.addProduct).toHaveBeenCalledExactlyOnceWith({ productName: 'Microsoft 365', vendorId: 45, categoryId: null });
});

it('retries only the product after the vendor was saved, and reports the saved vendor on close', async () => {
    vendorApi.addProduct.mockRejectedValue(new Error('This vendor already has a product with that name.'));
    const { user, onSaved, onClose } = await openAdd();
    await user.type(screen.getByLabelText('Product Name'), 'Microsoft 365');
    await user.selectOptions(screen.getByLabelText('Product Category'), '2');
    await user.click(screen.getByRole('button', { name: 'Save Vendor' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The vendor is saved, but the product is not.');
    await user.click(screen.getByRole('button', { name: 'Save Product' }));
    await waitFor(() => expect(vendorApi.addProduct).toHaveBeenCalledTimes(2));
    expect(vendorApi.addVendor).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole('dialog', { name: 'Add Vendor' });
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onSaved).toHaveBeenCalledWith('Vendor saved without a product.');
    expect(onClose).not.toHaveBeenCalled();
});

it('announces saves only, and reloads once for several saves in another tab', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    announceDataChange({ method: 'get', url: '/vendors' });
    announceDataChange({ method: 'post', url: '/auth/login' });
    announceDataChange({ method: 'patch', url: '/notifications/1/read' });
    expect(write).not.toHaveBeenCalled();
    announceDataChange({ method: 'post', url: '/vendors' });
    expect(write).toHaveBeenCalledExactlyOnceWith('assetcentral.data-changed', expect.any(String));

    vi.useFakeTimers();
    const refresh = vi.fn();
    function Page() { useDataRefresh(refresh); return null; }
    const { unmount } = render(<Page/>);
    otherTabSaved();
    otherTabSaved();
    act(() => vi.advanceTimersByTime(200));
    expect(refresh).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    act(() => vi.advanceTimersByTime(200));
    expect(refresh).toHaveBeenCalledTimes(2);
    otherTabSaved();
    unmount();
    act(() => vi.advanceTimersByTime(200));
    expect(refresh).toHaveBeenCalledTimes(2);
});
