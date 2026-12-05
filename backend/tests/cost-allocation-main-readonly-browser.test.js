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

test('each live workbook estimate renders the API amounts in a GET-only browser flow', {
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
  const { subscriptions } = await catalog.json();
  const drafts = subscriptions.filter(item => item.status === 'draft' && !item.isDemo);
  assert.ok(drafts.length >= 49, 'Draft subscriptions missing from the catalog');

  const { chromium, expect } = frontendRequire('@playwright/test');
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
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
  const ledgerSummary = ledger.locator('details > summary').first();
  await expect(ledgerSummary.locator('..')).toHaveJSProperty('open', false);
  await ledgerSummary.click();
  const selectedLedger = ledger.getByRole('region', { name: 'Selected subscription', exact: true });
  let estimates = 0;
  let missing = 0;
  for (const subscription of drafts) {
    await picker.click();
    await page.getByRole('option').and(page.locator('[id$="-' + subscription.id + '"]')).click();
    const path = costPath + '/subscriptions/' + subscription.id;
    const read = page.waitForResponse(response => new URL(response.url()).pathname === path + '/preview');
    await preview.click();
    const response = await read;
    assert.equal(response.status(), 200, 'Preview status for subscription ' + subscription.id);
    const { importedEstimate, totals, lines } = await response.json();
    assert.deepEqual([totals, lines], [[], []], 'Draft has recognized amounts for subscription ' + subscription.id);
    if (importedEstimate) {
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
});
