import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { DepreciationWorkspace } from '../src/modules/physical-assets/DepreciationWorkspace.jsx';

const approved = { id: 7, name: 'Illustrative straight-line', categoryId: 1, method: 'straight_line', usefulLifeMonths: 60,
    residualValuePercent: '10.00', frequency: 'monthly', financialYearStartMonth: 1, effectiveDate: '2026-01-01', status: 'approved' };
const asset = { id: 3, assetCode: 'FIX-0003', assetName: 'Fixture laptop', categoryId: 1, currency: 'INR',
    capitalizedCost: '100000.00', capitalizationStatus: 'capitalized', depreciationStartDate: '2026-01-01' };
const period = { id: 29, financialYear: '2026-27', periodStart: '2026-01-01', periodEnd: '2026-01-31',
    openingBookValue: '100000.00', depreciationAmount: '1500.00', accumulatedDepreciation: '1500.00', closingBookValue: '98500.00', status: 'calculated' };
const schedule = { id: 11, assetId: asset.id, assetCode: asset.assetCode, assetName: asset.assetName, policyId: approved.id,
    policyName: approved.name, method: 'straight_line', frequency: 'monthly', currency: 'INR', depreciableCost: '100000.00',
    residualValue: '10000.00', usefulLifeMonths: 60, startDate: '2026-01-01', endDate: '2030-12-31', status: 'active',
    currentBookValue: null, postedAccumulatedDepreciation: null, postingBlocker: null,
    periods: [period], nextPeriodStart: period.periodStart };

function fixture(initial = {}) {
    const state = { policies: [approved], schedules: [], assets: [asset], categories: [{ id: 1, name: 'Laptop' }],
        postingEnabled: false, actions: { manage: true, approve: true, post: true }, ...initial };
    const api = {
        overview: vi.fn(async () => structuredClone(state)), schedule: vi.fn(async () => state.schedules[0]),
        preview: vi.fn(async () => ({ ...schedule, id: null, status: 'preview', periods: [{ ...period, status: 'preview' }] })),
        createSchedule: vi.fn(async () => { state.schedules = [schedule]; return schedule; }),
        postPeriod: vi.fn(async () => {
            const posted = { ...schedule, periods: [{ ...period, status: 'posted' }], nextPeriodStart: null,
                currentBookValue: '98500.00', postedAccumulatedDepreciation: '1500.00' };
            state.schedules = [posted];
            return { item: posted, alreadyPosted: false };
        }),
        createPolicy: vi.fn(async body => {
            const created = { id: 2, ...body, status: 'draft' };
            state.policies.unshift(created);
            return created;
        }),
        approvePolicy: vi.fn(async (id, approvalReference) => {
            const index = state.policies.findIndex(row => row.id === id);
            state.policies[index] = { ...state.policies[index], status: 'approved', approvalReference };
            return state.policies[index];
        }),
    };
    const user = userEvent.setup();
    render(<DepreciationWorkspace api={api}/>);
    return { api, user };
}

