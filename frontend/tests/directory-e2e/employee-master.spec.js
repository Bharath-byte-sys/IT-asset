import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { employeeDirectoryFixture } from '../employee-directory-fixture.js';

const user = { id: '900', email: 'test-admin@example.test', displayName: 'Employee Test Admin', role: 'admin' };
const employeePage = '/dashboard/admin/organization/employees';
const capabilities = ['dashboard.admin.view', 'employees.view', 'users.manage', 'licenses.view'];
const actions = { add: true, edit: true, deactivate: true, activate: true, markExited: true, transfer: true, import: true };
const east = { id: 1, buhName: 'East Unit', status: 'Active' };
const west = { id: 2, buhName: 'West Unit', status: 'Active' };
const delivery = { id: 11, divisionName: 'Delivery Division', buh: east };
const production = { id: 12, divisionName: 'Production Division', buh: west };
const projects = { id: 21, departmentName: 'Projects', division: delivery, buh: east, employeeEligible: true };
const studio = { id: 22, departmentName: 'Studio', division: production, buh: west, employeeEligible: true };
const closed = { id: 23, departmentName: 'Closed Department', division: production, buh: west, employeeEligible: false };
const departments = [projects, studio, closed];
const manager = { id: 1, employeeCode: 'EMP-001', fullName: 'Avery Manager', workEmail: 'manager-fixture@example.test', employmentStatus: 'active',
    isActive: true, department: projects, division: delivery, buh: east };
const today = '2026-11-27';
const originalPeriod = { id: 1, department: projects, division: delivery, buh: east,
    effectiveFrom: today, effectiveTo: null, status: 'current', source: 'creation' };
const savedTransfer = { ...originalPeriod, id: 2, department: studio, division: production, buh: west,
    reason: 'Studio coverage', source: 'transfer', actorName: 'Employee Test Admin' };
const activeLicense = { id: 32, subscriptionName: 'Sample Editor', vendorName: 'Vendor', productName: 'Editor',
    licenseTypeName: 'Named user', seatNumber: 5, status: 'allocated', effectiveDate: today, allocatedAt: today };

async function fixture(page, onImport, additionalManagers = []) {
    const employees = [manager];
    const managerChoices = () => [...employees, ...additionalManagers]
        .filter(item => item.isActive && !item.archivedAt && !item.exitDate);
    const managerById = id => managerChoices().find(item => item.id === id) ?? null;
    const writes = [];
    let periods = [originalPeriod];
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.replace('/api/v1', '');
        const method = request.method();
        const params = Object.fromEntries(url.searchParams);
        const ok = (json, status = 200) => route.fulfill({ json, status });
        if (path === '/auth/me') return ok({ user, passwordChangeRequired: false });
        if (path === '/auth/csrf') return ok({ csrfToken: 'fixture-token' });
        if (path === '/dashboards/admin') return ok({ user, role: 'admin', capabilities });
        if (path === '/notifications') return ok({ items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } });
        if (path === '/org/buh') return ok({ items: [east, west] });
        if (path === '/org/divisions') return ok({ items: [delivery, production] });
        if (path === '/org/departments') return ok({ items: departments });
        if (path === '/employees' && method === 'GET') return ok(employeeDirectoryFixture(employees, actions, params));
        if (path === '/employees/managers') {
            const items = managerChoices().filter(item => params.excludeId !== String(item.id)
                && [item.fullName, item.employeeCode, item.workEmail].some(value => value.toLowerCase().includes((params.q ?? '').toLowerCase())));
            const page = Number(params.page);
            return ok(page ? { items: items.slice((page - 1) * 25, page * 25),
                pagination: { page, hasNext: items.length > page * 25 } } : { items });
        }
        if (path.startsWith('/employees/import/') && onImport) return onImport(route, path, params, employees);
        if (method !== 'GET') expect(request.headers()['x-csrf-token']).toBe('fixture-token');
        const body = method === 'GET' ? undefined : request.postDataJSON();
        if (path === '/employees' && method === 'POST') {
            const department = departments.find(item => item.id === body.departmentId);
            const item = { ...body, id: 2, isActive: body.employmentStatus === 'active', department,
                buh: department.buh, division: department.division, reportingManager: managerById(body.reportingManagerId) };
            employees.push(item);
            writes.push([path, body]);
            return ok({ item }, 201);
        }
        const employee = employees[1];
        const history = { currentDate: today, earliestEffectiveDate: today, items: periods };
        if (path === '/employees/2/organization-history') return ok(history);
        if (path === '/employees/2' && method === 'GET') {
            return ok({ item: { ...employee, organizationHistory: history,
                allocations: { active: [{ ...activeLicense, pendingDeallocation: Boolean(employee.exitDate) }],
                    history: [{ ...activeLicense, id: 29, status: 'revoked', revokedAt: today }] } } });
        }
        if (method === 'PUT' && path === '/employees/2') {
            Object.assign(employee, body);
            if ('reportingManagerId' in body) employee.reportingManager = managerById(body.reportingManagerId);
        } else if (path === '/employees/2/deactivate') Object.assign(employee, { employmentStatus: 'inactive', isActive: false });
        else if (path === '/employees/2/activate') Object.assign(employee, { employmentStatus: 'active', isActive: true });
        else if (path === '/employees/2/transfer') {
            Object.assign(employee, { department: studio, buh: west, division: production });
            periods = [savedTransfer, { ...originalPeriod, effectiveTo: today, status: 'closed' }];
        } else if (path === '/employees/2/exit') {
            Object.assign(employee, { exitDate: body.exitDate, exitRemarks: body.remarks, employmentStatus: 'exited', isActive: false });
            writes.push([path, body]);
            return ok({ item: { employeeId: 2, exitDate: body.exitDate, flaggedAllocations: 1 } });
        } else throw new Error('Unexpected employee fixture request ' + method + ' ' + path);
        writes.push([path, body]);
        return ok({ item: employee });
    });
    return { employees, writes };
}

