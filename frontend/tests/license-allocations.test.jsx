import { staffDashboardGrants } from './staff-dashboard-fixture.js';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { ApiError, apiClient } from '../src/api/client.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const path = '/licenses/allocations';
const bulkPath = path + '/bulk';
const slugs = { admin: 'admin', it_manager: 'it-manager', business_user: 'business-user' };
const summary = { activePools: 2, totalPurchased: 20, totalAllocated: 15, totalAvailable: 5,
    utilizationPercentage: 75, unallocatedPercentage: 25 };
const filterOptions = {
    licenseTypes: [{ id: 1, name: 'Named User' }, { id: 2, name: 'Concurrent' }],
    statuses: ['pending', 'allocated', 'revoked', 'expired'],
};
const rows = Array.from({ length: 16 }, (_, index) => ({
    id: index + 1, subscriptionName: 'Fixture Subscription', vendorName: 'Fixture Vendor',
    productName: 'Fixture Product', licenseTypeName: index === 15 ? 'Concurrent' : 'Named User',
    employeeId: index + 10, employeeName: 'Fixture Person ' + (index + 1),
    emailAddress: 'employee' + (index + 1) + '@example.test', buhName: 'Fixture BUH',
    divisionName: 'Fixture Division', departmentName: 'Fixture Department',
    allocatedAt: '2026-11-01T09:00:00.000Z', revokedAt: index === 15 ? '2026-11-02T09:00:00.000Z' : null,
    status: index === 15 ? 'revoked' : 'allocated', allocatedBy: 'Fixture Operator',
}));

function openAllocations(role, { url = '/dashboard/' + slugs[role] + path, items = rows, deny = false } = {}) {
    const user = { id: '8', email: 'operator@example.test', displayName: 'Fixture Operator', role };
    const lists = [];
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (request, { params } = {}) => {
        if (request === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (request === '/dashboards/' + slugs[role]) {
            return { data: { user, capabilities: staffDashboardGrants[user.role], organizationScopeConfigured: false } };
        }
        if (request === path) {
            lists.push(params);
            if (deny) throw new ApiError('License allocation access is denied.', 403, 'FORBIDDEN');
            const matches = items.filter(item => (!params.q || item.employeeName === params.q)
                && (!params.status || item.status === params.status)
                && (!params.licenseTypeId || item.licenseTypeName === filterOptions.licenseTypes
                    .find(type => String(type.id) === params.licenseTypeId).name));
            const offset = (params.page - 1) * params.pageSize;
            return { data: {
                items: matches.slice(offset, offset + params.pageSize),
                total: matches.length, page: params.page, pageSize: params.pageSize,
                summary: items.length ? summary : { activePools: 0, totalPurchased: 0, totalAllocated: 0, totalAvailable: 0,
                    utilizationPercentage: null, unallocatedPercentage: null },
                filterOptions,
            } };
        }
        if (request === path + '/1') return { data: { item: {
            ...items[0], effectiveDate: '2026-11-03', expiryDate: null,
            history: [
                { id: 4, eventType: 'activated', actorName: 'Fixture lifecycle', previousStatus: 'pending',
                    newStatus: 'allocated', occurredAt: '2026-11-03T09:00:00.000Z', remarks: 'Effective date reached.' },
                { id: 3, eventType: 'reserved', actorName: 'Fixture History Operator',
                    occurredAt: '2026-11-01T09:00:00.000Z', remarks: 'Fixture seat assignment.' },
            ],
        } } };
        throw new Error('Unexpected API request ' + request);
    });
    render(<MemoryRouter initialEntries={[url]}><App /></MemoryRouter>);
    return { get, lists };
}