async function calculate(user, policyId = approved.id) {
    await user.click(await screen.findByRole('button', { name: 'Preview schedule' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Preview depreciation schedule' }));
    await user.selectOptions(dialog.getByLabelText('Asset', { exact: true }), String(asset.id));
    await user.selectOptions(dialog.getByLabelText('Depreciation policy', { exact: true }), String(policyId));
    expect(dialog.getByLabelText('Depreciation start date')).toHaveValue('2026-01-01');
    await user.click(dialog.getByRole('button', { name: 'Calculate preview' }));
    await dialog.findByRole('table', { name: 'Calculation preview' });
    return dialog;
}

it('separates the calculation preview from schedule persistence and displays N/A before posting', async () => {
    const { api, user } = fixture();
    const preview = await calculate(user);
    expect(preview.getAllByRole('cell', { name: /^INR\s*1,500$/u })).toHaveLength(2);
    expect(api.preview).toHaveBeenCalledWith({ assetId: 3, policyId: 7, startDate: '2026-01-01' });
    expect(api.createSchedule).not.toHaveBeenCalled();
    expect(api.postPeriod).not.toHaveBeenCalled();

    await user.click(preview.getByRole('button', { name: 'Save schedule' }));
    const saved = within(await screen.findByRole('dialog', { name: 'Depreciation schedule' }));
    expect(await saved.findAllByText('N/A', { exact: true })).toHaveLength(2);
    expect(saved.getByText('Posting is disabled pending Finance configuration.')).toBeVisible();
    expect(saved.queryByRole('button', { name: 'Post next period' })).not.toBeInTheDocument();
    expect(api.createSchedule).toHaveBeenCalledTimes(1);
    expect(api.postPeriod).not.toHaveBeenCalled();
    await user.click(saved.getByRole('button', { name: 'Close', exact: true }));
    expect(await screen.findByRole('button', { name: 'View schedule FIX-0003' })).toBeVisible();
});

it('requires a confirmed period and uses the resulting posted book value', async () => {
    const { api, user } = fixture({ schedules: [schedule], postingEnabled: true });
    await user.click(await screen.findByRole('button', { name: 'View schedule FIX-0003' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Depreciation schedule' }));
    await user.click(await dialog.findByRole('button', { name: 'Post next period' }));
    expect(dialog.getByText(/2026-01-01\? Posted entries are immutable/)).toBeVisible();
    expect(api.postPeriod).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Confirm posting' }));
    expect(await dialog.findByText('Depreciation period posted.')).toBeVisible();
    expect(dialog.getByText('Current book value').nextElementSibling).toHaveTextContent(/^INR\s*98,500$/u);
    expect(dialog.queryByRole('button', { name: 'Post next period' })).not.toBeInTheDocument();
    expect(api.postPeriod).toHaveBeenCalledExactlyOnceWith(11, '2026-01-01');
});

it('permits a draft estimate but prevents saving pending Finance approval', async () => {
    const { api, user } = fixture({ policies: [{ ...approved, status: 'draft' }],
        actions: { manage: false, approve: false, post: false } });
    const dialog = await calculate(user);
    expect(dialog.getByText('Approve the policy before saving a schedule.')).toBeVisible();
    expect(dialog.queryByRole('button', { name: 'Save schedule' })).not.toBeInTheDocument();
    expect(api.createSchedule).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'New policy' })).not.toBeInTheDocument();
});

it('saves explicit draft settings then records Finance approval separately', async () => {
    const { user, api } = fixture({ policies: [] });
    await user.click(await screen.findByRole('button', { name: 'New policy' }));
    const form = within(screen.getByRole('dialog', { name: 'New depreciation policy' }));
    const month = form.getByLabelText('Financial year starts in');
    expect(month).toHaveValue('');
    await user.type(form.getByLabelText('Policy name'), 'Fixture policy');
    await user.selectOptions(form.getByLabelText('Depreciation method'), 'straight_line');
    await user.type(form.getByLabelText('Useful life (months)'), '60');
    await user.type(form.getByLabelText('Residual value (%)'), '10');
    await user.selectOptions(form.getByLabelText('Frequency'), 'monthly');
    await user.selectOptions(month, '1');
    fireEvent.change(form.getByLabelText('Effective date'), { target: { value: '2026-01-01' } });
    await user.click(form.getByRole('button', { name: 'Save draft' }));
    await user.click(await screen.findByRole('button', { name: 'View policy Fixture policy' }));
    expect(api.createPolicy).toHaveBeenCalledExactlyOnceWith({ name: 'Fixture policy', categoryId: null, method: 'straight_line',
        usefulLifeMonths: 60, residualValuePercent: '10', wdvRatePercent: null, frequency: 'monthly', financialYearStartMonth: 1, effectiveDate: '2026-01-01' });
    expect(api.approvePolicy).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve policy' }));
    const approval = within(screen.getByRole('dialog', { name: 'Approve depreciation policy' }));
    await user.type(approval.getByLabelText('Finance approval reference'), 'ISOLATED-TEST-REFERENCE');
    await user.click(approval.getByRole('button', { name: 'Approve policy' }));
    expect(await screen.findByRole('cell', { name: 'Approved', exact: true })).toBeVisible();
    expect(api.approvePolicy).toHaveBeenCalledExactlyOnceWith(2, 'ISOLATED-TEST-REFERENCE');
});

it('lets Finance capitalize a pending asset with a reference before scheduling', async () => {
    const pendingAsset = { ...asset, id: 4, assetCode: 'FIX-0004', capitalizedCost: null, capitalizationStatus: 'pending', depreciationStartDate: null };
    const { api, user } = fixture({ assets: [asset, pendingAsset] });
    api.capitalizeAsset = vi.fn(async () => ({ ...pendingAsset, capitalizationStatus: 'capitalized', capitalizedCost: '100000.00' }));
    const section = within((await screen.findByRole('heading', { name: 'Asset capitalization' })).closest('section'));
    expect(section.queryByText('FIX-0003')).toBeNull();
    await user.click(section.getByRole('button', { name: 'Capitalize' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Capitalize FIX-0004' }));
    await user.type(dialog.getByLabelText('Finance capitalization reference'), 'FIN-CAP-0004');
    await user.click(dialog.getByRole('button', { name: 'Capitalize asset' }));
    expect(api.capitalizeAsset).toHaveBeenCalledWith(4, { financeReference: 'FIN-CAP-0004' });
});
