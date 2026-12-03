'use strict';

// Applies a validated plan through the running AssetCentral API, in workflow order.
// Every write uses the same endpoints, validation, approval policy, audit log and
// history triggers as the UI. The database is only read (to resolve IDs and skip
// records that already exist), never written directly.

const { eligibleCostCenter } = require('../../modules/organization/organization-eligibility.js');
const { norm } = require('./plan.js');

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function createApiClient({ api, origin }) {
  const jar = new Map();
  let csrfToken = null;
  const store = response => {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const at = pair.indexOf('=');
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
  };
  async function request(method, path, body) {
    const headers = { Origin: origin, Accept: 'application/json' };
    if (jar.size) headers.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    }
    const response = await fetch(api + path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}), redirect: 'error' });
    store(response);
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!response.ok) throw new ApiError(response.status, json?.error?.code ?? 'HTTP_' + response.status, json?.error?.message ?? 'Request failed.');
    return json;
  }
  async function refreshCsrf() {
    csrfToken = (await request('GET', '/auth/csrf')).csrfToken;
  }
  return {
    get: path => request('GET', path),
    post: (path, body) => request('POST', path, body),
    put: (path, body) => request('PUT', path, body),
    async login(email, password) {
      await refreshCsrf();
      const result = await request('POST', '/auth/login', { email, password });
      if (result?.passwordChangeRequired || result?.user?.passwordChangeRequired) {
        throw new ApiError(403, 'PASSWORD_CHANGE_REQUIRED', 'This account must change its password in the app first.');
      }
      await refreshCsrf();
      return result.user ?? result;
    },
    async logout() {
      try { await request('POST', '/auth/logout'); } catch { /* the session may already be closed */ }
    },
  };
}

const optional = (target, key, value) => { if (value !== null && value !== undefined && value !== '') target[key] = value; };
const yes = value => value === 'Yes';

/**
 * Executes the plan. `db` is a read-only knex handle on the same database the API uses.
 * `log` receives one line per action. Returns per-row results.
 */
