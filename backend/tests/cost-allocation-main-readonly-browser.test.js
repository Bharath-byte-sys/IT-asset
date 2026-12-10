'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { detectFinancialDataClass } = require('../src/modules/finance/financial-data-class.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createCostAllocationRoutes } = require('../src/modules/cost-allocation/cost-allocation.routes.js');
const { createCostAllocationService } = require('../src/modules/cost-allocation/cost-allocation.service.js');

const frontend = path.resolve(__dirname, '../../frontend');
const frontendRequire = createRequire(path.join(frontend, 'package.json'));
const host = '127.0.0.1';
const port = 5184;
const origin = 'http://' + host + ':' + port;
const month = '2026-11';
const costPath = '/api/v1/cost-allocation';
const user = { id: '1', role: 'admin', displayName: 'Read-only verification' };
const grants = ['dashboard.admin.view', 'settings.manage'];
const cycles = {
  monthly: ['Monthly', 'month'], yearly: ['Yearly', 'year'], two_year: ['2 years', '2 years'], three_year: ['3 years', '3 years'],
};

function money(currency, amount, cycle) {
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  const value = new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
  return value + ' / ' + cycles[cycle][1];
}

function estimateValues({ currency, amount, billingCycle, monthlyEquivalent, alternateAmounts }) {
  return [
    ['Imported purchase amount', money(currency, amount, billingCycle)],
    ['Billing cycle', cycles[billingCycle][0]],
    ['Monthly equivalent estimate', money(currency, monthlyEquivalent, 'monthly')],
    ...alternateAmounts.map(alternate => [
      'Original ' + alternate.currency + ' reference', money(alternate.currency, alternate.amount, alternate.billingCycle),
    ]),
  ];
}

