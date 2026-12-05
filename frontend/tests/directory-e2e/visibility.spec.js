import { test, expect } from '@playwright/test';
import { employeeDirectoryFixture } from '../employee-directory-fixture.js';

// Synthetic API fixtures only. Never use real Employee Codes or Admin credentials here.
const user = { id: '1', email: 'synthetic-admin@example.test', displayName: 'Synthetic Admin', role: 'admin' };
const divisions = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, divisionName: 'Synthetic Division ' + (i + 1) }));
const buhs = divisions.map((division, i) => ({
  id: i + 1, buhCode: 'SYN-BUH-' + (i + 1), buhName: 'Synthetic Unit ' + (i + 1),
  headEmployee: { id: i + 120, employeeCode: 'SYN-EMP-' + (i + 120), fullName: 'Synthetic Employee ' + (i + 120) },
  headDivision: { id: 100 + i, divisionName: 'Head Employment Division ' + (i + 1) },
  divisions: [{ ...division, departmentCount: 5, employeeCount: 18 }],
  status: i === 6 ? 'Inactive' : 'Active',
}));
const departments = Array.from({ length: 35 }, (_, i) => ({
  id: i + 1, departmentName: 'Synthetic Department ' + (i + 1), division: divisions[i % 7], buh: buhs[i % 7],
}));
const employees = Array.from({ length: 126 }, (_, i) => {
  const department = departments[i % 35];
  return { id: i + 1, employeeCode: 'SYN-EMP-' + String(i + 1).padStart(3, '0'), fullName: 'Synthetic Employee ' + (i + 1), buh: department.buh, division: department.division, department, isActive: true };
});
const home = '/dashboard/admin/organization/';
const buhColumns = ['BUH Head Employee Code', 'Assigned BUH Head', 'Head\u2019s Division', 'Status', 'Actions'];

async function fixture(page, mode = 'normal', editable = false, buhRecords = buhs) {
  const hidden = mode !== 'normal';
  const parent = buh => buh ? { id: buh.id, buhCode: hidden ? null : buh.buhCode, buhName: buh.buhName, status: buh.status } : null;
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    let body;
    if (path === '/auth/me') body = { user, passwordChangeRequired: false, ...(mode === 'preview' ? { developmentPreview: true } : {}), ...(mode === 'development-passwords' ? { employeeCodesHidden: true } : {}) };
    else if (path === '/dashboards/admin') body = { user, role: 'admin', capabilities: ['dashboard.admin.view', 'employees.view'] };
    else if (path === '/notifications') body = { items: [], unreadCount: 0, availableTypes: [],
      configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
      pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } };
    else if (path.startsWith('/org/buh')) {
      const items = buhRecords.map(buh => ({
        ...buh,
        buhCode: hidden ? null : buh.buhCode,
        headEmployee: hidden ? { id: buh.headEmployee.id, fullName: buh.headEmployee.fullName } : buh.headEmployee,
      }));
      const actions = { view: true, edit: !hidden && editable };
      body = path === '/org/buh' ? { items, actions } : { item: items.find(b => String(b.id) === path.split('/').at(-1)), actions };
    } else if (path === '/org/divisions') {
      body = { items: divisions.map((d, i) => ({ ...d, buh: parent(buhs[i]) })), actions: { view: true, edit: !hidden && editable } };
    } else if (path === '/org/departments') {
      body = { items: departments.filter(d => (!url.searchParams.has('buhId') || String(d.buh.id) === url.searchParams.get('buhId')) && (!url.searchParams.has('divisionId') || String(d.division.id) === url.searchParams.get('divisionId'))).map(d => ({ ...d, buh: parent(d.buh) })) };
    } else if (path === '/employees' || /^\/employees\/\d+$/u.test(path)) {
      const items = employees.map(e => ({ ...e, employeeCode: hidden ? null : e.employeeCode,
        buh: parent(e.buh), department: { id: e.department.id, departmentName: e.department.departmentName } }));
      body = path === '/employees' ? employeeDirectoryFixture(items, {}, Object.fromEntries(url.searchParams))
        : { item: items.find(employee => path.endsWith('/' + employee.id)) };
    } else throw new Error('Unexpected fixture endpoint: ' + path);
    await route.fulfill({ json: body });
  });
}