test('manages employee details, derived transfer destination, deactivation and explicit exit', async ({ page }) => {
    const { writes } = await fixture(page);
    await page.goto(employeePage);
    await expect(page.getByRole('columnheader', { name: 'Employee', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add Employee', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add employee', exact: true });
    await add.getByLabel('Employee ID', { exact: true }).fill('00042');
    await add.getByLabel('Employee Name', { exact: true }).fill('Jamie Worker');
    await add.getByLabel('Official Email', { exact: true }).fill('jamie@example.test');
    await add.getByLabel('Designation', { exact: true }).fill('Engineer');
    const buh = add.getByRole('combobox', { name: 'BUH', exact: true });
    const division = add.getByRole('combobox', { name: 'Division', exact: true });
    const department = add.getByRole('combobox', { name: 'Department', exact: true });
    await expect(department.getByRole('option', { name: /Closed Department/ })).toHaveCount(0);
    await buh.selectOption('1');
    await expect(division.locator('option[value="12"]')).toHaveCount(0);
    await division.selectOption('11');
    await department.selectOption('21');
    await buh.selectOption('2');
    await expect(division).toHaveValue('');
    await expect(department).toHaveValue('');
    await buh.selectOption('');
    await department.selectOption('21');
    await expect(division).toHaveValue('11');
    await expect(buh).toHaveValue('1');
    const reportingManager = add.getByRole('combobox', { name: 'Reporting Manager', exact: true });
    await expect(add.getByLabel('Search reporting managers', { exact: true })).toHaveCount(0);
    await reportingManager.click();
    const managerOption = add.getByRole('option', { name: 'Avery Manager (EMP-001)', exact: true });
    await expect(managerOption).toBeVisible();
    for (const query of ['Avery', 'EMP-001', 'manager-fixture@example.test']) {
        const searched = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.pathname.endsWith('/employees/managers') && url.searchParams.get('q') === query;
        });
        await reportingManager.fill(query);
        await searched;
        await expect(managerOption).toBeVisible();
    }
    await managerOption.click();
    await add.getByRole('button', { name: 'Save employee' }).click();
    await expect(page.getByText('Employee created.', { exact: true })).toBeVisible();
    expect(writes[0]).toEqual(['/employees', { employeeCode: '00042', fullName: 'Jamie Worker',
        workEmail: 'jamie@example.test', departmentId: 21, divisionId: 11, buhId: 1,
        designation: 'Engineer', reportingManagerId: 1, employmentStatus: 'active' }]);
    const employee = page.getByRole('row').filter({ has: page.getByText('00042', { exact: true }) });
    await expect(employee.getByText('jamie@example.test', { exact: true })).toBeVisible();
    await expect(employee.getByRole('cell')).toHaveCount(6);

    await employee.getByRole('button', { name: 'Edit Jamie Worker' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit employee', exact: true });
    await expect(edit.getByRole('combobox', { name: 'BUH', exact: true })).toHaveValue('1');
    await expect(edit.getByRole('combobox', { name: 'Division', exact: true })).toHaveValue('11');
    await expect(edit.getByRole('combobox', { name: 'Department', exact: true })).toHaveValue('21');
    await expect(edit.getByRole('combobox', { name: 'Reporting Manager', exact: true })).toHaveValue('Avery Manager (EMP-001)');
    await edit.getByLabel('Designation', { exact: true }).fill('Senior Engineer');
    await edit.getByRole('button', { name: 'Save employee' }).click();
    await expect(edit).toHaveCount(0);
    // Designation is saved but no longer shown in the directory table.
    await expect(employee.getByText('Senior Engineer')).toHaveCount(0);
    expect(writes[1]).toEqual(['/employees/2', { fullName: 'Jamie Worker', workEmail: 'jamie@example.test',
        designation: 'Senior Engineer', reportingManagerId: 1 }]);

    await employee.getByRole('button', { name: 'Transfer Jamie Worker' }).click();
    const transfer = page.getByRole('dialog', { name: 'Transfer employee' });
    await expect(transfer.getByRole('option', { name: /Projects|Closed Department/ })).toHaveCount(0);
    await transfer.getByRole('combobox', { name: 'New department' }).selectOption('22');
    await expect(transfer.getByText('West Unit', { exact: true })).toBeVisible();
    await expect(transfer.getByText('Production Division', { exact: true })).toBeVisible();
    await transfer.getByLabel('Transfer reason').fill('Studio coverage');
    await transfer.getByRole('button', { name: 'Review transfer' }).click();
    await transfer.getByRole('button', { name: 'Confirm transfer' }).click();
    await expect(employee.getByRole('cell', { name: 'Studio', exact: true })).toBeVisible();
    expect(writes[2][1]).toEqual({ departmentId: 22, expectedDepartmentId: 21, divisionId: 12, buhId: 2,
        effectiveDate: today, reason: 'Studio coverage' });

    await employee.getByRole('button', { name: 'View Jamie Worker' }).click();
    const details = page.getByRole('dialog', { name: 'Employee details' });
    await expect(details.getByRole('region', { name: 'Organization History' }).getByText('Studio coverage')).toBeVisible();
    await expect(details.getByRole('heading', { name: 'Active license allocations' })).toBeVisible();
    await expect(details.getByRole('heading', { name: 'Historical license allocations' })).toBeVisible();
    await expect(details.getByRole('cell', { name: 'Revoked', exact: true })).toBeVisible();
    await details.getByRole('button', { name: 'Close employee details' }).click();

    await employee.getByRole('button', { name: 'Deactivate Jamie Worker' }).click();
    const deactivate = page.getByRole('dialog', { name: 'Deactivate employee' });
    await deactivate.getByLabel('Deactivation reason').fill('Employee on leave.');
    await deactivate.getByRole('button', { name: 'Deactivate', exact: true }).click();
    await expect(employee.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Filter by employment status' }).selectOption('inactive');
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await employee.getByRole('button', { name: 'Activate Jamie Worker' }).click();
    await page.getByRole('dialog', { name: 'Activate employee' }).getByRole('button', { name: 'Activate', exact: true }).click();
    await expect(page.getByText('No records match these filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    await page.getByRole('combobox', { name: 'Sort direction' }).selectOption('desc');
    await expect(page.locator('tbody tr').first()).toContainText('Jamie Worker');

    await employee.getByRole('button', { name: 'Mark Jamie Worker exited' }).click();
    const exit = page.getByRole('dialog', { name: 'Mark Exited' });
    await exit.getByLabel('Exit date').fill(today);
    await exit.getByLabel('Remarks').fill('Confirmed exit');
    await exit.getByRole('button', { name: 'Confirm exit' }).click();
    await expect(employee.getByRole('cell', { name: 'Exited', exact: true })).toBeVisible();
    await expect(page.getByText('Employee exit recorded. Outstanding licenses are in Exit Queue.')).toBeVisible();
    expect(writes.slice(-3)).toEqual([
        ['/employees/2/deactivate', { reason: 'Employee on leave.' }], ['/employees/2/activate', {}],
        ['/employees/2/exit', { exitDate: today, remarks: 'Confirmed exit' }],
    ]);
});

test('finds managers across the full active directory and preserves or clears the saved selection after refresh', async ({ page }) => {
    const candidates = Array.from({ length: 72 }, (_, index) => ({ ...manager, id: index + 100,
        employeeCode: 'MGR-' + index, fullName: 'Manager Candidate ' + index, workEmail: 'candidate-' + index + '@example.test',
        department: studio, division: production, buh: west }));
    const unavailable = [
        { ...manager, id: 712, employeeCode: 'SMP0001', archivedAt: today },
        { ...manager, id: 713, employeeCode: 'INACTIVE-1', isActive: false },
        { ...manager, id: 714, employeeCode: 'EXITED-1', exitDate: today },
    ];
    const { writes } = await fixture(page, undefined, [...candidates, ...unavailable]);
    const selected = candidates.at(-1);
    const selectedLabel = selected.fullName + ' (' + selected.employeeCode + ')';
    await page.goto(employeePage);
    await page.getByRole('button', { name: 'Add Employee', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add employee', exact: true });
    await add.getByLabel('Employee ID', { exact: true }).fill('00042');
    await add.getByLabel('Employee Name', { exact: true }).fill('Jamie Worker');
    await add.getByLabel('Official Email', { exact: true }).fill('jamie@example.test');
    await add.getByRole('combobox', { name: 'Department', exact: true }).selectOption('21');
    const addManager = add.getByRole('combobox', { name: 'Reporting Manager', exact: true });
    await addManager.click();
    const options = add.getByRole('listbox').getByRole('option');
    await expect(options).toHaveCount(candidates.length + 1);
    await expect(add.getByRole('option', { name: /SMP0001|INACTIVE-1|EXITED-1/ })).toHaveCount(0);
    await add.getByRole('option', { name: selectedLabel, exact: true }).click();
    await add.getByRole('button', { name: 'Save employee' }).click();
    await expect(add).toHaveCount(0);
    expect(writes[0][1].reportingManagerId).toBe(selected.id);

    await page.reload();
    await page.getByRole('button', { name: 'Edit Jamie Worker' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit employee', exact: true });
    await expect(edit.getByLabel('Search reporting managers', { exact: true })).toHaveCount(0);
    const editManager = edit.getByRole('combobox', { name: 'Reporting Manager', exact: true });
    await expect(editManager).toHaveValue(selectedLabel);
    await editManager.click();
    await expect(edit.getByRole('option', { name: selectedLabel, exact: true })).toHaveCount(1);
    await expect(edit.getByRole('option', { name: /Jamie Worker/ })).toHaveCount(0);
    await edit.getByRole('option', { name: 'Clear reporting manager', exact: true }).click();
    await expect(editManager).toHaveValue('');
    await edit.getByRole('button', { name: 'Save employee' }).click();
    await expect(edit).toHaveCount(0);
    expect(writes[1][1].reportingManagerId).toBeNull();

    await page.reload();
    await page.getByRole('button', { name: 'Edit Jamie Worker' }).click();
    await expect(editManager).toHaveValue('');
});

const csvType = 'text/csv';
const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const headers = ['Employee ID', 'Employee Name', 'Official Email', 'Department ID'];
const validRow = { rowNumber: 2, employeeCode: 'NEW-2', fullName: 'Import Candidate', workEmail: 'candidate@example.test',
    departmentId: 21, organization: { departmentName: 'Projects' }, valid: true, errors: [] };
const badRow = { ...validRow, rowNumber: 3, employeeCode: manager.employeeCode, fullName: 'Duplicate Candidate', valid: false,
    errors: [{ field: 'employeeCode', message: 'Employee ID already exists.' }] };

test('downloads CSV and XLSX templates and previews and confirms only reviewed valid rows', async ({ page }) => {
    const require = createRequire(import.meta.url);
    const { Workbook } = require('../../../backend/node_modules/exceljs');
    const workbook = new Workbook();
    workbook.addWorksheet('Employees').addRows([headers, [validRow.employeeCode, validRow.fullName, validRow.workEmail, 21],
        [badRow.employeeCode, badRow.fullName, badRow.workEmail, 21]]);
    const xlsx = Buffer.from(await workbook.xlsx.writeBuffer());
    const csv = Buffer.from(headers.join(',') + '\r\n' + [validRow.employeeCode, validRow.fullName, validRow.workEmail, 21].join(',')
        + '\r\n' + [badRow.employeeCode, badRow.fullName, badRow.workEmail, 21].join(','));
    const requests = [];
    const { employees } = await fixture(page, async (route, path, params, records) => {
        if (path === '/employees/import/template') {
            const isCsv = params.format === 'csv';
            return route.fulfill({ contentType: isCsv ? csvType : workbookType, body: isCsv ? Buffer.from(headers.join(',')) : xlsx });
        }
        const request = route.request();
        expect(request.headers()['x-csrf-token']).toBe('fixture-token');
        const contentType = request.headers()['content-type'];
        const raw = request.postDataBuffer();
        expect(raw).toEqual(contentType === csvType ? csv : xlsx);
        const sha256 = createHash('sha256').update(raw).digest('hex');
        requests.push({ path, contentType, params, sha256 });
        const duplicate = records.some(employee => employee.employeeCode === validRow.employeeCode);
        const rows = duplicate
            ? [{ ...validRow, valid: false, errors: badRow.errors }, badRow] : [validRow, badRow];
        const result = { rows, sha256, totalRows: 2, validCount: duplicate ? 0 : 1, invalidCount: duplicate ? 2 : 1 };
        if (path.endsWith('/confirm')) {
            expect(params).toEqual({ sha256, rows: '2' });
            records.push({ ...validRow, id: 2, department: projects, division: delivery, buh: east,
                isActive: true, employmentStatus: 'active' });
            return route.fulfill({ json: { ...result, rows: [{ ...validRow, imported: true }, { ...badRow, imported: false }],
                importedCount: 1, skippedCount: 1 } });
        }
        return route.fulfill({ json: result });
    });
    await page.goto(employeePage);
    await page.getByRole('button', { name: 'Import employees', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import employees' });
    for (const [label, filename, firstBytes] of [['CSV template', 'employee-import-template.csv', 'Employee ID'],
        ['Excel template', 'employee-import-template.xlsx', 'PK']]) {
        const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: label }).click()]);
        expect(download.suggestedFilename()).toBe(filename);
        expect((await readFile(await download.path())).subarray(0, firstBytes.length).toString()).toBe(firstBytes);
    }
    await dialog.getByText('Look up department IDs').click();
    await expect(dialog.getByRole('cell', { name: '21', exact: true })).toBeVisible();
    const file = dialog.getByLabel('Employee import file');
    await file.setInputFiles({ name: 'staff.csv', mimeType: csvType, buffer: csv });
    await dialog.getByRole('button', { name: 'Preview file' }).click();
    await expect(dialog.getByText('1 valid, 1 invalid.', { exact: false })).toBeVisible();
    expect(employees).toHaveLength(1);
    await dialog.getByRole('button', { name: 'Invalid rows (1)' }).click();
    await expect(dialog.getByText('Employee ID already exists.')).toBeVisible();
    await expect(dialog.getByText('Import Candidate', { exact: true })).toHaveCount(0);
    const [errors] = await Promise.all([page.waitForEvent('download'),
        dialog.getByRole('button', { name: 'Download error report' }).click()]);
    expect(errors.suggestedFilename()).toBe('employee-import-errors.csv');
    expect(await readFile(await errors.path(), 'utf8')).toContain('"3","employeeCode","Employee ID already exists."');
    await file.setInputFiles({ name: 'staff.xlsx', mimeType: workbookType, buffer: xlsx });
    await expect(dialog.getByRole('button', { name: /Confirm import/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Preview file' }).click();
    await dialog.getByRole('button', { name: 'Confirm import (1)', exact: true }).click();
    await expect(dialog.getByText('1 imported, 1 skipped.', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText(validRow.employeeCode, { exact: true })).toBeVisible();
    expect(requests.map(entry => [entry.path, entry.contentType])).toEqual([
        ['/employees/import/preview', csvType], ['/employees/import/preview', workbookType], ['/employees/import/confirm', workbookType],
    ]);
    await page.getByRole('button', { name: 'Import employees', exact: true }).click();
    await dialog.getByLabel('Employee import file').setInputFiles({ name: 'staff.xlsx', mimeType: workbookType, buffer: xlsx });
    await dialog.getByRole('button', { name: 'Preview file' }).click();
    await expect(dialog.getByText('0 valid, 2 invalid.', { exact: false })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Confirm import (0)', exact: true })).toBeDisabled();
    expect(employees).toHaveLength(2);
});
