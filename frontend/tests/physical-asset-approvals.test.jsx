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

function fakeApi({ configured = true, canApprove = false, canRequest = configured, configureApprovers = false, userId = 2, items = [] } = {}) {
    const approval = { configured, canApprove, canRequest };
    const overview = { transferApproval: approval, disposalApproval: approval, userId, revision: 1, actions: { configureApprovers } };
    return {
        approvalOverview: vi.fn(async () => overview),
        approvalSettings: vi.fn(async () => ({ revision: 1, eligibleApprovers: [], transferApproverUserIds: [], disposalApproverUserIds: [] })),
        saveApprovalSettings: vi.fn(async () => ({})),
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

it('disables a transfer for the sole configured approver and hides settings without the Admin grant', async () => {
    const api = fakeApi({ canApprove: true, canRequest: false });
    view(api, { role: 'admin' });
    expect(await screen.findByText(/Your account is the only configured transfer approver\./u)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Request Transfer', exact: true })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Configure approvers' })).not.toBeInTheDocument();
    expect(api.approvalSettings).not.toHaveBeenCalled();
    expect(api.createTransfer).not.toHaveBeenCalled();
});

it('saves only approvers selected by an authorized Admin and waits for the request gate to refresh', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ configured: false, configureApprovers: true, userId: 1 });
    api.approvalSettings.mockResolvedValue({
        revision: 3, transferApproverUserIds: [], disposalApproverUserIds: [],
        eligibleApprovers: [{ id: 1, name: 'Fixture Configurator', employeeCode: 'FX-001' },
            { id: 3, name: 'Fixture Reviewer', employeeCode: 'FX-003' }],
    });
    const initialOverview = await api.approvalOverview();
    let completeRefresh;
    const refreshing = new Promise(resolve => { completeRefresh = resolve; });
    api.approvalOverview.mockImplementation(async () => api.saveApprovalSettings.mock.calls.length ? refreshing : initialOverview);
    view(api, { role: 'admin' });

    const configure = await screen.findByRole('button', { name: 'Configure approvers' });
    expect(screen.getByRole('button', { name: 'Request Transfer', exact: true })).toBeDisabled();
    await user.click(configure);
    const dialog = within(screen.getByRole('dialog', { name: 'Asset approvers', exact: true }));
    const transferGroup = within(await dialog.findByRole('group', { name: 'Transfer approvers', exact: true }));
    const disposalGroup = within(dialog.getByRole('group', { name: 'Disposal approvers', exact: true }));
    for (const group of [transferGroup, disposalGroup]) {
        expect(group.getAllByRole('checkbox')).toHaveLength(2);
        for (const box of group.getAllByRole('checkbox')) expect(box).not.toBeChecked();
    }
    await user.click(transferGroup.getByRole('checkbox', { name: 'Fixture Reviewer (FX-003)', exact: true }));
    await user.click(dialog.getByRole('button', { name: 'Save Approvers', exact: true }));
    expect(api.saveApprovalSettings).toHaveBeenCalledExactlyOnceWith({
        transferApproverUserIds: [3], disposalApproverUserIds: [], expectedRevision: 3,
    });
    expect(dialog.getByRole('button', { name: /Saving/u })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Request Transfer', exact: true })).toBeDisabled();

    completeRefresh({
        ...initialOverview, revision: 4, transferApproval: { configured: true, canApprove: false, canRequest: true },
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Asset approvers', exact: true })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Request Transfer', exact: true })).toBeEnabled();
    expect(api.createTransfer).not.toHaveBeenCalled();
});

it('retries loading settings and prevents saving when no IT Admin accounts are eligible', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ configured: false, configureApprovers: true });
    api.approvalSettings.mockRejectedValueOnce(new Error('Fixture settings could not load.'));
    view(api, { role: 'admin' });
    await user.click(await screen.findByRole('button', { name: 'Configure approvers' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Asset approvers', exact: true }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Fixture settings could not load.');
    await user.click(dialog.getByRole('button', { name: 'Retry', exact: true }));
    expect(await screen.findByText('No eligible IT Admin accounts can be configured.', { exact: true })).toBeVisible();
    const settings = within(screen.getByRole('dialog', { name: 'Asset approvers', exact: true }));
    expect(settings.getByRole('button', { name: 'Save Approvers', exact: true })).toBeDisabled();
    expect(api.approvalSettings).toHaveBeenCalledTimes(2);
    expect(api.saveApprovalSettings).not.toHaveBeenCalled();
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
    const api = fakeApi({ canApprove: true, configureApprovers: true, userId: 1, items: [transfer()] });
    view(api, { role: 'admin' });
    await user.click(await screen.findByRole('button', { name: 'Approve TRF-000007' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Approve TRF-000007' }));
    await user.type(dialog.getByLabelText('Remarks'), 'OK');
    await user.click(dialog.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.transferAction).toHaveBeenCalledWith(7, 'approve', { remarks: 'OK' }));
    expect(screen.getByRole('button', { name: 'Configure approvers' })).toBeVisible();
});

it('lets a request be rejected without a reason', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ canApprove: true, userId: 1, items: [transfer()] });
    view(api, { role: 'admin' });
    await user.click(await screen.findByRole('button', { name: 'Reject TRF-000007' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Reject TRF-000007' }));
    expect(dialog.getByLabelText('Reason')).not.toBeRequired();
});