function pageControls(page) {
  const navigation = page.getByRole('navigation', { name: 'Pagination', exact: true });
  return {
    navigation,
    previous: navigation.getByRole('button', { name: 'Previous', exact: true }),
    next: navigation.getByRole('button', { name: 'Next', exact: true }),
    number: value => navigation.getByRole('button', { name: 'Page ' + value, exact: true }),
  };
}

async function expectNoPagination(page) {
  await expect(page.locator('.pagination')).toHaveCount(0);
}

async function expectEmployeePage(page, records, number) {
  const start = (number - 1) * 15;
  const expected = records.slice(start, start + 15);
  await expect(page.locator('tbody tr td:first-child .employee-identity__code')).toHaveText(expected.map(record => record.employeeCode));
  if (records.length <= 15) {
    await expectNoPagination(page);
    return;
  }
  const range = 'Showing ' + (start + 1) + '\u2013' + (start + expected.length) + ' of ' + records.length;
  await expect(page.getByText(range, { exact: true })).toBeVisible();
  const pagination = pageControls(page);
  await expect(pagination.number(number)).toHaveAttribute('aria-current', 'page');
  const totalPages = Math.ceil(records.length / 15);
  const numberCount = Math.min(totalPages, 3);
  const firstNumber = Math.max(1, Math.min(number - 1, totalPages - numberCount + 1));
  const visibleNumbers = Array.from({ length: numberCount }, (_, index) => String(firstNumber + index));
  await expect(pagination.navigation.getByRole('button', { name: /^Page [0-9]+$/ })).toHaveText(visibleNumbers);
}

async function expectBuhColumns(page) {
  const table = page.getByRole('table', { name: 'BUH directory', exact: true });
  await expect(table.getByRole('columnheader')).toHaveText(buhColumns);
  const aligned = await table.evaluate(element => {
    const headers = [...element.tHead.rows[0].cells].map(cell => cell.getBoundingClientRect());
    return [...element.tBodies[0].rows].every(row =>
      row.cells.length === headers.length && [...row.cells].every((cell, index) => {
        const { left, width } = cell.getBoundingClientRect();
        return Math.abs(left - headers[index].left) < 1 && Math.abs(width - headers[index].width) < 1;
      }));
  });
  expect(aligned, 'BUH header and row columns line up').toBe(true);
}

async function expectBuhPresentation(page, editable = false) {
  const table = page.getByRole('table', { name: 'BUH directory', exact: true });
  const layout = await table.locator('tbody tr').evaluateAll(rows => rows.map(row => {
    const headers = [...row.closest('table').tHead.rows[0].cells].map(cell => cell.textContent);
    const statusCell = row.cells[headers.indexOf('Status')];
    const badge = statusCell.firstElementChild;
    const statusBox = statusCell.getBoundingClientRect();
    const badgeBox = badge.getBoundingClientRect();
    const statusText = document.createRange();
    statusText.selectNodeContents(badge);
    const actionCell = row.cells[headers.indexOf('Actions')];
    const buttons = [...actionCell.querySelectorAll('button')].map(button => {
      const icon = button.querySelector('svg');
      const { top, right, left, height } = button.getBoundingClientRect();
      return {
        label: button.textContent.trim(),
        icon: icon?.getAttribute('class'),
        iconHidden: icon?.getAttribute('aria-hidden'),
        iconWidth: icon?.getBoundingClientRect().width,
        top, right, left, height,
      };
    });

    return {
      oneLine: getComputedStyle(badge).whiteSpace === 'nowrap' && statusText.getClientRects().length === 1,
      centered: Math.abs(badgeBox.left + badgeBox.right - statusBox.left - statusBox.right) < 2
        && Math.abs(badgeBox.top + badgeBox.bottom - statusBox.top - statusBox.bottom) < 2,
      badgeHeight: badgeBox.height,
      actionCellDisplay: getComputedStyle(actionCell).display,
      buttons,
    };
  }));

  expect(layout.length).toBeGreaterThan(0);
  for (const { oneLine, centered, badgeHeight, actionCellDisplay, buttons } of layout) {
    expect(oneLine, 'BUH status stays on one line').toBe(true);
    expect(centered, 'BUH status is centered inside its cell').toBe(true);
    expect(badgeHeight).toBeCloseTo(layout[0].badgeHeight);
    expect(actionCellDisplay).toBe('table-cell');
    expect(buttons.map(button => button.label)).toEqual(editable ? ['View', 'Edit'] : ['View']);
    for (const [index, button] of buttons.entries()) {
      expect(button.icon).toContain(index === 0 ? 'lucide-eye' : 'lucide-pencil');
      expect(button.iconHidden).toBe('true');
      expect(button.iconWidth).toBeGreaterThanOrEqual(16);
      expect(button.iconWidth).toBeLessThanOrEqual(18);
      expect(button.height).toBeGreaterThanOrEqual(36);
      expect(button.height).toBeLessThanOrEqual(44);
    }
    if (editable) {
      const [view, edit] = buttons;
      expect(edit.top).toBeCloseTo(view.top);
      expect(edit.height).toBeCloseTo(view.height);
      expect(edit.left - view.right).toBeGreaterThanOrEqual(9);
      expect(edit.left - view.right).toBeLessThanOrEqual(13);
    }
  }
}