it.each(['admin', 'it_manager'])('opens the shared read-only allocations register for %s', async role => {
    const browser = userEvent.setup();
    const { get } = openAllocations(role);
    const post = vi.spyOn(apiClient, 'post');
    const table = await screen.findByRole('table', { name: 'License allocation register' }, { timeout: 5000 });
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual([
        'Allocation ID', 'Subscription Name', 'Vendor', 'Product', 'License Type', 'Employee ID',
        'Employee Name', 'Email Address', 'BUH', 'Division', 'Department', 'Allocation Date',
        'Revocation Date', 'Status', 'Allocated By', 'Actions',
    ]);
    const row = (await within(table).findByText('Fixture Person 1', { exact: true })).closest('tr');
    expect(within(row).getByText('employee1@example.test')).toBeVisible();
    expect(within(row).getByText('2026-11-01')).toBeVisible();
    expect(within(row).getByText('Fixture Operator')).toBeVisible();
    for (const [label, value] of [
        ['Active License Pools', '2'], ['Purchased Seats', '20'], ['Occupied Seats', '15'], ['Available Seats', '5'],
        ['License Utilization Percentage', '75.00%'], ['Unallocated License Percentage', '25.00%'],
    ]) {
        expect(screen.getByText(label, { exact: true }).closest('dt').nextElementSibling).toHaveTextContent(value);
    }
    expect(screen.queryByRole('button', { name: 'Allocate License' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();

    const view = within(row).getByRole('button', { name: 'View allocation 1', exact: true });
    await browser.click(view);
    const dialog = await screen.findByRole('dialog', { name: 'License allocation details' });
    expect(await within(dialog).findByText('Fixture Department')).toBeVisible();
    expect(within(dialog).getByText('2026-11-03')).toBeVisible();
    const history = within(dialog).getByRole('region', { name: 'Allocation history' });
    const activated = within(within(history).getByText('Activated', { exact: true }).closest('li'));
    expect(activated.getByText('Previous status').nextElementSibling).toHaveTextContent('Pending');
    expect(activated.getByText('New status').nextElementSibling).toHaveTextContent('Allocated');
    expect(activated.getByText('Fixture lifecycle')).toBeVisible();
    const legacy = within(within(history).getByText('Reserved', { exact: true }).closest('li'));
    expect(legacy.getAllByText('Not recorded', { exact: true })).toHaveLength(2);
    expect(legacy.getByText('Fixture History Operator')).toBeVisible();
    expect(legacy.getByText('Fixture seat assignment.')).toBeVisible();
    expect(get.mock.calls.some(([request]) => request === path + '/1')).toBe(true);
    await browser.click(within(dialog).getByRole('button', { name: 'Close', exact: true }));
    await waitFor(() => expect(view).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
});

it('paginates server results and resets the page for search and filters', async () => {
    const browser = userEvent.setup();
    const { lists } = openAllocations('admin');
    await screen.findByText('Fixture Person 15', { exact: true });
    expect(screen.queryByText('Fixture Person 16', { exact: true })).not.toBeInTheDocument();
    await browser.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Fixture Person 16', { exact: true })).toBeVisible();
    expect(lists.at(-1)).toEqual({ page: 2, pageSize: 15 });

    await browser.selectOptions(screen.getByLabelText('Status', { exact: true }), 'revoked');
    await waitFor(() => expect(lists.at(-1)).toEqual({ status: 'revoked', page: 1, pageSize: 15 }));
    await browser.selectOptions(screen.getByLabelText('License type', { exact: true }), '2');
    await waitFor(() => expect(lists.at(-1)).toEqual({ status: 'revoked', licenseTypeId: '2', page: 1, pageSize: 15 }));
    const search = screen.getByRole('searchbox', { name: 'Search license allocations' });
    await browser.type(search, 'Fixture Person 1');
    await browser.click(screen.getByRole('button', { name: 'Search', exact: true }));
    await screen.findByText('No license allocations match your search or filters.');
    expect(lists.at(-1)).toEqual({ q: 'Fixture Person 1', status: 'revoked', licenseTypeId: '2', page: 1, pageSize: 15 });
    expect(screen.getByText('Purchased Seats').closest('dt').nextElementSibling).toHaveTextContent('20');

    await browser.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(await screen.findByText('Fixture Person 1', { exact: true })).toBeVisible();
    expect(search).toHaveValue('');
    expect(lists.at(-1)).toEqual({ page: 1, pageSize: 15 });
});

it('shows genuine zero totals when the license register is empty', async () => {
    openAllocations('it_manager', { items: [] });
    expect(await screen.findByText('No license allocations found.')).toBeVisible();
    expect(screen.getAllByText('0', { exact: true })).toHaveLength(4);
    expect(screen.getAllByText('N/A', { exact: true })).toHaveLength(2);
    expect(screen.getAllByRole('row')).toHaveLength(1);
});

it('shows a denial without data when the API rejects the existing role permission', async () => {
    openAllocations('admin', { deny: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('License allocation access is denied.');
    expect(screen.queryByText('Fixture Person 1', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('0', { exact: true })).not.toBeInTheDocument();
});

it('returns BUH users to their own dashboard without requesting license data', async () => {
    const { get } = openAllocations('business_user', { url: '/dashboard/it-manager' + path });
    expect(await screen.findByRole('heading', { name: 'Business User Dashboard' })).toBeVisible();
    expect(screen.queryByRole('table', { name: 'License allocation register' })).not.toBeInTheDocument();
    expect(get.mock.calls.map(([request]) => request)).toEqual(['/auth/me', '/dashboards/business-user']);
});

const allActions = { allocate: true, revoke: true, reassign: true };
const actionPools = [
    { id: 51, name: 'Fixture open pool', purchasedQuantity: 4, reservedQuantity: 2, availableQuantity: 2 },
    { id: 52, name: 'Fixture full pool', purchasedQuantity: 1, reservedQuantity: 1, availableQuantity: 0 },
];
const dateIn = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const actionEmployees = [
    { id: rows[0].employeeId, name: rows[0].employeeName, email: rows[0].emailAddress },
    { id: 75, name: 'Fixture Recipient', email: 'recipient@example.test',
        employeeCode: 'FIX-075', buhName: 'Recipient BUH', divisionName: 'Recipient Division', departmentName: 'Recipient Department' },
];

function openActionRegister({ actions = allActions, beforeWrite, bulkPreview } = {}) {
    const user = { id: '8', email: 'manager@example.test', displayName: 'Fixture Manager', role: 'it_manager' };
    const items = [rows[0], { ...rows[1], status: 'pending' }, rows.at(-1)];
    const histories = new Map();
    let pools = actionPools;

    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (request, { params } = {}) => {
        if (request === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (request === '/auth/csrf') return { data: { csrfToken: 'allocation-csrf' } };
        if (request === '/dashboards/it-manager') return { data: { user, capabilities: staffDashboardGrants[user.role] } };
        if (request === path) {
            const allocated = items.filter(item => ['pending', 'allocated'].includes(item.status)).length;
            return { data: {
                items: items.slice(), total: items.length, ...params,
                summary: { activePools: 1, totalPurchased: 4, totalAllocated: allocated, totalAvailable: 4 - allocated,
                    utilizationPercentage: 25 * allocated, unallocatedPercentage: 25 * (4 - allocated) },
                actions, filterOptions,
            } };
        }
        if (request === bulkPath + '/sources' && bulkPreview) return { data: { items: [bulkPreview.subscription] } };
        if (request === bulkPath + '/preview' && bulkPreview) return { data: bulkPreview };
        if (request === path + '/lookups') {
            const source = params.kind === 'pools' ? pools : actionEmployees;
            return { data: { items: source.filter(item => item.name.toLowerCase().includes(params.q.toLowerCase())) } };
        }
        const item = items.find(candidate => request === path + '/' + candidate.id);
        if (item) return { data: { item: { ...item, history: histories.get(item.id) ?? [] } } };
        throw new Error('Unexpected API request ' + request);
    });

    const post = vi.spyOn(apiClient, 'post').mockImplementation(async (request, payload) => {
        if (beforeWrite) await beforeWrite();
        if (request === bulkPath + '/confirm' && bulkPreview) {
            const allocated = payload.sourceKeys.map((key, index) => {
                const employee = bulkPreview.rows.find(row => row.sourceKey === key);
                return { ...rows[0], id: 80 + index, employeeId: employee.employeeId, employeeName: employee.employeeName,
                    emailAddress: employee.email, subscriptionName: bulkPreview.subscription.subscriptionName };
            });
            items.unshift(...allocated);
            return { data: { items: allocated } };
        }
        const setHistory = (id, type, extra) => histories.set(id, [{
            id: 700 + id, eventType: type, actorName: 'Fixture Manager', occurredAt: '2026-11-05T10:00:00Z',
            remarks: payload.reason, ...extra,
        }]);
        let item;
        if (request === path + '/1/revoke') {
            item = { ...items[0], status: 'revoked', revokedAt: payload.revocationDate + 'T10:00:00Z' };
            items[0] = item;
            setHistory(item.id, 'revoked');
        } else if (request === path || request === path + '/1/reassign') {
            const reassign = request.endsWith('/reassign');
            const employee = actionEmployees.find(candidate => candidate.id === payload.employeeId);
            item = { ...rows[0], id: 25, employeeId: employee.id, employeeName: employee.name,
                emailAddress: employee.email, status: payload.effectiveDate > dateIn(0) ? 'pending' : 'allocated',
                effectiveDate: payload.effectiveDate, allocationDate: payload.allocationDate, expiryDate: payload.expiryDate,
                notes: payload.notes };
            if (reassign) items[0] = { ...items[0], status: 'revoked', revokedAt: '2026-11-05T10:00:00Z' };
            items.unshift(item);
            setHistory(item.id, reassign ? 'reassigned' : 'allocated',
                reassign ? { relatedAllocationId: 1, reassignmentDirection: 'from' } : undefined);
        } else throw new Error('Unexpected API request ' + request);
        return { data: { item: { ...item, history: histories.get(item.id) } } };
    });
    render(<MemoryRouter initialEntries={['/dashboard/it-manager' + path]}><App /></MemoryRouter>);
    return { get, post, setPools: next => { pools = next; } };
}

// The pool and employee fields are single searchable dropdowns (combobox + listbox).
async function chooseRecipient(browser, form, label = 'Employee') {
    const field = form.getByRole('combobox', { name: label });
    if (field.getAttribute('aria-expanded') !== 'true') await browser.click(field);
    await browser.click(await form.findByRole('option', { name: /Fixture Recipient/ }));
}

async function openPools(browser, form) {
    await browser.click(form.getByRole('combobox', { name: 'License pool' }));
    return form.findByRole('option', { name: 'Fixture open pool (2 available)' });
}

async function choosePool(browser, form) {
    await browser.click(await openPools(browser, form));
}

it('shows actions only for granted permissions and eligible rows', async () => {
    const { get } = openActionRegister({ actions: { allocate: false, revoke: true, reassign: true } });
    const allocated = (await screen.findByText('Fixture Person 1', { exact: true })).closest('tr');
    const pending = screen.getByText('Fixture Person 2', { exact: true }).closest('tr');
    const revoked = screen.getByText('Fixture Person 16', { exact: true }).closest('tr');
    expect(screen.queryByRole('button', { name: 'Allocate License' })).not.toBeInTheDocument();
    expect(within(allocated).getByRole('button', { name: 'Revoke' })).toBeEnabled();
    expect(within(pending).getByRole('button', { name: 'Revoke' })).toBeEnabled();
    expect(within(revoked).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();
    expect(get.mock.calls.some(([request]) => request.endsWith('/lookups'))).toBe(false);
});

it('validates allocation and prevents duplicate submits while refreshing saved totals and history', async () => {
    const browser = userEvent.setup();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const { get, post } = openActionRegister({ beforeWrite: () => held });
    await browser.click(await screen.findByRole('button', { name: 'Allocate License' }));
    const dialog = await screen.findByRole('dialog', { name: 'Allocate License' });
    const form = within(dialog);
    const submit = form.getByRole('button', { name: 'Allocate License' });
    await browser.click(submit);
    expect(form.getByRole('alert')).toHaveTextContent('Select a license pool with an available seat.');
    await openPools(browser, form);
    expect(form.getByRole('option', { name: /Fixture full pool.*No available seats/ })).toHaveAttribute('aria-disabled', 'true');
    await browser.click(form.getByRole('option', { name: 'Fixture open pool (2 available)' }));
    await browser.click(submit);
    expect(form.getByRole('alert')).toHaveTextContent('Select an eligible employee.');
    await browser.click(form.getByRole('combobox', { name: 'Employee' }));
    await browser.type(form.getByRole('combobox', { name: 'Employee' }), 'Recipient');
    await waitFor(() => expect(get.mock.calls.some(([request, options]) => request === path + '/lookups'
        && options.params.kind === 'employees' && options.params.q === 'Recipient')).toBe(true));
    await chooseRecipient(browser, form);
    expect(form.getByText('Recipient Division', { exact: true })).toBeVisible();
    expect(form.getByText('Recipient Department', { exact: true })).toBeVisible();
    expect(form.getByText('FIX-075', { exact: true })).toBeVisible();
    expect(form.getByText('Recipient BUH', { exact: true })).toBeVisible();
    await browser.click(submit);
    expect(form.getByRole('alert')).toHaveTextContent('Enter a reason of 1 to 400 characters.');
    expect(post).not.toHaveBeenCalled();

    fireEvent.change(form.getByLabelText('Reason'), { target: { value: '  Fixture allocation reason.  ' } });
    const allocationDate = form.getByLabelText('Allocation date').value;
    const effectiveDate = dateIn(2);
    const expiryDate = dateIn(5);
    fireEvent.change(form.getByLabelText('Effective date'), { target: { value: effectiveDate } });
    fireEvent.change(form.getByLabelText(/Expiry date/), { target: { value: expiryDate } });
    fireEvent.change(form.getByLabelText(/Notes/), { target: { value: 'Fixture note.' } });
    fireEvent.submit(submit.closest('form'));
    fireEvent.submit(submit.closest('form'));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    expect(form.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(post).toHaveBeenCalledWith(path, { poolId: 51, employeeId: 75, reason: 'Fixture allocation reason.',
        allocationDate, effectiveDate, expiryDate, notes: 'Fixture note.' },
        { headers: { 'X-CSRF-Token': 'allocation-csrf' } });
    release();
    expect(await screen.findByText('Seat reserved. Assignment pending until ' + effectiveDate + ' (UTC).')).toBeVisible();
    expect(await screen.findByText('Fixture Recipient', { exact: true })).toBeVisible();
    expect(screen.getByText('Occupied Seats').closest('dt').nextElementSibling).toHaveTextContent('3');

    await browser.click(screen.getByRole('button', { name: 'View updated allocation' }));
    const details = within(await screen.findByRole('dialog', { name: 'License allocation details' }));
    expect(await details.findByText('Fixture allocation reason.')).toBeVisible();
    expect(details.getByText('Fixture note.')).toBeVisible();
    expect(details.getByText(expiryDate, { exact: true })).toBeVisible();
    expect(get.mock.calls.some(([request]) => request === path + '/25')).toBe(true);
});

it.each([
    ['Revoke', 'Revoked', 'revoked', '/1/revoke'],
    ['Reassign', 'Reassigned', 'reassigned', '/1/reassign'],
])('%s saves through its API, refreshes the register and shows recorded history', async (label, history, outcome, endpoint) => {
    const browser = userEvent.setup();
    const { post } = openActionRegister();
    const row = (await screen.findByText('Fixture Person 1', { exact: true })).closest('tr');
    const pending = screen.getByText('Fixture Person 2', { exact: true }).closest('tr');
    expect(within(pending).queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();
    await browser.click(within(row).getByRole('button', { name: label, exact: true }));
    const form = within(await screen.findByRole('dialog', { name: label + ' License' }));
    const payload = { reason: 'Fixture lifecycle reason.' };
    if (label === 'Reassign') {
        await chooseRecipient(browser, form, 'New employee');
        await browser.click(form.getByRole('combobox', { name: 'New employee' }));
        const current = await form.findAllByRole('option', { name: /Fixture Person 1 -/ }).catch(() => []);
        for (const option of current) expect(option).toHaveAttribute('aria-disabled', 'true');
        await browser.click(form.getByRole('combobox', { name: 'New employee' }));
        payload.employeeId = 75;
        payload.effectiveDate = form.getByLabelText('Effective date').value;
    } else payload.revocationDate = form.getByLabelText('Revocation date').value;
    fireEvent.change(form.getByLabelText('Reason'), { target: { value: payload.reason } });
    await browser.click(form.getByRole('button', { name: label + ' License', exact: true }));
    expect(await screen.findByText('License ' + outcome + '. Effective ' + (payload.effectiveDate ?? payload.revocationDate) + ' (UTC).')).toBeVisible();
    expect(post).toHaveBeenCalledWith(path + endpoint, payload, { headers: { 'X-CSRF-Token': 'allocation-csrf' } });
    const old = (await screen.findByText('Fixture Person 1', { exact: true })).closest('tr');
    expect(within(old).getByText('Revoked', { exact: true })).toBeVisible();
    expect(within(old).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();

    await browser.click(screen.getByRole('button', { name: 'View updated allocation' }));
    const details = within(await screen.findByRole('dialog', { name: 'License allocation details' }));
    const timeline = within(await details.findByRole('region', { name: 'Allocation history' }));
    expect(timeline.getByText(history, { exact: true })).toBeVisible();
    expect(timeline.getByText(payload.reason)).toBeVisible();
    if (label === 'Reassign') expect(timeline.getByText('Previous allocation #1')).toBeVisible();
});

it('preserves form selections on a concurrent capacity conflict without refreshing the register', async () => {
    const browser = userEvent.setup();
    const { get, post, setPools } = openActionRegister({ beforeWrite: () => {
        setPools([{ ...actionPools[0], availableQuantity: 0, reservedQuantity: 4 }]);
        throw new ApiError('The pool has no available seats.', 409, 'LICENSE_POOL_FULL');
    } });
    await browser.click(await screen.findByRole('button', { name: 'Allocate License' }));
    const form = within(await screen.findByRole('dialog', { name: 'Allocate License' }));
    await choosePool(browser, form);
    await chooseRecipient(browser, form);
    fireEvent.change(form.getByLabelText('Reason'), { target: { value: 'Fixture reason.' } });
    await browser.click(form.getByRole('button', { name: 'Allocate License' }));
    expect(await form.findByRole('alert')).toHaveTextContent('The pool has no available seats.');
    expect(form.getByRole('combobox', { name: 'License pool' })).toHaveValue('Fixture open pool (2 available)');
    expect(form.getByRole('combobox', { name: 'Employee' }).value).toMatch(/Fixture Recipient/);
    expect(get.mock.calls.filter(([request]) => request === path)).toHaveLength(1);
    expect(form.getByLabelText('Reason')).toHaveValue('Fixture reason.');
    expect(screen.queryByText(/License allocated\. Effective/)).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
});

const workbookSubscription = { id: 39, subscriptionName: 'Claude Code', vendorName: 'Anthropic', status: 'active' };
const verifiedPool = { id: 51, licenseTypeName: 'Named User', eligible: true, availableQuantity: 2, purchasedQuantity: 8 };
const workbookRows = ['matched', 'matched', 'matched', 'unmatched', 'duplicate', 'inactive', 'already_allocated'].map((matchStatus, index) => ({
    sourceKey: index === 6 ? 'row-5' : 'row-' + (index + 1), employeeId: matchStatus === 'unmatched' ? null : 100 + index,
    employeeName: matchStatus === 'unmatched' ? null : 'Workbook Employee ' + (index + 1),
    email: 'workbook' + (index + 1) + '@example.test', departmentName: 'Engineering',
    divisionName: 'Technology', buhName: 'Fixture BUH', licenseTypeName: 'Named User',
    matchStatus, selectable: matchStatus === 'matched',
    flags: index === 6 ? ['already_allocated', 'duplicate'] : matchStatus === 'matched' ? [] : [matchStatus],
}));

async function openBulkDialog(browser) {
    await browser.click(await screen.findByRole('button', { name: 'Bulk Allocate Licenses', exact: true }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk Allocate Licenses' }));
    await dialog.findByRole('option', { name: /Claude Code.*Anthropic/ });
    await browser.selectOptions(dialog.getByLabelText('Source subscription'), '39');
    return dialog;
}

it('previews workbook matches for a Draft while keeping all allocation controls disabled', async () => {
    const browser = userEvent.setup();
    const { post } = openActionRegister({ actions: { ...allActions, bulkAllocate: true }, bulkPreview: {
        subscription: { ...workbookSubscription, status: 'draft' }, pools: [], pool: null, revision: 'draft-preview',
        rows: workbookRows.map(row => ({ ...row, licenseTypeName: null, selectable: false })),
        blocker: 'Workbook entries are grouped for review. Bulk allocation requires an Active subscription with an approved shared contract and verified seats.',
    } });
    const dialog = await openBulkDialog(browser);
    expect(await dialog.findByText('Workbook entries are grouped for review. Bulk allocation requires an Active subscription with an approved shared contract and verified seats.')).toBeVisible();
    const table = dialog.getByRole('table', { name: 'Source employee matches' });
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual([
        'Select', 'Employee', 'Email', 'Department', 'Division', 'BUH', 'License Type', 'Match Status',
    ]);
    expect(within(table).getByText('Unmatched', { exact: true })).toBeVisible();
    expect(within(table).getByText('Workbook entry row-4', { exact: true })).toBeVisible();
    expect(within(table).getAllByRole('checkbox').every(box => box.disabled)).toBe(true);
    expect(dialog.getByRole('button', { name: 'Confirm allocations' })).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
});

it('confirms only selected matched source rows within verified capacity and reloads the register', async () => {
    const browser = userEvent.setup();
    const { get, post } = openActionRegister({ actions: { ...allActions, bulkAllocate: true }, bulkPreview: {
        subscription: workbookSubscription, pools: [verifiedPool], pool: verifiedPool, revision: 'active-preview',
        rows: workbookRows, blocker: null,
    } });
    const dialog = await openBulkDialog(browser);
    expect(await dialog.findByText('2 of 8 purchased seats available.')).toBeVisible();
    for (const issue of ['Duplicate source match', 'Inactive employee', 'Already allocated']) {
        for (const flag of dialog.getAllByText(issue, { exact: true })) {
            expect(within(flag.closest('tr')).getByRole('checkbox')).toBeDisabled();
        }
    }
    const alreadyAllocated = dialog.getByText('Already allocated', { exact: true }).closest('tr');
    expect(within(alreadyAllocated).getByText('Duplicate source match', { exact: true })).toBeVisible();
    await browser.click(dialog.getByRole('checkbox', { name: 'Select Workbook Employee 1', exact: true }));
    await browser.click(dialog.getByRole('checkbox', { name: 'Select Workbook Employee 2', exact: true }));
    expect(dialog.getByRole('checkbox', { name: 'Select Workbook Employee 3', exact: true })).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Confirm allocations' })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Reason'), { target: { value: '  Workbook allocation verified.  ' } });
    await browser.click(dialog.getByRole('button', { name: 'Confirm allocations' }));
    expect(await screen.findByText('2 licenses allocated.')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith(bulkPath + '/confirm', { subscriptionId: 39, poolId: 51,
        revision: 'active-preview', sourceKeys: ['row-1', 'row-2'], reason: 'Workbook allocation verified.' },
        { headers: { 'X-CSRF-Token': 'allocation-csrf' } });
    expect(await screen.findByText('Workbook Employee 1', { exact: true })).toBeVisible();
    expect(get.mock.calls.filter(([request]) => request === path)).toHaveLength(2);
});

it('requires a refreshed preview before retrying a bulk confirmation conflict', async () => {
    const browser = userEvent.setup();
    const { get, post } = openActionRegister({ actions: { ...allActions, bulkAllocate: true },
        beforeWrite: () => { throw new ApiError('The preview changed.', 409, 'BULK_ALLOCATION_CONFLICT'); },
        bulkPreview: { subscription: workbookSubscription, pools: [verifiedPool], pool: verifiedPool, revision: 'active-preview',
            rows: workbookRows, blocker: null },
    });
    const dialog = await openBulkDialog(browser);
    await browser.click(await dialog.findByRole('checkbox', { name: 'Select Workbook Employee 1', exact: true }));
    fireEvent.change(dialog.getByLabelText('Reason'), { target: { value: 'Workbook allocation verified.' } });
    await browser.click(dialog.getByRole('button', { name: 'Confirm allocations' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The preview changed.');
    expect(dialog.getByRole('button', { name: 'Confirm allocations' })).toBeDisabled();
    await browser.click(dialog.getByRole('button', { name: 'Refresh preview' }));
    expect(await dialog.findByRole('checkbox', { name: 'Select Workbook Employee 1', exact: true })).not.toBeChecked();
    expect(dialog.getByLabelText('Reason')).toHaveValue('Workbook allocation verified.');
    expect(get.mock.calls.filter(([request]) => request === bulkPath + '/preview')).toHaveLength(2);
    expect(post).toHaveBeenCalledTimes(1);
});