async function applyPlan({ plan, client, db, log = () => {} }) {
  const results = [];
  const record = (sheet, row, outcome, detail = '') => {
    results.push({ sheet, row, outcome, detail });
    log(sheet + ' row ' + row + ': ' + outcome + (detail ? ' - ' + detail : ''));
  };
  const attempt = async (sheet, row, work) => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      record(sheet, row, 'failed', error.code + ': ' + error.message);
      return undefined;
    }
  };
  const findId = async (table, where) => (await db(table).whereRaw(where[0], where[1]).first('id'))?.id ?? null;
  const vendorId = name => findId('vendors', ['LOWER(TRIM(vendor_name)) = ?', [norm(name)]]);
  const categoryId = name => findId('product_categories', ['LOWER(TRIM(category_name)) = ?', [norm(name)]]);
  const typeId = code => (code ? findId('license_types', ['LOWER(code) = ?', [norm(code)]]) : null);
  const subscriptionRow = key => db('subscriptions').whereRaw('LOWER(subscription_reference_id) = ?', [norm(key)]).first('id', 'status');

  for (const item of plan.vendors) {
    if (item.action !== 'create') { record('1 Vendors', item.row, 'skipped (already exists)'); continue; }
    const r = item.data;
    if (await vendorId(r.vendorName)) { record('1 Vendors', item.row, 'skipped (already exists)'); continue; }
    const body = { vendorName: r.vendorName, status: r.status };
    for (const key of ['vendorCode', 'vendorCategory', 'website', 'address', 'gstNumber', 'notes']) optional(body, key, r[key]);
    if (r.contactName) {
      body.contact = { contactName: r.contactName, contactEmail: r.contactEmail };
      optional(body.contact, 'contactPhone', r.contactPhone);
    }
    await attempt('1 Vendors', item.row, async () => { await client.post('/vendors', body); record('1 Vendors', item.row, 'created', r.vendorName); });
  }

  for (const item of plan.categories) {
    const r = item.data;
    if (item.action !== 'create' || await categoryId(r.categoryName)) { record('2 Categories', item.row, 'skipped (already exists)'); continue; }
    await attempt('2 Categories', item.row, async () => {
      await client.post('/product-categories', { categoryName: r.categoryName, description: r.description, status: r.status });
      record('2 Categories', item.row, 'created', r.categoryName);
    });
  }

  for (const item of plan.licenseTypes) {
    const r = item.data;
    if (item.action !== 'create' || await typeId(r.code)) { record('3 License Types', item.row, 'skipped (already exists)'); continue; }
    await attempt('3 License Types', item.row, async () => {
      await client.post('/licenses/types', { code: r.code, name: r.name, description: r.description, isExclusive: yes(r.isExclusive) });
      record('3 License Types', item.row, 'created', r.code);
    });
  }

  for (const item of plan.products) {
    const r = item.data;
    const vendor = await vendorId(r.vendorName);
    const existing = vendor && await findId('products', ['vendor_id = ? AND LOWER(TRIM(product_name)) = ?', [vendor, norm(r.productName)]]);
    if (item.action !== 'create' || existing) { record('4 Products', item.row, 'skipped (already exists)'); continue; }
    const category = await categoryId(r.categoryName);
    if (!vendor || !category) { record('4 Products', item.row, 'failed', 'Vendor or category was not created.'); continue; }
    const body = { productName: r.productName, vendorId: vendor, categoryId: category, status: r.status };
    for (const key of ['description', 'productWebsite', 'defaultBillingType']) optional(body, key, r[key]);
    if (r.defaultLicenseTypeCode) body.defaultLicenseTypeId = await typeId(r.defaultLicenseTypeCode);
    await attempt('4 Products', item.row, async () => { await client.post('/products', body); record('4 Products', item.row, 'created', r.productName); });
  }

  for (const item of plan.costCenters) {
    const r = item.data;
    if (item.action !== 'create' || await findId('cost_centers', ['TRIM(cost_center_code) = ?', [norm(r.costCenterCode)]])) {
      record('5 Cost Centers', item.row, 'skipped (already exists)'); continue;
    }
    const department = await db('departments as d').join('divisions as v', 'v.id', 'd.division_id')
      .whereRaw('LOWER(TRIM(d.department_name)) = ?', [norm(r.departmentName)]).first('d.id', 'v.id as divisionId', 'v.buh_id as buhId');
    if (!department) { record('5 Cost Centers', item.row, 'failed', 'The Department or Division no longer exists.'); continue; }
    await attempt('5 Cost Centers', item.row, async () => {
      await client.post('/org/cost-centers', { costCenterCode: r.costCenterCode, costCenterName: r.costCenterName,
        buhId: department.buhId, divisionId: department.divisionId, departmentId: department.id, status: r.status });
      record('5 Cost Centers', item.row, 'created', r.costCenterCode);
    });
  }

  for (const item of plan.subscriptions) {
    const r = item.data;
    if (item.action !== 'create' || await subscriptionRow(r.key)) { record('6 Subscriptions', item.row, 'skipped (already exists)'); continue; }
    const vendor = await vendorId(r.vendorName);
    const product = vendor && await findId('products', ['vendor_id = ? AND LOWER(TRIM(product_name)) = ?', [vendor, norm(r.productName)]]);
    if (!product) { record('6 Subscriptions', item.row, 'failed', 'Vendor or product was not created.'); continue; }
    const body = { subscriptionName: r.subscriptionName, vendorId: vendor, productId: product, billingCycle: r.billingCycle,
      scopeType: r.scopeType, scopeId: item.scopeId, subscriptionReferenceId: r.key };
    if (r.costCenterCode) {
      const center = r.scopeType === 'department' && item.scopeId != null
        ? await db('cost_centers as c').modify(eligibleCostCenter, 'c').where('c.department_id', item.scopeId)
          .whereRaw('TRIM(c.cost_center_code) = ?', [item.costCenterLookupCode]).first('c.id')
        : null;
      if (!center) {
        record('6 Subscriptions', item.row, 'failed',
          'Cost Center Code "' + r.costCenterCode + '" must identify an active, unarchived Cost Center in the selected department.');
        continue;
      }
      body.costCenterId = center.id;
    }
    if (r.ownerEmployeeCode) body.ownerEmployeeId = await findId('employees', ['LOWER(employee_code) = ?', [norm(r.ownerEmployeeCode)]]);
    if (r.responsibleManagerEmail) {
      body.responsibleManagerUserId = (await db('users as u').join('employees as e', 'e.id', 'u.employee_id')
        .whereRaw('LOWER(e.work_email) = ?', [norm(r.responsibleManagerEmail)]).first('u.id'))?.id ?? null;
    }
    for (const key of ['externalVendorAccountId', 'vendorPortalUrl', 'description', 'internalNotes', 'planName', 'billingStartDate',
      'startDate', 'endDate', 'renewalDate', 'renewalNoticeDays', 'maximumAllowedUsers', 'purchaseOrderNumber']) optional(body, key, r[key]);
    if (r.autoRenewal) body.autoRenewal = yes(r.autoRenewal);
    await attempt('6 Subscriptions', item.row, async () => {
      await client.post('/subscriptions', body);
      record('6 Subscriptions', item.row, 'created as Draft', r.key);
    });
  }

  for (const item of plan.purchases) {
    const r = item.data;
    const subscription = await subscriptionRow(r.key);
    if (!subscription) { record('7 Purchases', item.row, 'failed', 'Subscription was not created.'); continue; }
    if (subscription.status !== 'draft') { record('7 Purchases', item.row, 'skipped (subscription is ' + subscription.status + ')'); continue; }
    if (item.action === 'hold') { record('7 Purchases', item.row, 'held', 'Not activatable today (see dry-run warnings); left as Draft.'); continue; }
    const pending = await db('approval_requests').where({ subscription_id: subscription.id, status: 'pending' }).first('id');
    if (pending) { record('7 Purchases', item.row, 'waiting for approval', 'Approval request ' + pending.id); continue; }
    const draft = await client.get('/subscriptions/' + subscription.id);
    const body = { planName: r.planName, licenseTypeId: await typeId(r.licenseTypeCode), purchasedQuantity: r.purchasedQuantity,
      currency: r.currency.toUpperCase(), billingCycle: r.billingCycle, effectiveFrom: r.effectiveFrom, renewalDate: r.renewalDate,
      revision: (draft.item ?? draft).revision, pricingModel: r.pricingModel, reason: r.reason, verified: yes(r.verified) };
    if (r.pricingModel === 'fixed') body.fixedPrice = r.fixedPrice; else body.unitPrice = r.unitPrice;
    optional(body, 'billingMonths', r.billingMonths);
    optional(body, 'discountAmount', r.discountAmount);
    optional(body, 'taxPercentage', r.taxPercentage);
    if (r.exchangeCurrency) Object.assign(body, { exchangeCurrency: r.exchangeCurrency.toUpperCase(), exchangeRate: r.exchangeRate });
    try {
      await client.post('/subscriptions/' + subscription.id + '/activate-license-purchase', body);
      record('7 Purchases', item.row, 'activated', 'license pool and financial period created');
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code !== 'PURCHASE_APPROVAL_REQUIRED') { record('7 Purchases', item.row, 'failed', error.code + ': ' + error.message); continue; }
      await attempt('7 Purchases', item.row, async () => {
        const submitted = await client.post('/subscriptions/' + subscription.id + '/submit', body);
        record('7 Purchases', item.row, 'submitted for approval', 'Approval request ' + (submitted.item?.id ?? '') +
          '. An authorized IT Admin approves it in Approval Requests; then run the import again.');
      });
    }
  }

  for (const item of plan.invoices) {
    const r = item.data;
    const subscription = await subscriptionRow(r.key);
    if (!subscription || subscription.status !== 'active') { record('8 Invoices', item.row, 'held', 'Subscription is not active yet.'); continue; }
    const exists = await findId('subscription_invoices', ['subscription_id = ? AND LOWER(invoice_number) = ?', [subscription.id, norm(r.invoiceNumber)]]);
    if (exists) { record('8 Invoices', item.row, 'skipped (already exists)'); continue; }
    const body = { invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate, currency: r.currency.toUpperCase(), amount: r.amount };
    optional(body, 'paymentMethod', r.paymentMethod);
    optional(body, 'paymentDueDate', r.paymentDueDate);
    await attempt('8 Invoices', item.row, async () => {
      await client.post('/subscriptions/' + subscription.id + '/invoices', body);
      record('8 Invoices', item.row, 'created', r.invoiceNumber);
    });
  }

  for (const item of plan.allocations) {
    const r = item.data;
    const subscription = await subscriptionRow(r.key);
    if (!subscription || subscription.status !== 'active') { record('9 Allocations', item.row, 'held', 'Subscription is not active yet.'); continue; }
    const pool = await db('subscription_license_pools').where({ subscription_id: subscription.id, status: 'active' }).first('id');
    const employee = await db('employees').whereRaw('LOWER(employee_code) = ?', [norm(r.employeeCode)]).first('id');
    if (!pool || !employee) { record('9 Allocations', item.row, 'failed', 'License pool or employee not found.'); continue; }
    const open = await db('license_allocations').where({ subscription_id: subscription.id, employee_id: employee.id })
      .whereNull('revoked_at').whereNot('status', 'revoked').first('id');
    if (open) { record('9 Allocations', item.row, 'skipped (already allocated)'); continue; }
    const body = { poolId: pool.id, employeeId: employee.id, allocationDate: r.effectiveDate, effectiveDate: r.effectiveDate, reason: r.reason };
    optional(body, 'expiryDate', r.expiryDate);
    optional(body, 'notes', r.notes);
    await attempt('9 Allocations', item.row, async () => {
      await client.post('/licenses/allocations', body);
      record('9 Allocations', item.row, 'allocated', r.employeeCode);
    });
  }

  for (const item of plan.costRules) {
    const r = item.data;
    const subscription = await subscriptionRow(r.key);
    if (!subscription) { record('10 Cost Rules', item.row, 'failed', 'Subscription was not created.'); continue; }
    if (subscription.status !== 'active') { record('10 Cost Rules', item.row, 'held', 'Subscription is not active yet.'); continue; }
    const exists = await db('subscription_cost_allocation_rules').where({ subscription_id: subscription.id, effective_from: r.effectiveFrom }).first('id');
    if (exists) { record('10 Cost Rules', item.row, 'skipped (already exists)'); continue; }
    const targets = [];
    for (const target of r.targets) {
      const department = await findId('departments', ['LOWER(TRIM(department_name)) = ?', [norm(target.departmentName)]]);
      const entry = { departmentId: department };
      if (r.method === 'percentage') entry.percentage = target.percentage;
      if (r.method === 'manual') entry.amount = target.amount;
      targets.push(entry);
    }
    await attempt('10 Cost Rules', item.row, async () => {
      await client.post('/cost-allocation/subscriptions/' + subscription.id + '/rules',
        { method: r.method, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo ?? null, targets });
      record('10 Cost Rules', item.row, 'created', r.method);
    });
  }

  const tally = results.reduce((acc, result) => {
    const key = result.outcome.split(' (')[0];
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  return { results, tally };
}

module.exports = { ApiError, applyPlan, createApiClient };
