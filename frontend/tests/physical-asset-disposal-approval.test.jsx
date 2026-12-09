import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { AssetApprovalWorkflow } from '../src/modules/physical-assets/AssetApprovals.jsx';

const data = {
    assets: [{ id: 'TEST-LAP', recordId: 13, name: 'Fixture laptop', status: 'Available' }],
};
const actions = { load: async () => {} };

it('shows the disposal blocker and saves eligible approvers without changing transfer approvers', async () => {
    const user = userEvent.setup();
    const api = {
        listDisposals: async () => [],
        approvalOverview: async () => ({
            userId: 1, actions: { configureApprovers: true, completeDisposal: true },
            disposalApproval: { configured: false, canRequest: false, blocker: 'Select an eligible disposal approver first.' },
        }),
        approvalSettings: async () => ({
            revision: 5, disposalApproverUserIds: [], transferApproverUserIds: [8],
            eligibleApprovers: [{ id: 1, name: 'Admin reviewer', employeeCode: 'ADMIN1' }, { id: 8, name: 'Other Admin', employeeCode: 'ADMIN8' }],
        }),
        saveApprovalSettings: vi.fn(async () => ({})),
    };
    render(<AssetApprovalWorkflow role="admin" kind="disposal" data={data} actions={actions} api={api} canRequest/>);
    expect(await screen.findByText('Select an eligible disposal approver first.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Request Disposal' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Configure approvers' }));
    const dialog = within(await screen.findByRole('dialog'));
    const disposal = within(await dialog.findByRole('group', { name: 'Disposal approvers' }));
    await user.click(disposal.getByRole('checkbox', { name: /Admin reviewer/u }));
    await user.click(dialog.getByRole('button', { name: 'Save Approvers' }));
    expect(api.saveApprovalSettings).toHaveBeenCalledWith({
        expectedRevision: 5, disposalApproverUserIds: [1], transferApproverUserIds: [8],
    });
});

it('hides completion for a Manager and requires both evidence types before Admin completion', async () => {
    const user = userEvent.setup();
    const record = {
        id: 5, assetId: 13, assetCode: 'TEST-LAP', assetName: 'Fixture laptop', reference: 'DSP-TEST',
        requestedById: 2, status: 'approved', method: 'scrap', currency: 'INR',
        approvals: [], documents: [], dataSanitizationRequired: true,
    };
    const api = {
        listDisposals: async () => [{ ...record }],
        approvalOverview: async () => ({
            userId: 2, actions: { completeDisposal: true }, disposalApproval: { configured: true, canRequest: true },
        }),
    };
    const evidenceApi = {
        upload: vi.fn(async (_id, type, file) => record.documents.push({
            id: String(record.documents.length + 1), documentType: type, originalFilename: file.name,
        })),
    };
    const open = role => render(<AssetApprovalWorkflow role={role} kind="disposal" data={data} actions={actions}
        api={api} evidenceApi={evidenceApi} canRequest/>);

    const manager = open('it_manager');
    expect(await screen.findByText('DSP-TEST')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Complete', exact: true })).toBeNull();
    manager.unmount();

    open('admin');
    await user.click(await screen.findByRole('button', { name: 'Complete', exact: true }));
    const complete = within(screen.getByRole('dialog'));
    expect(complete.getByRole('button', { name: 'Complete Disposal' })).toBeDisabled();
    expect(complete.getByText(/disposal evidence and sanitization evidence/u)).toBeVisible();
    await user.click(complete.getByRole('button', { name: 'View supporting documents' }));
    const evidence = within(screen.getByRole('dialog'));
    const file = new File(['fixture document'], 'support.csv', { type: 'text/csv' });
    for (const type of ['disposal', 'sanitization']) {
        await user.selectOptions(evidence.getByRole('combobox', { name: 'Document type' }), type);
        const input = evidence.getByLabelText('Supporting document');
        fireEvent.change(input, { target: { files: [file] } });
        fireEvent.submit(input.form);
        await evidence.findByText('Supporting document uploaded.');
    }
    expect(evidenceApi.upload).toHaveBeenCalledTimes(2);
    await user.click(evidence.getByRole('button', { name: 'Close', exact: true }));
    await user.click(screen.getByRole('button', { name: 'Complete', exact: true }));
    expect(screen.getByRole('button', { name: 'Complete Disposal' })).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'Certificate reference' })).toBeRequired();
});