test('live Draft estimates and November SAMPLE postings render separately in a GET-only browser flow', {
  skip: process.env.COST_ALLOCATION_MAIN_BROWSER_READONLY_TEST !== '1',
  timeout: 180000,
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.equal(config.connection.database, 'it_asset_management');
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const db = knex({ ...config, pool: { min: 0, max: 4, afterCreate(connection, done) {
    connection.query('SET SESSION TRANSACTION READ ONLY', error => done(error, connection));
  } } });
  t.after(() => db.destroy());
  assert.equal(await detectFinancialDataClass(db), true, 'Main financial sample classification was not detected');

  const { createServer } = await import(pathToFileURL(frontendRequire.resolve('vite')).href);
  const vite = await createServer({
    root: frontend, mode: 'test',
    server: { host, port, strictPort: true },
    define: {
      'import.meta.env.VITE_AUTH_MODE': JSON.stringify('api'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api/v1'),
    },
  });
  t.after(() => vite.close());
  await vite.listen();

  const token = newAuthToken();
  const auth = { enabled: true, origin, secureCookies: false,
    service: { getSession: async candidate => candidate === token ? { user, passwordChangeRequired: false } : null } };
  const app = express();
  app.use(costPath, (request, response, next) => {
    if (request.method === 'GET') return next();
    response.sendStatus(405);
  }, createCostAllocationRoutes(auth, async (_id, _role, required) =>
    required.filter(permission => grants.includes(permission)), createCostAllocationService({ database: () => db })));
  app.use(errorHandler);
  const api = app.listen(0, host);
  t.after(() => new Promise(resolve => { api.close(resolve); api.closeAllConnections(); }));
  await once(api, 'listening');
  const apiOrigin = 'http://' + host + ':' + api.address().port;
  function get(pathname) {
    return fetch(apiOrigin + pathname, { redirect: 'error', headers: { Origin: origin, Cookie: 'iam_session=' + token } });
  }
  const catalog = await get(costPath + '/catalog');
  assert.equal(catalog.status, 200);
  const { subscriptions, departments } = await catalog.json();
  const drafts = subscriptions.filter(item => item.status === 'draft' && !item.isDemo);
  assert.ok(drafts.length >= 49, 'Draft subscriptions missing from the catalog');

  async function readOverview(period) {
    const response = await get(costPath + '/overview?month=' + period);
    assert.equal(response.status, 200, 'Overview status for ' + period);
    return response.json();
  }

  const december = '2026-12';
  const [novemberOverview, decemberOverview, recordedSamples, officialMonths] = await Promise.all([
    readOverview(month),
    readOverview(december),
    db('subscription_cost_allocation_months').where({ data_class: 'sample', period_month: month + '-01' })
      .whereNotNull('posted_at').select('id', 'subscription_id'),
    db('subscription_cost_allocation_months').where('data_class', 'official')
      .whereIn('period_month', [month + '-01', december + '-01'])
      .whereNotNull('posted_at').count('* as total').first(),
  ]);
  assert.deepEqual(novemberOverview.sampleMonths, [month]);
  assert.equal(Number(officialMonths.total), 0);
  assert.deepEqual(novemberOverview.totals.posted, []);
  assert.deepEqual(novemberOverview.totals.unallocated, []);
  assert.deepEqual(decemberOverview.totals.posted, []);
  assert.deepEqual(decemberOverview.totals.unallocated, []);
  const recordedLines = db('subscription_cost_allocations').where('data_class', 'sample')
    .whereIn('posting_id', recordedSamples.map(row => row.id));
  const [lineCount, totals, scopedTotals] = await Promise.all([
    recordedLines.clone().count('* as total').first(),
    recordedLines.clone().select('currency').sum('amount as amount').groupBy('currency').orderBy('currency'),
    recordedLines.clone().whereNotNull('buh_id').select('buh_id as buhId', 'currency').sum('amount as amount')
      .groupBy('buh_id', 'currency').orderBy('currency'),
  ]);
  assert.ok(recordedSamples.length > 0 && Number(lineCount.total) > 0);
  assert.deepEqual(novemberOverview.sample, {
    dataClass: 'sample', month, subscriptionMonthCount: recordedSamples.length, lineCount: Number(lineCount.total), totals,
  });
  const sampleItems = novemberOverview.items.filter(item => item.sample);
  assert.equal(sampleItems.length, recordedSamples.length);
  const bySubscription = new Map(recordedSamples.map(row => [Number(row.subscription_id), Number(row.id)]));
  for (const item of sampleItems) {
    assert.equal(Number(item.sample.postingId), bySubscription.get(item.subscriptionId));
    assert.equal(item.sample.dataClass, 'sample');
    assert.deepEqual(item.sampleMonths, [month]);
    assert.deepEqual(item.posted, []);
    assert.deepEqual(item.unallocated, []);
    assert.ok(item.sample.amounts.length);
    assert.equal(item.sample.items.length, item.sample.lineCount);
  }
  assert.equal(sampleItems.reduce((total, item) => total + item.sample.lineCount, 0), Number(lineCount.total));
  assert.deepEqual(decemberOverview.sample, {
    dataClass: 'sample', month: december, subscriptionMonthCount: 0, lineCount: 0, totals: [],
  });
  assert.ok(decemberOverview.items.every(item => item.sample === null));

  const { chromium, expect } = frontendRequire('@playwright/test');
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.on('pageerror', error => t.diagnostic('Browser error: ' + error.message));
  page.on('response', response => {
    if (response.status() >= 500 && response.url().startsWith(origin + '/')) {
      t.diagnostic('Browser HTTP ' + response.status() + ' ' + new URL(response.url()).pathname);
    }
  });
  await page.route('**/api/v1/**', async route => {
    const browserRequest = route.request();
    const url = new URL(browserRequest.url());
    assert.equal(browserRequest.method(), 'GET');
    switch (url.pathname) {
    case '/api/v1/auth/me': return route.fulfill({ json: { user, passwordChangeRequired: false } });
    case '/api/v1/dashboards/admin': return route.fulfill({ json: { user, role: user.role, capabilities: grants } });
    case '/api/v1/notifications': return route.fulfill({ json: { items: [], unreadCount: 0 } });
    default:
      if (!url.pathname.startsWith(costPath + '/')) return route.fulfill({ status: 404, json: {} });
      const response = await get(url.pathname + url.search);
      return route.fulfill({ status: response.status, json: await response.json() });
    }
  });

  await page.goto(origin + '/dashboard/admin/subscriptions/cost-allocation?month=' + month);
  const picker = page.getByRole('combobox', { name: 'Subscription', exact: true });
  const preview = page.getByRole('button', { name: 'Preview Calculation', exact: true });
  const estimatePanel = page.getByRole('region', { name: 'Imported cost estimate' });
  const recognizedPanel = page.getByRole('region', { name: 'Monthly allocation preview' });
  const ledger = page.getByRole('region', { name: 'Official Ledger', exact: true });
  const breakdown = page.getByRole('complementary', { name: 'Department Cost Breakdown', exact: true });
  const samplePanel = breakdown.getByRole('region', { name: 'Illustrative allocation', exact: true });
  const sampleNotice = samplePanel.getByText('Illustrative \u2014 not officially posted', { exact: true });
  const summary = page.locator('dl[aria-label="Cost allocation summary"]');
  const unallocatedSummary = summary.getByText('Unallocated Cost', { exact: true }).locator('..');
  const sampleAmounts = samplePanel.getByText('Illustrative total', { exact: true })
    .locator('xpath=following-sibling::dd[1]').locator('.allocation-money-line');
  const demoTag = unallocatedSummary.getByText('DEMO', { exact: true });
  const formatAmount = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const displayTotals = rows => rows.map(({ currency, amount }) => currency + ' ' + formatAmount.format(Number(amount)));
  const sampleTotals = displayTotals(totals);

  await page.getByLabel('Allocation month').fill(december);
  const projected = breakdown.getByRole('region', { name: 'SAMPLE preview', exact: true });
  await expect(projected).toBeVisible();
  await expect(projected.getByRole('list', { name: /SAMPLE preview department split in INR/u })).toBeVisible();
  await expect(unallocatedSummary.getByText('Not available', { exact: true })).toBeVisible();
  await page.getByLabel('Allocation month').fill(month);

  async function selectSubscription(subscriptionId) {
    await picker.click();
    await page.getByRole('option').and(page.locator('[id$="-' + subscriptionId + '"]')).click();
  }

  await expect(sampleNotice).toBeVisible();
  await expect(unallocatedSummary).toHaveCount(1);
  await expect(demoTag).toBeVisible();
  await expect(sampleAmounts).toHaveText(sampleTotals);
  await expect(summary.getByText('Posted Cost', { exact: true })).toHaveCount(0);
  for (const total of sampleTotals) {
    await expect(samplePanel.getByText(total, { exact: true }).first()).toBeVisible();
  }

  await page.locator('summary').getByText('Advanced Filters', { exact: true }).click();
  const buhFilter = page.getByRole('combobox', { name: 'BUH', exact: true });
  const buhIds = [...new Set(departments.map(department => department.buhId).filter(id => id != null))];
  assert.equal(buhIds.length, 7);
  for (const buhId of buhIds) {
    await buhFilter.selectOption(String(buhId));
    const expected = displayTotals(scopedTotals.filter(row => Number(row.buhId) === Number(buhId)));
    if (expected.length) {
      await expect(demoTag).toBeVisible();
      await expect(sampleAmounts, 'Illustrative amounts for BUH ' + buhId).toHaveText(expected);
    } else {
      await expect(unallocatedSummary.getByText('Not available', { exact: true })).toBeVisible();
      await expect(demoTag).toHaveCount(0);
    }
  }
  await buhFilter.selectOption('');
  await expect(sampleAmounts).toHaveText(sampleTotals);

  const sampleItem = sampleItems.find(item => item.sample.departments.length);
  assert.ok(sampleItem, 'No attributed SAMPLE line to verify in the browser');
  await selectSubscription(sampleItem.subscriptionId);
  const selectedTotals = await recordedLines.clone().where('posting_id', Number(sampleItem.sample.postingId))
    .select('currency').sum('amount as amount').groupBy('currency').orderBy('currency');
  const selectedPostedAmounts = displayTotals(selectedTotals);
  await expect(demoTag).toBeVisible();
  await expect(sampleAmounts).toHaveText(selectedPostedAmounts);
  await expect(sampleNotice).toBeVisible();
  const department = sampleItem.sample.departments[0];
  const departmentList = samplePanel.getByRole('list', { name: 'Illustrative department split in ' + department.currency });
  await expect(departmentList.getByText(department.name, { exact: true })).toBeVisible();
  await page.reload();
  await expect(sampleNotice).toBeVisible();
  await expect(departmentList.getByText(department.name, { exact: true })).toBeVisible();
  await expect(demoTag).toBeVisible();
  await expect(sampleAmounts).toHaveText(selectedPostedAmounts);
  const ledgerSummary = ledger.locator('details > summary').first();
  await expect(ledgerSummary.locator('..')).toHaveJSProperty('open', false);
  await ledgerSummary.click();
  const selectedLedger = ledger.getByRole('region', { name: 'Selected subscription', exact: true });
  await expect(selectedLedger.getByText('Unposted', { exact: true })).toBeVisible();
  const sampleLedger = selectedLedger.getByRole('region', { name: 'Sample ledger', exact: true });
  await expect(sampleLedger).toBeVisible();
  await expect(sampleLedger.getByText(department.name, { exact: true }).first()).toBeVisible();

  const decemberResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === costPath + '/overview' && url.searchParams.get('month') === december;
  });
  await page.getByLabel('Allocation month').fill(december);
  assert.equal((await decemberResponse).status(), 200);
  await expect(sampleNotice).toHaveCount(0);
  const viewNovember = breakdown.getByRole('button', { name: 'View 2026-11 illustrative allocations', exact: true });
  await expect(viewNovember).toBeVisible();
  await expect(selectedLedger.getByText('Unposted', { exact: true })).toBeVisible();
  await expect(sampleLedger.getByText('No sample posting this month', { exact: true })).toBeVisible();
  await expect(sampleLedger.getByRole('table')).toHaveCount(0);
  await expect(unallocatedSummary.getByText('Not available', { exact: true })).toBeVisible();
  await expect(demoTag).toHaveCount(0);
  await expect(sampleAmounts).toHaveCount(0);
  await viewNovember.click();
  await expect(sampleNotice).toBeVisible();
  await expect(demoTag).toBeVisible();
  await expect(sampleAmounts).toHaveText(selectedPostedAmounts);

  const rulesTable = page.getByRole('table', { name: 'Allocation Rules', exact: true });
  async function ruleCell(heading) {
    await expect(rulesTable.locator('tbody tr')).toHaveCount(1);
    const columns = await rulesTable.getByRole('columnheader').allTextContents();
    const index = columns.indexOf(heading);
    assert.notEqual(index, -1, 'Missing Allocation Rules column ' + heading);
    return rulesTable.locator('tbody tr').getByRole('cell').nth(index);
  }

  const evolveId = 36;
  const brightline = subscriptions.find(item => item.isDemo && item.productName === 'Brightline Code Studio');
  const claude = subscriptions.find(item => item.productName === 'Claude Code' && item.vendorName === 'Anthropic');
  assert.ok(brightline && claude);
  const rowData = (overview, id) => overview.items.find(item => item.subscriptionId === id);
  const evolveRule = novemberOverview.rules.find(rule => rule.subscriptionId === evolveId);
  assert.ok(evolveRule && evolveRule.effectiveFrom > month + '-30' && evolveRule.effectiveFrom <= december + '-31');
  assert.deepEqual(rowData(decemberOverview, evolveId).unverifiedEstimate, {
    currency: 'INR', amount: '590.00', basis: 'imported_workbook', verified: false,
  });
  assert.deepEqual(rowData(decemberOverview, evolveId).posted, []);
  const evolveLedger = await get(costPath + '/subscriptions/' + evolveId + '/ledger?month=' + december);
  assert.equal(evolveLedger.status, 200);
  const evolveProjection = (await evolveLedger.json()).samplePreview;
  assert.equal(evolveProjection.dataClass, 'sample');
  assert.equal(evolveProjection.canPost, false);
  assert.deepEqual(evolveProjection.items.map(line => [line.bucket, line.departmentId ?? null, line.amount]).sort(),
    [['allocated', 13, '435.48'], ['unattributed', null, '64.52']]);

  const brightlineRow = rowData(novemberOverview, brightline.id);
  assert.equal(brightlineRow.isDemo, true);
  assert.equal(brightlineRow.estimate, null);
  assert.deepEqual(brightlineRow.sampleEstimate, { currency: 'INR', amount: '25000.00' });

  const claudeRow = rowData(novemberOverview, claude.id);
  assert.equal(novemberOverview.rules.some(rule => rule.subscriptionId === claude.id), false);
  assert.equal(claudeRow.sample.dataClass, 'sample');
  assert.deepEqual(claudeRow.sample.amounts, [{ currency: 'USD', amount: '250.00', bucket: 'allocated' }]);
  assert.deepEqual(claudeRow.posted, []);
  assert.equal(rowData(decemberOverview, claude.id).sample, null);

  await selectSubscription(brightline.id);
  const brightlineEstimate = await ruleCell('Estimated Monthly');
  await expect(brightlineEstimate).toContainText('INR 25,000.00');
  await expect(brightlineEstimate).toContainText('Illustrative estimate');

  await selectSubscription(evolveId);
  await expect(await ruleCell('Estimated Monthly')).toHaveText('Outside selected period');
  await expect(await ruleCell('Posted')).toHaveText('Outside selected period');
  await page.getByLabel('Allocation month').fill(december);
  const evolveEstimate = await ruleCell('Estimated Monthly');
  await expect(evolveEstimate).toContainText('INR 590.00');
  await expect(evolveEstimate).toContainText('UNVERIFIED');
  await expect(await ruleCell('Posted')).toHaveText('No posting');
  await expect(projected.getByText('INR 435.48', { exact: true }).first()).toBeVisible();
  await expect(projected.getByText('INR 64.52', { exact: true })).toBeVisible();
  await expect(projected.getByText(evolveProjection.reason, { exact: true })).toBeVisible();

  await selectSubscription(claude.id);
  await expect(await ruleCell('Method')).toHaveText('No saved rule');
  await expect(await ruleCell('Posted')).toHaveText('No posting');
  await page.getByLabel('Allocation month').fill(month);
  const illustrative = page.getByRole('group', { name: 'SAMPLE Posted', exact: true });
  const illustrativeCell = rulesTable.getByRole('cell').filter({ has: illustrative });

  for (const { subscriptionId, sample } of sampleItems) {
    await selectSubscription(subscriptionId);
    await expect(page).toHaveURL(new RegExp('[?&]subscriptionId=' + subscriptionId + '(?:&|$)'));

    const centsByCurrency = new Map();
    for (const { currency, amount } of sample.amounts) {
      centsByCurrency.set(currency, (centsByCurrency.get(currency) ?? 0) + Math.round(Number(amount) * 100));
    }
    const expectedAmounts = [...centsByCurrency].map(([currency, cents]) => currency + ' ' + formatAmount.format(cents / 100)).sort();
    const displayedAmounts = illustrativeCell.getByText(/^[A-Z]{3} -?[\d,.]+$/u);
    await expect(displayedAmounts, 'Illustrative posted amounts for subscription ' + subscriptionId).toHaveText(expectedAmounts);
    await expect(illustrativeCell).toHaveCount(1);
    await expect(illustrativeCell).not.toContainText('No posting');
    await expect(illustrativeCell).not.toContainText('SAMPLE excluded from official');
  }

  await page.goto(origin + '/dashboard/admin/subscriptions/cost-allocation?month=' + month);
  await ledgerSummary.click();
  const itemsById = new Map(novemberOverview.items.map(item => [item.subscriptionId, item]));
  let estimates = 0;
  let missing = 0;
  for (const subscription of drafts) {
    const overviewItem = itemsById.get(subscription.id);
    const path = costPath + '/subscriptions/' + subscription.id + '/preview';
    const waitForPreview = () => page.waitForResponse(response => new URL(response.url()).pathname === path, { timeout: 10000 });
    const automatic = overviewItem.unverifiedEstimate ? waitForPreview() : null;
    await selectSubscription(subscription.id);
    if (automatic) {
      assert.equal((await automatic).status(), 200, 'Automatic preview status for subscription ' + subscription.id);
      await expect(breakdown.getByText('UNVERIFIED / NOT POSTED', { exact: true })).toBeVisible();
    }
    const [response] = await Promise.all([waitForPreview(), preview.click()]);
    assert.equal(response.status(), 200, 'Preview status for subscription ' + subscription.id);
    const { importedEstimate, totals, lines } = await response.json();
    assert.deepEqual([totals, lines], [[], []], 'Draft has recognized amounts for subscription ' + subscription.id);
    if (importedEstimate) {
      const { unverifiedEstimate, estimate } = overviewItem;
      assert.equal(estimate, null);
      assert.equal(unverifiedEstimate.verified, false);
      assert.equal(unverifiedEstimate.currency, importedEstimate.currency);
      assert.equal(unverifiedEstimate.amount, importedEstimate.monthlyEquivalent);
      await expect(estimatePanel.getByText('Unverified planning data')).toBeVisible();
      const displayed = await estimatePanel.locator('dl > div').evaluateAll(entries =>
        entries.map(entry => [...entry.querySelectorAll('dt, dd')].map(element => element.textContent.trim())));
      assert.deepEqual(displayed, estimateValues(importedEstimate), 'Rendered estimate for subscription ' + subscription.id);
      estimates++;
    } else {
      await expect(estimatePanel).toHaveCount(0);
      if (subscription.importedPurchase) {
        await expect(page.getByText('No imported cost estimate is available.', { exact: false })).toBeVisible();
      }
      missing++;
    }
    await expect(recognizedPanel.getByText('No recognized cost is available for this month.')).toBeVisible();
    await expect(selectedLedger.getByText('Unposted', { exact: true })).toBeVisible();
  }
  assert.ok(estimates >= 49, 'Fewer than 49 estimates rendered');
  t.diagnostic(estimates + ' workbook estimates rendered and ' + missing + ' missing-estimate states verified.');
  t.diagnostic('Verified ' + recordedSamples.length + ' November SAMPLE postings and ' + lineCount.total + ' lines against MySQL.');
});
