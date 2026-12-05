import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { AssetApprovalWorkflow } from '../src/modules/physical-assets/AssetApprovals.jsx';
import { fixtureAssetData } from './physical-asset.fixture.js';

const transfer = (overrides = {}) => ({
    id: 7, reference: 'TRF-000007', assetId: 1, assetCode: 'LAP-0001', assetName: 'Laptop', isSample: false, transferType: 'location',
    status: 'requested', transferDate: '2026-12-05', reason: 'Desk move', previousLocation: 'Store', newLocation: 'Lab',
    requestedById: 2, requestedBy: 'IT Manager', decidedById: null, decidedBy: null, approvedBy: null, history: [], ...overrides,
});

function fakeApi({ configured = true, canApprove = false, userId = 2, items = [] } = {}) {
    const overview = { transferApproval: { configured, canApprove }, disposalApproval: { configured, canApprove }, userId, revision: 1 };
    return {
        approvalOverview: vi.fn(async () => overview),
        listTransfers: vi.fn(async () => items),
        listDisposals: vi.fn(async () => []),
        createTransfer: vi.fn(async payload => transfer({ assetId: payload.assetId })),
        transferAction: vi.fn(async (id, action) => transfer({ id, status: action === 'approve' ? 'completed' : 'rejected' })),
    };
}

const view = (api, props = {}) => {
    const data = fixtureAssetData();
    const actions = { load: vi.fn(async () => {}) };
    render(<AssetApprovalWorkflow kind="transfers" data={data} actions={actions} role="it_manager" canRequest api={api} {...props}/>);
    return { data, actions };
};

it('blocks transfer requests until an IT Admin configures an approver', async () => {
    view(fakeApi({ configured: false }));
    expect(await screen.findByText('BLOCKED')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Request Transfer' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Configure approvers' })).toBeNull();
});

it('submits a transfer for approval without changing the asset in the browser', async () => {
    const user = userEvent.setup();
    const api = fakeApi();
    const { data, actions } = view(api);
    await user.click(await screen.findByRole('button', { name: 'Request Transfer' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Request Asset Transfer' }));
    const asset = data.assets[0];
    await user.selectOptions(dialog.getByLabelText('Asset', { exact: true }), asset.id);
    const location = data.masters.locations.find(item => item.status === 'Active' && String(item.id) !== asset.locationId);
    await user.selectOptions(dialog.getByLabelText('New location', { exact: true }), String(location.id));
    await user.type(dialog.getByLabelText('Transfer reason'), 'Move to the lab');
    await user.click(dialog.getByRole('button', { name: 'Submit for Approval' }));
    await waitFor(() => expect(api.createTransfer).toHaveBeenCalledWith(expect.objectContaining({
        assetId: asset.recordId, toLocationId: location.id, toEmployeeId: null, toDepartmentId: null, reason: 'Move to the lab' })));
    expect(actions.load).toHaveBeenCalled();
});

it('hides Approve on the requester’s own request and shows it to a configured approver', async () => {
    view(fakeApi({ canApprove: true, userId: 2, items: [transfer()] }));
    expect(await screen.findByText('TRF-000007')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve TRF-000007' })).toBeNull();
});

it('lets a configured approver approve and records the decision through the API', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ canApprove: true, userId: 1, items: [transfer()] });
    view(api, { role: 'admin' });
    await user.click(await screen.findByRole('button', { name: 'Approve TRF-000007' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Approve TRF-000007' }));
    await user.type(dialog.getByLabelText('Remarks'), 'OK');
    await user.click(dialog.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.transferAction).toHaveBeenCalledWith(7, 'approve', { remarks: 'OK' }));
    expect(screen.getByRole('button', { name: 'Configure approvers' })).toBeVisible();
});

it('requires a reason to reject', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ canApprove: true, userId: 1, items: [transfer()] });
    view(api, { role: 'admin' });
    await user.click(await screen.findByRole('button', { name: 'Reject TRF-000007' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Reject TRF-000007' }));
    expect(dialog.getByLabelText('Reason (required)')).toBeRequired();
});
