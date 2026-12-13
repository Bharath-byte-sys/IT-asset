import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { AssetManagement } from '../src/modules/physical-assets/AssetManagement.jsx';
import { AssetReporting } from '../src/modules/physical-assets/AssetReporting.jsx';

const data = {
    assets: [{ id: 'LAP-01', recordId: 43, name: 'Fixture laptop', status: 'Available', department: 'Operations' }],
    vendors: [{ id: 5, name: 'Fixture vendor' }],
    records: { warranties: [] },
};
const baseContract = {
    vendorId: 5, vendorName: 'Fixture vendor', contractReference: 'FIX-AMC-32', startDate: '2026-12-01',
    endDate: '2027-01-01', renewalDate: '2026-12-28', coverageDetails: 'Fixture hardware repair',
    contractValue: '1250.00', currency: 'INR', serviceFrequency: 'monthly',
    assets: [{ id: 43, assetCode: 'LAP-01', assetName: 'Fixture laptop', coveredFrom: '2026-12-01', coveredTo: '2027-01-01' }],
};

it('creates, views, edits and activates AMC through its API, then reloads the saved contract', async () => {
    const user = userEvent.setup();
    let saved;
    let deny = true;
    const api = {
        listAmc: vi.fn(async () => ({ items: saved ? [saved] : [], actions: { manage: true } })),
        getAmc: vi.fn(async () => saved),
        createAmc: vi.fn(async input => {
            if (deny) throw new Error('That contract reference already exists.');
            saved = { ...baseContract, ...input, id: 32, editable: true, status: 'draft', coverageStatus: 'draft', allowedStatuses: ['active'] };
            return saved;
        }),
        updateAmc: vi.fn(async (id, input) => (saved = { ...saved, ...input, id })),
        changeAmcStatus: vi.fn(async () => (saved = { ...saved, status: 'active', coverageStatus: 'active', renewalDue: true, allowedStatuses: ['terminated'] })),
    };
    const open = () => render(<AssetManagement page="warranty" data={data} actions={{ amcApi: api }} canEdit/>);
    const first = open();
    await user.click(screen.getByRole('button', { name: 'AMC contracts', exact: true }));
    await user.click(await screen.findByRole('button', { name: 'Add AMC Contract', exact: true }));
    const form = within(screen.getByRole('dialog', { name: 'Add AMC Contract' }));
    await user.click(form.getByRole('combobox', { name: 'AMC vendor' }));
    await user.click(await form.findByRole('option', { name: 'Fixture vendor' }));
    await user.type(form.getByRole('textbox', { name: 'Contract reference' }), baseContract.contractReference);
    for (const [label, date] of [['Start date', baseContract.startDate], ['End date', baseContract.endDate], ['Renewal date', baseContract.renewalDate]]) {
        fireEvent.change(form.getByLabelText(label, { exact: true }), { target: { value: date } });
    }
    await user.type(form.getByRole('textbox', { name: 'Contract value' }), baseContract.contractValue);
    await user.type(form.getByRole('textbox', { name: 'Currency' }), 'inr');
    await user.type(form.getByRole('textbox', { name: 'Coverage details' }), baseContract.coverageDetails);
    await user.selectOptions(form.getByRole('combobox', { name: 'Service frequency' }), 'monthly');
    await user.click(form.getByRole('combobox', { name: 'Covered assets' }));
    await user.click(await form.findByRole('option', { name: 'LAP-01 · Fixture laptop' }));
    expect(form.getByRole('list', { name: 'Selected covered assets' })).toHaveTextContent('LAP-01 · Fixture laptop');
    await user.click(form.getByRole('combobox', { name: 'Covered assets' }));
    expect(await form.findByText('No more assets to add.')).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(form.getByRole('button', { name: 'Save', exact: true }));
    expect(await form.findByRole('alert')).toHaveTextContent('already exists');
    deny = false;
    await user.click(form.getByRole('button', { name: 'Save', exact: true }));
    expect(api.createAmc).toHaveBeenLastCalledWith(expect.objectContaining({
        vendorId: 5, assetIds: [43], contractValue: '1250.00', currency: 'INR',
    }));

    const detail = within(await screen.findByRole('dialog', { name: 'AMC Contract', exact: true }));
    expect(detail.getByText(/LAP-01 · Fixture laptop/)).toBeVisible();
    await user.click(detail.getByRole('button', { name: 'Edit contract' }));
    const edit = within(screen.getByRole('dialog', { name: 'Edit AMC Contract' }));
    await user.clear(edit.getByRole('textbox', { name: 'Coverage details' }));
    await user.type(edit.getByRole('textbox', { name: 'Coverage details' }), 'Updated fixture coverage');
    expect(edit.getByRole('list', { name: 'Selected covered assets' })).toHaveTextContent('LAP-01');
    await user.click(edit.getByRole('button', { name: 'Save changes' }));
    expect(api.updateAmc).toHaveBeenLastCalledWith(32, expect.objectContaining({
        coverageDetails: 'Updated fixture coverage', vendorId: 5, assetIds: [43],
    }));
    await user.selectOptions(detail.getByRole('combobox', { name: 'New status' }), 'active');
    await user.click(detail.getByRole('button', { name: 'Update status' }));
    expect(api.changeAmcStatus).toHaveBeenCalledWith(32, { status: 'active' });
    first.unmount();

    open();
    await user.click(screen.getByRole('button', { name: 'AMC contracts', exact: true }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Coverage', exact: true }), 'renewals');
    const row = await screen.findByRole('row', { name: /FIX-AMC-32.*Active.*Renewal due/u });
    await user.click(within(row).getByRole('button', { name: 'View FIX-AMC-32' }));
    expect(await screen.findByText('Updated fixture coverage')).toBeVisible();
    expect(api.getAmc).toHaveBeenLastCalledWith(32, expect.any(AbortSignal));
});

it('loads each AMC report from its endpoint and keeps scope and currencies per row', async () => {
    const user = userEvent.setup();
    const active = { ...baseContract, id: 32, coverageStatus: 'active', renewalDue: true };
    const second = { ...active, id: 33, contractReference: 'FIX-AMC-USD', contractValue: '125.00', currency: 'USD' };
    const foreign = { ...active, id: 34, contractReference: 'OUT-OF-SCOPE', assets: [{ id: 55 }] };
    const actions = {
        listActiveAmc: vi.fn(async () => [active, second, foreign]),
        listAmcRenewalsDue: vi.fn(async () => [second]),
    };
    render(<AssetReporting page="reports" assets={data.assets} data={data} role="it_manager" actions={actions}/>);
    const picker = screen.getByLabelText('Report', { exact: true });
    await user.selectOptions(picker, 'amcActive');
    expect(await screen.findByRole('row', { name: /FIX-AMC-32.*LAP-01.*INR/u })).toBeVisible();
    expect(screen.getByRole('row', { name: /FIX-AMC-USD.*USD/u })).toBeVisible();
    expect(screen.queryByText('OUT-OF-SCOPE')).toBeNull();
    await user.selectOptions(picker, 'amcRenewals');
    expect(await screen.findByRole('row', { name: /FIX-AMC-USD/u })).toBeVisible();
    expect(screen.queryByText('FIX-AMC-32')).toBeNull();
    expect(actions.listActiveAmc).toHaveBeenCalled();
    expect(actions.listAmcRenewalsDue).toHaveBeenCalled();
});