async function expectNoPageOverflow(page) {
  const layout = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
    outside: [...document.querySelectorAll('nav[aria-label="Pagination"] button')]
      .filter(button => {
        if (!button.getClientRects().length) return false;
        const { left, right } = button.getBoundingClientRect();
        return left < -1 || right > window.innerWidth + 1;
      }).map(button => button.getAttribute('aria-label') ?? button.textContent.trim()),
  }));
  expect(layout.documentWidth, 'Document width').toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.outside, 'Pagination controls outside the viewport').toEqual([]);
}

for (const width of [1440, 768, 375]) {
  test('normal Admin can page through synthetic codes and use filters, details and theme at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    await page.goto(home + 'buh');
    await expect(page.locator('tbody tr')).toHaveCount(7);
    await expectNoPagination(page);
    await expectNoPageOverflow(page);
    await expectBuhColumns(page);
    await expectBuhPresentation(page);
    for (const [index, buh] of buhs.entries()) {
      const row = page.locator('tbody tr').nth(index);
      await expect(row.getByRole('cell')).toHaveText([
        buh.headEmployee.employeeCode, buh.headEmployee.fullName, buh.headDivision.divisionName, buh.status, 'View',
      ]);
      await expect(row.getByRole('cell', { name: buh.buhCode, exact: true })).toHaveCount(0);
    }
    await page.getByRole('combobox', { name: 'Filter by status' }).selectOption('Inactive');
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await page.getByRole('combobox', { name: 'Filter by status' }).selectOption('');
    await expect(page).toHaveURL(url => !url.searchParams.has('status'));
    await page.getByRole('searchbox', { name: 'BUH code, head name or employee code' }).fill('syn-buh-1');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).toHaveURL(url => url.searchParams.get('q') === 'syn-buh-1' && !url.searchParams.has('status'));
    await expect(page.getByRole('button', { name: 'View SYN-BUH-1', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.getByRole('searchbox', { name: 'BUH code, head name or employee code' })).toHaveValue('syn-buh-1');
    await expectBuhColumns(page);
    const viewBuh = page.getByRole('button', { name: 'View SYN-BUH-1', exact: true });
    await viewBuh.focus();
    await expect(viewBuh).toBeFocused();
    await page.keyboard.press('Enter');
    const details = page.getByRole('dialog', { name: 'BUH details' });
    await expect(details.getByText('SYN-BUH-1', { exact: true })).toBeVisible();
    await expect(details.getByText('SYN-EMP-120', { exact: true })).toBeVisible();
    await expect(details.getByText('Head Employment Division 1', { exact: true })).toBeVisible();
    await details.getByText('Synthetic Division 1', { exact: true }).click();
    await expect(details.getByText('Synthetic Department 1', { exact: true })).toBeVisible();
    await details.getByText('Synthetic Department 1', { exact: true }).click();
    await expect(details.getByText('Synthetic Employee 1', { exact: true })).toBeVisible();
    await details.getByRole('link', { name: 'View all employees' }).click();
    const buhEmployees = employees.filter(employee => employee.buh.id === 1);
    await expectEmployeePage(page, buhEmployees, 1);
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    await expect(page).toHaveURL(/\/organization\/employees$/);
    await expectEmployeePage(page, employees, 1);
    await expectNoPageOverflow(page);
    const first = page.getByRole('row').filter({ has: page.getByText('SYN-EMP-001', { exact: true }) });
    await expect(first.getByText('Synthetic Employee 1', { exact: true })).toBeVisible();
    for (const value of ['Synthetic Unit 1', 'Synthetic Division 1', 'Synthetic Department 1']) await expect(first.getByRole('cell', { name: value, exact: true })).toBeVisible();
    const view = first.getByRole('button', { name: 'View Synthetic Employee 1', exact: true });
    await view.click();
    const employeeDetails = page.getByRole('dialog', { name: 'Employee details' });
    await expect(employeeDetails.getByText('SYN-EMP-001', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(employeeDetails).toHaveCount(0);
    await expect(view).toBeFocused();

    const pagination = pageControls(page);
    await expect(pagination.number(1)).toHaveCSS('background-color', 'rgb(185, 25, 48)');
    await expect(pagination.previous).toBeDisabled();
    await expect(pagination.next).toBeEnabled();
    for (let number = 2; number <= 9; number++) {
      await pagination.next.click();
      await expectEmployeePage(page, employees, number);
    }
    await expect(pagination.next).toBeDisabled();
    await expect(pagination.previous).toBeEnabled();
    await pagination.previous.click();
    await expectEmployeePage(page, employees, 8);
    await pagination.number(9).click();
    await expectEmployeePage(page, employees, 9);

    const search = page.getByRole('searchbox', { name: 'Employee name, ID or email' });
    const submitSearch = page.getByRole('button', { name: 'Search', exact: true });
    await search.fill('synthetic employee');
    await submitSearch.click();
    await expect(page).toHaveURL(/[?&]q=/);
    await expectEmployeePage(page, employees, 1);
    await search.fill('synthetic employee 12');
    await submitSearch.click();
    const searchedEmployees = employees.filter(employee => employee.fullName.startsWith('Synthetic Employee 12'));
    expect(searchedEmployees).toHaveLength(8);
    await expectEmployeePage(page, searchedEmployees, 1);
    await search.fill('syn-emp-126');
    await submitSearch.click();
    await expectEmployeePage(page, [employees.at(-1)], 1);
    await page.reload();
    await expectEmployeePage(page, [employees.at(-1)], 1);
    await search.fill('no such employee');
    await submitSearch.click();
    await expect(page.locator('tbody tr')).toHaveCount(0);
    await expectNoPagination(page);
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    await expect(page).toHaveURL(/\/organization\/employees$/);
    await expect(search).toHaveValue('');
    await expectEmployeePage(page, employees, 1);

    await pagination.next.click();
    await expectEmployeePage(page, employees, 2);
    const buhFilter = page.getByRole('combobox', { name: 'Filter by BUH' });
    await buhFilter.selectOption('1');
    await expectEmployeePage(page, buhEmployees, 1);
    await pagination.number(2).click();
    await expectEmployeePage(page, buhEmployees, 2);
    await expect(buhFilter).toHaveValue('1');
    await expect(pagination.next).toBeDisabled();
    await page.getByRole('combobox', { name: 'Filter by division' }).selectOption('1');
    await expect(page).toHaveURL(/divisionId=1/);
    await expectEmployeePage(page, buhEmployees, 1);
    await page.getByRole('combobox', { name: 'Filter by department' }).selectOption('1');
    await expectEmployeePage(page, buhEmployees.filter(employee => employee.department.id === 1), 1);
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    await expectEmployeePage(page, employees, 1);
    const darkMode = page.getByRole('button', { name: 'Dark mode', exact: true });
    await darkMode.click();
    await expect(page.locator('.internal-theme')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expectEmployeePage(page, employees, 1);
    await expect(page.locator('.internal-theme')).toHaveAttribute('data-theme', 'dark');
    await expect(pagination.number(1)).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await expectNoPageOverflow(page);
    await page.goto(home + 'buh');
    await page.reload();
    await expect(page.locator('tbody tr')).toHaveCount(7);
    await expectNoPagination(page);
    await expectBuhColumns(page);
    await expectBuhPresentation(page);
    await expect(page.getByRole('cell', { name: 'SYN-EMP-120', exact: true })).toBeVisible();
  });
}

test('BUH pagination, Add, and Edit remain available after refresh', async ({ page }) => {
  const additionalBuhs = Array.from({ length: 9 }, (_, index) => ({
    ...buhs[0], id: 8 + index, buhCode: 'SYN-BUH-' + (8 + index),
  }));
  await fixture(page, 'normal', true, [...buhs, ...additionalBuhs]);
  await page.goto(home + 'buh');
  await expect(page.locator('tbody tr')).toHaveCount(15);
  await expectBuhPresentation(page, true);
  await page.setViewportSize({ width: 375, height: 900 });
  await page.reload();
  await expect(page.locator('tbody tr')).toHaveCount(15);
  await expectBuhPresentation(page, true);
  await expectNoPageOverflow(page);
  const scroll = page.getByRole('table', { name: 'BUH directory', exact: true }).locator('..');
  const scrolled = await scroll.evaluate(element => {
    element.scrollLeft = element.scrollWidth;
    const edit = element.querySelector('tbody tr button[aria-label^="Edit "]').getBoundingClientRect();
    const viewport = element.getBoundingClientRect();
    return element.scrollLeft > 0 && edit.right <= viewport.right + 1 && edit.left >= viewport.left;
  });
  expect(scrolled, 'mobile table scroll reveals the action buttons').toBe(true);

  await pageControls(page).next.click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expectBuhColumns(page);
  const view = page.getByRole('button', { name: 'View SYN-BUH-16', exact: true });
  const edit = page.getByRole('button', { name: 'Edit SYN-BUH-16', exact: true });
  await view.focus();
  await page.keyboard.press('Tab');
  await expect(edit).toBeFocused();
  expect(await edit.evaluate(button => button.matches(':focus-visible'))).toBe(true);
  await expect(edit).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'Edit BUH' });
  await expect(editor.getByLabel('Official BUH code')).toHaveValue('SYN-BUH-16');
  const assignedHead = editor.getByRole('combobox', { name: 'Head employee' });
  await expect(assignedHead).toHaveValue(new RegExp(buhs[0].headEmployee.fullName));
  await expect(editor.getByLabel('Official BUH code')).toHaveAttribute('readonly', '');
  await expect(editor.getByLabel('BUH name (optional)')).toBeHidden();
  await expect(editor.getByRole('button', { name: 'Save BUH', exact: true })).toBeEnabled();
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(edit).toBeFocused();

  const add = page.getByRole('button', { name: 'Add BUH', exact: true });
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add BUH' });
  await expect(dialog.getByRole('combobox', { name: 'Status' })).toHaveValue('Active');
  const picker = dialog.getByRole('combobox', { name: 'Head employee' });
  await expect(picker).toHaveValue('');
  await expect(picker).toBeFocused();
  const code = dialog.getByLabel('Official BUH code');
  await expect(code).not.toHaveAttribute('readonly');
  const choices = dialog.getByRole('listbox', { name: 'Head employee' });
  const appointedHead = employees.find(employee => employee.id === buhs[0].headEmployee.id);
  await picker.fill(appointedHead.employeeCode);
  await expect(choices.getByRole('option', { name: appointedHead.employeeCode + ' — ' + appointedHead.fullName + ' (already heads a BUH)' }))
    .toHaveAttribute('aria-disabled', 'true');
  const employee = employees[0];
  const label = employee.employeeCode + ' — ' + employee.fullName;
  await picker.fill(employee.employeeCode);
  await expect(choices.getByRole('option', { name: label, exact: true })).toBeVisible();
  await choices.getByRole('option', { name: label, exact: true }).click();
  await expect(picker).toHaveValue(label);
  await expect(code).toHaveValue(employee.employeeCode);
  await expect(code).toHaveAttribute('readonly', '');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
});

test('creates a Division under the selected active BUH and displays it after reload', async ({ page }) => {
  await fixture(page, 'normal', true);
  await page.route('**/api/v1/auth/csrf', route => route.fulfill({ json: { csrfToken: 'synthetic-csrf' } }));
  const parent = buhs[0];
  const divisionName = 'Fixture Newly Created Division';
  let created;
  await page.route('**/api/v1/org/divisions', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      expect(request.postDataJSON()).toEqual({ buhId: parent.id, divisionName });
      expect(request.headers()['x-csrf-token']).toBe('synthetic-csrf');
      created = { id: 901, divisionName, buh: parent, departmentCount: 0, employeeCount: 0 };
      return route.fulfill({ status: 201, json: { item: created } });
    }
    return route.fulfill({ json: { items: created ? [...divisions, created] : divisions, actions: { view: true, edit: true } } });
  });
  await page.goto(home + 'divisions');
  await page.getByRole('button', { name: 'Add Division' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Division' });
  await dialog.getByRole('textbox', { name: 'Division name' }).fill(divisionName);
  await dialog.getByRole('combobox', { name: 'Parent BUH' }).selectOption(String(parent.id));
  await dialog.getByRole('button', { name: 'Save Division' }).click();
  const row = page.getByRole('row').filter({ hasText: divisionName });
  await expect(row).toContainText(parent.buhCode);
  await page.reload();
  await expect(row).toContainText(parent.buhCode);
});

test('assigns an unowned Division and reloads its derived organization relationships', async ({ page }) => {
  const division = { ...divisions[0], departmentCount: 1, employeeCount: 1 };
  const department = departments[0];
  const employee = employees[0];
  const selectedBuh = buhs[2];
  const payloads = [];
  let owner = null;
  const divisionRecord = () => ({ ...division, buh: owner, headEmployee: owner?.headEmployee ?? null });

  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (request.method() === 'PUT' && path === '/org/divisions/' + division.id) {
      payloads.push(request.postDataJSON());
      expect(request.headers()['x-csrf-token']).toBe('synthetic-csrf');
      if (payloads.length === 1) return route.fulfill({
        status: 503,
        json: { error: { message: 'Could not save the Division. Try again.' } },
      });
      owner = selectedBuh;
      return route.fulfill({ json: { item: divisionRecord() } });
    }
    const ownedBuhs = buhs.map(buh => {
      const owned = buh.divisions.filter(record => record.id !== division.id);
      return { ...buh, divisions: owner?.id === buh.id ? [...owned, division] : owned };
    });
    const actions = { view: true, edit: true };
    const responses = {
      '/auth/me': { user, passwordChangeRequired: false },
      '/auth/csrf': { csrfToken: 'synthetic-csrf' },
      '/dashboards/admin': { user, role: 'admin', capabilities: ['dashboard.admin.view', 'employees.view', 'users.manage'] },
      '/notifications': { items: [], unreadCount: 0, availableTypes: [],
        configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
        pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } },
      '/org/buh': { items: ownedBuhs, actions },
      ['/org/buh/' + selectedBuh.id]: { item: ownedBuhs.find(buh => buh.id === selectedBuh.id), actions },
      '/org/divisions': { actions: { view: true, edit: true }, items: [divisionRecord()] },
      '/org/departments': { items: [{ ...department, buh: owner }] },
      '/employees': employeeDirectoryFixture([{ ...employee, buh: owner }]),
    };
    if (request.method() !== 'GET' || !Object.hasOwn(responses, path)) throw new Error('Unexpected fixture request: ' + path);
    await route.fulfill({ json: responses[path] });
  });

  await page.goto(home + 'divisions');
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: division.divisionName, exact: true }) });
  const departmentsLink = row.getByRole('link', { name: 'View departments in ' + division.divisionName });
  await expect(row.getByRole('cell', { name: '—', exact: true })).toHaveCount(2);
  await expect(departmentsLink).toBeVisible();
  await row.getByRole('button', { name: 'Assign BUH to ' + division.divisionName }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Division' });
  const parent = editor.getByRole('combobox', { name: 'Parent BUH' });
  const save = editor.getByRole('button', { name: 'Save Division' });
  await expect(editor.getByText(division.divisionName, { exact: true })).toBeVisible();
  await expect(parent).toHaveValue('');
  await expect(save).toBeDisabled();
  await expect(editor.getByText('1 department and 1 employee in this division.')).toBeVisible();
  await expect(parent.getByRole('option')).toHaveCount(7);
  await parent.selectOption({ label: selectedBuh.headEmployee.fullName + ' \u2014 ' + selectedBuh.buhCode });
  const confirmed = editor.getByRole('checkbox', { name: "I have verified this division's BUH assignment." });
  await confirmed.check();
  await save.click();
  await expect(editor.getByRole('alert')).toHaveText('Could not save the Division. Try again.');
  await expect(parent).toHaveValue(String(selectedBuh.id));
  await expect(confirmed).toBeChecked();
  expect(owner).toBeNull();

  await save.click();
  await expect(editor).toHaveCount(0);
  const assignment = { buhId: selectedBuh.id, expectedImpact: { departmentCount: 1, employeeCount: 1 } };
  expect(payloads).toEqual([assignment, assignment]);
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(row.getByRole('cell', { name: selectedBuh.buhCode, exact: true })).toBeVisible();
    await expect(row.getByRole('cell', { name: selectedBuh.headEmployee.fullName + ' (' + selectedBuh.headEmployee.employeeCode + ')', exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Edit ' + division.divisionName })).toBeVisible();
    await expect(row.getByRole('button', { name: /Assign BUH/ })).toHaveCount(0);
  }

  await departmentsLink.click();
  await expect(page).toHaveURL(/\/departments\?divisionId=1$/);
  await expect(page.getByRole('cell', { name: selectedBuh.buhCode, exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'View employees in ' + department.departmentName }).click();
  await expect(page).toHaveURL(/\/employees\?departmentId=1$/);
  await expect(page.getByRole('cell', { name: selectedBuh.buhName, exact: true })).toBeVisible();

  await page.goto(home + 'buh');
  await page.getByRole('button', { name: 'View ' + selectedBuh.buhCode }).click();
  const details = page.getByRole('dialog', { name: 'BUH details' });
  await expect(details.getByRole('link', { name: 'View departments in ' + division.divisionName })).toHaveAttribute('href', /buhId=3&divisionId=1$/);
});

for (const mode of ['preview', 'development-passwords']) {
  test(mode + ' protects codes while keeping names and relationships', async ({ page }) => {
    await fixture(page, mode);
    await page.goto(home + 'buh');
    await expect(page.locator('tbody tr')).toHaveCount(7);
    await expectNoPagination(page);
    await expect(page.getByRole('cell', { name: /Hidden/ })).toHaveCount(7);
    await expect(page.getByRole('cell', { name: 'SYN-BUH-1', exact: true })).toHaveCount(0);
    await expectBuhColumns(page);
    const hiddenCode = mode === 'preview' ? 'Hidden in preview' : 'Hidden while development passwords are enabled';
    await expect(page.getByRole('cell', { name: hiddenCode, exact: true })).toHaveCount(buhs.length);
    await expect(page.getByRole('cell', { name: 'SYN-EMP-120', exact: true })).toHaveCount(0);
    await page.goto(home + 'employees');
    await expect(page.getByText('Showing 1\u201315 of 126', { exact: true })).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(15);
    await expect(page.getByRole('cell', { name: /Hidden/ })).toHaveCount(15);
    await expect(page.getByText('SYN-EMP-001', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('searchbox', { name: 'Employee name', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View Synthetic Employee 1', exact: true }).click();
    const details = page.getByRole('dialog', { name: 'Employee details' });
    await expect(details.getByText(/Hidden/)).toBeVisible();
    await expect(details.getByText('SYN-EMP-001', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await pageControls(page).next.click();
    await expect(page.getByText('Showing 16\u201330 of 126', { exact: true })).toBeVisible();
    await expect(page.getByText('Synthetic Employee 16', { exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: /Hidden/ })).toHaveCount(15);
    await page.reload();
    await expect(page.getByRole('cell', { name: /Hidden/ })).toHaveCount(15);
  });
}
