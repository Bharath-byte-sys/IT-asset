'use strict';

// Validates a filled import workbook against the backend rules and the live database
// (read-only) and produces an ordered, idempotent plan. Nothing is written here.

const { lists, sheets } = require('./spec.js');

const DOMAIN_CATEGORY = 'domain registration';
const sheetByKey = Object.fromEntries(sheets.map(sheet => [sheet.key, sheet]));
const norm = value => (value ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();
const isDate = value => {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const cents = value => BigInt(value.split('.')[0]) * 100n + BigInt((value.split('.')[1] ?? '').padEnd(2, '0'));

function isEligibleCostCenter(center) {
  return center?.status === 'active' && center.archived_at == null;
}

function isEligibleDepartment(department) {
  return department?.status === 'active' && department.archived_at == null
    && department.division_status === 'active' && department.division_archived_at == null
    && department.buh_status === 'Active' && department.buh_archived_at == null;
}

function createIssues() {
  const list = [];
  return {
    list,
    error(sheetKey, row, field, message) { list.push({ level: 'error', sheet: sheetByKey[sheetKey]?.name ?? sheetKey, row, field, message }); },
    warn(sheetKey, row, field, message) { list.push({ level: 'warning', sheet: sheetByKey[sheetKey]?.name ?? sheetKey, row, field, message }); },
  };
}

/** Field-level checks from spec.js. Returns a normalized copy of the row. */
function checkRow(sheet, row, issues) {
  const out = { rowNumber: row.rowNumber };
  for (const [header, key, rule] of sheet.columns) {
    let value = row[key];
    if (value === null || value === undefined) {
      if (rule.req) issues.error(sheet.key, row.rowNumber, header, 'Required value is blank.');
      out[key] = null;
      continue;
    }
    const fail = message => { issues.error(sheet.key, row.rowNumber, header, message); value = null; };
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail('Contains control characters.');
    else if (rule.max && [...value].length > rule.max) fail('Longer than ' + rule.max + ' characters.');
    else switch (rule.type) {
      case 'list': {
        const match = lists[rule.list].find(item => item.toLowerCase() === value.toLowerCase().replace(/[ -]/gu, '_')
          || item.toLowerCase() === value.toLowerCase());
        if (match) value = match; else fail('Use one of: ' + lists[rule.list].join(', ') + '.');
        break;
      }
      case 'email':
        if (!/^[^\s@,;]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/u.test(value)) fail('Enter one valid email address.');
        else value = value.toLowerCase();
        break;
      case 'url': {
        const parsed = URL.canParse(value) ? new URL(value) : null;
        if (!/^https?:\/\//iu.test(value) || !parsed?.hostname || parsed.username || parsed.password) fail('Enter an http:// or https:// address.');
        break;
      }
      case 'date':
        if (!isDate(value)) fail('Enter a real date as YYYY-MM-DD.');
        break;
      case 'int':
        if (!/^\d+$/u.test(value) || Number(value) < (rule.min ?? 0) || Number(value) > (rule.maxValue ?? 2147483647)) {
          fail('Enter a whole number' + (rule.min !== undefined ? ' from ' + rule.min : '') + (rule.maxValue ? ' to ' + rule.maxValue : '') + '.');
        } else value = Number(value);
        break;
      case 'money':
        if (value.includes(',')) fail('Remove thousands separators (use 125000.50, not 1,25,000.50).');
        else if (!/^\d{1,12}(?:\.\d{1,2})?$/u.test(value)) fail('Enter a nonnegative amount with at most two decimals.');
        break;
      case 'percent':
        if (!/^\d{1,3}(?:\.\d{1,4})?$/u.test(value) || Number(value) > 100) fail('Enter a percentage from 0 to 100 (up to four decimals).');
        break;
      case 'rate':
        if (!/^\d{1,12}(?:\.\d{1,12})?$/u.test(value) || Number(value) <= 0) fail('Enter a positive exchange rate.');
        break;
      case 'gst':
        value = value.toUpperCase();
        if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/u.test(value)) fail('Enter a valid 15-character GSTIN.');
        break;
      default: break;
    }
    out[key] = value;
  }
  return out;
}

async function readSnapshot(db) {
  const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
  const date = column => db.raw("DATE_FORMAT(" + column + ", '%Y-%m-%d') AS ??", [column.split('.').pop()]);
  return {
    today,
    vendors: await db('vendors').select('id', 'vendor_name', 'vendor_code', 'status'),
    categories: await db('product_categories').select('id', 'category_name', 'status'),
    licenseTypes: await db('license_types').select('id', 'code', 'name', 'status'),
    products: await db('products as p').leftJoin('product_categories as c', 'c.id', 'p.category_id')
      .select('p.id', 'p.vendor_id', 'p.product_name', 'p.status', 'c.category_name'),
    departments: await db('departments as d').leftJoin('divisions as v', 'v.id', 'd.division_id').leftJoin('buh_master as b', 'b.id', 'v.buh_id')
      .select('d.id', 'd.department_name', 'd.status', 'd.archived_at', 'v.id as division_id', 'v.division_name',
        'v.status as division_status', 'v.archived_at as division_archived_at', 'b.id as buh_id', 'b.buh_code',
        'b.status as buh_status', 'b.archived_at as buh_archived_at'),
    divisions: await db('divisions').select('id', 'division_name', 'buh_id', 'status'),
    buhs: await db('buh_master').select('id', 'buh_code', 'status'),
    costCenters: await db('cost_centers').select('id', 'cost_center_code', 'department_id', 'status', 'archived_at'),
    employees: await db('employees').select('id', 'employee_code', 'is_active', 'department_id', date('exit_date')),
    users: await db('users as u').join('roles as r', 'r.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
      .select('u.id', 'u.status', 'r.code as role', 'e.work_email', 'e.is_active'),
    subscriptions: await db('subscriptions').select('id', 'subscription_reference_id', 'status', 'product_id', 'department_id', 'cost_center_id'),
    pools: await db('subscription_license_pools').select('id', 'subscription_id', 'license_type_id', 'purchased_quantity', 'status'),
    allocations: await db('license_allocations').whereNull('revoked_at').whereNot('status', 'revoked')
      .select('subscription_id', 'employee_id'),
    invoices: await db('subscription_invoices').select('subscription_id', 'invoice_number'),
    rules: await db('subscription_cost_allocation_rules').select('subscription_id', date('effective_from')),
    pricing: await db('subscription_financial_history as f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
      .whereNull('f.effective_to').select('t.subscription_id', 'f.pricing_model'),
    approvalPolicy: await db('app_settings').where('setting_key', 'purchase_approval').first('setting_value')
      .then(row => { try { return row ? JSON.parse(row.setting_value) : null; } catch { return null; } }),
  };
}

function index(rows, keyOf) {
  const map = new Map();
  for (const row of rows) map.set(keyOf(row), row);
  return map;
}

/** Builds the plan. `source` comes from readWorkbook(). */
function buildPlan(source, snapshot) {
  const issues = createIssues();
  for (const issue of source.issues) issues.list.push({ level: 'error', ...issue });
  const rows = {};
  for (const sheet of sheets) rows[sheet.key] = (source.data[sheet.key] ?? []).map(row => checkRow(sheet, row, issues));
  const { today } = snapshot;
  const plan = Object.fromEntries(sheets.map(sheet => [sheet.key, []]));
  const dup = (sheetKey, list, keyOf, label) => {
    const seen = new Map();
    for (const row of list) {
      const key = keyOf(row);
      if (!key) continue;
      if (seen.has(key)) issues.error(sheetKey, row.rowNumber, label, 'Duplicate of row ' + seen.get(key) + '.');
      else seen.set(key, row.rowNumber);
    }
  };

  // Lookups: database first, then names introduced by the workbook.
  const dbVendors = index(snapshot.vendors, v => norm(v.vendor_name));
  const dbCategories = index(snapshot.categories, c => norm(c.category_name));
  const dbTypes = index(snapshot.licenseTypes, t => norm(t.code));
  const dbTypeNames = index(snapshot.licenseTypes, t => norm(t.name));
  const dbProducts = index(snapshot.products, p => p.vendor_id + '|' + norm(p.product_name));
  const departments = index(snapshot.departments, d => norm(d.department_name));
  const divisions = index(snapshot.divisions, d => norm(d.division_name));
  const buhs = index(snapshot.buhs, b => norm(b.buh_code));
  const dbCostCenters = index(snapshot.costCenters, c => norm(c.cost_center_code));
  const costCenterByDepartment = index(snapshot.costCenters.filter(c => c.archived_at == null), c => c.department_id);
  const employees = index(snapshot.employees, e => norm(e.employee_code));
  const managers = index(snapshot.users.filter(u => u.role === 'it_manager' && u.status === 'active' && u.is_active), u => norm(u.work_email));
  const dbSubscriptions = index(snapshot.subscriptions.filter(s => s.subscription_reference_id), s => norm(s.subscription_reference_id));

  // 1 Vendors
  dup('vendors', rows.vendors, r => norm(r.vendorName), 'Vendor Name');
  dup('vendors', rows.vendors, r => norm(r.vendorCode), 'Vendor Code');
  const sheetVendors = new Map();
  for (const r of rows.vendors) {
    if (!r.vendorName) continue;
    if ((r.contactName === null) !== (r.contactEmail === null)) {
      issues.error('vendors', r.rowNumber, 'Contact Name / Contact Email', 'Give both the contact name and email, or neither.');
    }
    if (r.vendorCode && snapshot.vendors.some(v => norm(v.vendor_code) === norm(r.vendorCode) && norm(v.vendor_name) !== norm(r.vendorName))) {
      issues.error('vendors', r.rowNumber, 'Vendor Code', 'This code already belongs to a different vendor in AssetCentral.');
    }
    const existing = dbVendors.get(norm(r.vendorName));
    sheetVendors.set(norm(r.vendorName), r);
    plan.vendors.push({ row: r.rowNumber, action: existing ? 'skip' : 'create', existingId: existing?.id ?? null, data: r });
  }
  const vendorKnown = name => dbVendors.has(norm(name)) || sheetVendors.has(norm(name));
  const vendorActive = name => (dbVendors.get(norm(name))?.status ?? sheetVendors.get(norm(name))?.status) === 'active';

  // 2 Categories
  dup('categories', rows.categories, r => norm(r.categoryName), 'Category Name');
  const sheetCategories = new Map();
  for (const r of rows.categories) {
    if (!r.categoryName) continue;
    const existing = dbCategories.get(norm(r.categoryName));
    if (!existing && norm(r.categoryName) === DOMAIN_CATEGORY) {
      issues.error('categories', r.rowNumber, 'Category Name', '"Domain Registration" is reserved and is created by the Domains page, not by import.');
    }
    sheetCategories.set(norm(r.categoryName), r);
    plan.categories.push({ row: r.rowNumber, action: existing ? 'skip' : 'create', existingId: existing?.id ?? null, data: r });
  }
  const categoryName = name => dbCategories.get(norm(name))?.category_name ?? sheetCategories.get(norm(name))?.categoryName ?? null;

  // 3 License types
  dup('licenseTypes', rows.licenseTypes, r => norm(r.code), 'License Type Code');
  dup('licenseTypes', rows.licenseTypes, r => norm(r.name), 'License Type Name');
  const sheetTypes = new Map();
  for (const r of rows.licenseTypes) {
    if (!r.code) continue;
    if (/^demo-/iu.test(r.code)) issues.error('licenseTypes', r.rowNumber, 'License Type Code', 'Codes starting with DEMO- are reserved.');
    const existing = dbTypes.get(norm(r.code));
    if (!existing && r.name && dbTypeNames.has(norm(r.name))) {
      issues.error('licenseTypes', r.rowNumber, 'License Type Name', 'This name already belongs to another license type code.');
    }
    sheetTypes.set(norm(r.code), r);
    plan.licenseTypes.push({ row: r.rowNumber, action: existing ? 'skip' : 'create', existingId: existing?.id ?? null, data: r });
  }
  const typeKnown = code => dbTypes.has(norm(code)) || sheetTypes.has(norm(code));

  // 4 Products
  dup('products', rows.products, r => norm(r.vendorName) + '|' + norm(r.productName), 'Product Name');
  const sheetProducts = new Map();
  for (const r of rows.products) {
    if (!r.productName || !r.vendorName) continue;
    if (!vendorKnown(r.vendorName)) issues.error('products', r.rowNumber, 'Vendor Name', 'Vendor not found on sheet 1 or in AssetCentral.');
    if (r.categoryName && !categoryName(r.categoryName)) issues.error('products', r.rowNumber, 'Category Name', 'Category not found on sheet 2 or in AssetCentral.');
    if (r.defaultLicenseTypeCode && !typeKnown(r.defaultLicenseTypeCode)) {
      issues.error('products', r.rowNumber, 'Default License Type Code', 'License type not found on sheet 3 or in AssetCentral.');
    }
    const vendor = dbVendors.get(norm(r.vendorName));
    const existing = vendor ? dbProducts.get(vendor.id + '|' + norm(r.productName)) : null;
    sheetProducts.set(norm(r.vendorName) + '|' + norm(r.productName), r);
    plan.products.push({ row: r.rowNumber, action: existing ? 'skip' : 'create', existingId: existing?.id ?? null, data: r });
  }
  const productOf = (vendorName, productName) => {
    const vendor = dbVendors.get(norm(vendorName));
    const dbProduct = vendor ? dbProducts.get(vendor.id + '|' + norm(productName)) : null;
    if (dbProduct) return { category: dbProduct.category_name, active: dbProduct.status === 'active' };
    const row = sheetProducts.get(norm(vendorName) + '|' + norm(productName));
    return row ? { category: categoryName(row.categoryName), active: row.status === 'active' } : null;
  };

  // 5 Cost centers
  dup('costCenters', rows.costCenters, r => norm(r.costCenterCode), 'Cost Center Code');
  dup('costCenters', rows.costCenters, r => norm(r.departmentName), 'Department Name');
  const sheetCostCenters = new Map();
  for (const r of rows.costCenters) {
    if (!r.costCenterCode) continue;
    const department = r.departmentName ? departments.get(norm(r.departmentName)) : null;
    if (r.departmentName && !department) issues.error('costCenters', r.rowNumber, 'Department Name', 'Department not found (see the Reference sheet).');
    else if (department && (!department.division_id || !department.buh_id)) {
      issues.error('costCenters', r.rowNumber, 'Department Name', 'This department is not linked to a division and BUH yet.');
    }
    const existing = dbCostCenters.get(norm(r.costCenterCode));
    const taken = department ? costCenterByDepartment.get(department.id) : null;
    if (!existing && department?.buh_id && department.division_id && !isEligibleDepartment(department)) {
      issues.error('costCenters', r.rowNumber, 'Department Name', 'Choose an active Department with an active Division and BUH. Archived organization records are unavailable.');
    }
    if (!existing && taken) issues.error('costCenters', r.rowNumber, 'Department Name', 'This department already has cost center ' + taken.cost_center_code + '.');
    if (existing && department && existing.department_id !== department.id) {
      issues.error('costCenters', r.rowNumber, 'Cost Center Code', 'This code already exists for a different department.');
    }
    sheetCostCenters.set(norm(r.costCenterCode), { ...r, departmentId: department?.id ?? null });
    plan.costCenters.push({ row: r.rowNumber, action: existing ? 'skip' : 'create', existingId: existing?.id ?? null, data: r });
  }

  // 6 Subscriptions
  dup('subscriptions', rows.subscriptions, r => norm(r.key), 'Subscription Key');
  const sheetSubscriptions = new Map();
  for (const r of rows.subscriptions) {
    if (!r.key) continue;
    const row = r.rowNumber;
    const existing = dbSubscriptions.get(norm(r.key));
    if (/^demo-/iu.test(r.key)) issues.error('subscriptions', row, 'Subscription Key', 'Keys starting with DEMO- are reserved.');
    const product = r.vendorName && r.productName ? productOf(r.vendorName, r.productName) : null;
    if (r.vendorName && !vendorKnown(r.vendorName)) issues.error('subscriptions', row, 'Vendor Name', 'Vendor not found on sheet 1 or in AssetCentral.');
    else if (r.vendorName && !vendorActive(r.vendorName)) issues.error('subscriptions', row, 'Vendor Name', 'The vendor must be active.');
    if (r.productName && r.vendorName && !product) issues.error('subscriptions', row, 'Product Name', 'Product not found for this vendor.');
    else if (product && !product.active) issues.error('subscriptions', row, 'Product Name', 'The product must be active.');
    let scope = null;
    if (r.scopeType && ['organization', 'unassigned'].includes(r.scopeType)) {
      if (r.scopeName) issues.error('subscriptions', row, 'Scope Name', 'Leave blank for organization or unassigned scope.');
    } else if (r.scopeType) {
      scope = !r.scopeName ? null : r.scopeType === 'buh' ? buhs.get(norm(r.scopeName))
        : r.scopeType === 'division' ? divisions.get(norm(r.scopeName)) : departments.get(norm(r.scopeName));
      if (!scope) issues.error('subscriptions', row, 'Scope Name', 'Enter an existing ' + (r.scopeType === 'buh' ? 'BUH code' : r.scopeType + ' name') + ' (see the Reference sheet).');
    }
    const scopeId = scope?.id ?? null;
    const departmentScope = r.scopeType === 'department' ? scope : null;
    if (!existing && departmentScope && !isEligibleDepartment(departmentScope)) {
      issues.error('subscriptions', row, 'Scope Name', 'Choose an active Department with an active Division and BUH. Archived organization records are unavailable.');
    }
    let costCenterLookupCode;
    if (r.costCenterCode) {
      if (r.scopeType !== 'department') issues.error('subscriptions', row, 'Cost Center Code', 'A cost center needs Scope = department.');
      const code = norm(r.costCenterCode);
      const center = dbCostCenters.get(code) ?? sheetCostCenters.get(code);
      const centerDepartment = center?.department_id ?? center?.departmentId;
      const preservesAssignment = existing?.cost_center_id != null && center?.id === existing.cost_center_id
        && scopeId === existing.department_id;
      if (!center) issues.error('subscriptions', row, 'Cost Center Code', 'Cost center not found on sheet 5 or in AssetCentral.');
      else if (departmentScope && centerDepartment !== scopeId) issues.error('subscriptions', row, 'Cost Center Code', 'The cost center belongs to a different department.');
      else if (!preservesAssignment && !isEligibleCostCenter(center)) {
        issues.error('subscriptions', row, 'Cost Center Code', 'Choose an active, unarchived Cost Center.');
      }
      costCenterLookupCode = center?.cost_center_code?.trim() ?? code;
    }
    if (r.ownerEmployeeCode) {
      const employee = employees.get(norm(r.ownerEmployeeCode));
      if (!employee) issues.error('subscriptions', row, 'Owner Employee Code', 'Employee code not found.');
      else if (!employee.is_active || employee.exit_date) issues.error('subscriptions', row, 'Owner Employee Code', 'The owner must be an active employee.');
    }
    if (r.responsibleManagerEmail && !managers.has(norm(r.responsibleManagerEmail))) {
      issues.error('subscriptions', row, 'Responsible IT Manager Email', 'No active IT Manager account uses this email.');
    }
    if (r.startDate && r.endDate && r.endDate <= r.startDate) issues.error('subscriptions', row, 'End Date', 'End Date must follow Start Date.');
    if (r.endDate && r.billingStartDate && r.billingStartDate > r.endDate) issues.error('subscriptions', row, 'Billing Start Date', 'Billing cannot start after the contract ends.');
    if (r.renewalDate && ((r.startDate && r.renewalDate <= r.startDate) || (r.endDate && r.renewalDate > r.endDate))) {
      issues.error('subscriptions', row, 'Renewal Date', 'Renewal Date must be after Start Date and on or before End Date.');
    }
    if (r.billingCycle === 'one_time' && (r.renewalDate || r.autoRenewal === 'Yes' || r.renewalNoticeDays !== null)) {
      issues.error('subscriptions', row, 'Billing Cycle', 'one_time purchases take no renewal date, auto renewal or notice days.');
    }
    if (r.endDate && r.endDate < today) {
      issues.warn('subscriptions', row, 'End Date', 'Contract ended before today: it will be saved as a Draft for the record but cannot be activated.');
    }
    sheetSubscriptions.set(norm(r.key), { ...r, scopeId, category: product?.category ?? null, existing });
    plan.subscriptions.push({ row, action: existing ? 'skip' : 'create', existingId: existing?.id ?? null, data: r, scopeId, costCenterLookupCode });
  }
  const subscriptionFor = (sheetKey, r, field = 'Subscription Key') => {
    const sub = sheetSubscriptions.get(norm(r.key));
    const existing = dbSubscriptions.get(norm(r.key));
    if (!sub && !existing) issues.error(sheetKey, r.rowNumber, field, 'Subscription Key not found on sheet 6 or in AssetCentral.');
    return { sub, existing };
  };

  // 7 Purchases
  dup('purchases', rows.purchases, r => norm(r.key), 'Subscription Key');
  const purchases = new Map();
  for (const r of rows.purchases) {
    if (!r.key) continue;
    const row = r.rowNumber;
    const { sub, existing } = subscriptionFor('purchases', r);
    const isDomain = norm(sub?.category) === DOMAIN_CATEGORY;
    if (sub && !isDomain && !r.licenseTypeCode) issues.error('purchases', row, 'License Type Code', 'Required for seat-based products.');
    if (r.licenseTypeCode && !typeKnown(r.licenseTypeCode)) issues.error('purchases', row, 'License Type Code', 'License type not found on sheet 3 or in AssetCentral.');
    if (isDomain && (r.licenseTypeCode || r.purchasedQuantity !== 0 || r.pricingModel !== 'fixed')) {
      issues.error('purchases', row, 'License Type Code', 'Domain registrations use fixed pricing, quantity 0 and no license type.');
    }
    if (!isDomain && r.purchasedQuantity === 0) issues.error('purchases', row, 'Purchased Quantity', 'Enter at least 1 seat.');
    if (r.pricingModel === 'per_seat' && (r.unitPrice === null || r.fixedPrice !== null)) {
      issues.error('purchases', row, 'Unit Price', 'per_seat needs Unit Price and no Fixed Price.');
    }
    if (r.pricingModel === 'fixed' && (r.fixedPrice === null || r.unitPrice !== null)) {
      issues.error('purchases', row, 'Fixed Price', 'fixed needs Fixed Price and no Unit Price.');
    }
    if (r.currency && !/^[A-Za-z]{3}$/u.test(r.currency)) issues.error('purchases', row, 'Currency', 'Enter a three-letter currency code.');
    if ((r.exchangeCurrency === null) !== (r.exchangeRate === null)) issues.error('purchases', row, 'Exchange Rate', 'Give Exchange Currency and Exchange Rate together.');
    if (r.exchangeCurrency && r.currency && norm(r.exchangeCurrency) === norm(r.currency)) issues.error('purchases', row, 'Exchange Currency', 'Choose a different currency.');
    if ((r.billingCycle === 'other_multi_year') !== (r.billingMonths !== null)) {
      issues.error('purchases', row, 'Billing Months', 'Billing Months is required for other_multi_year and not allowed otherwise.');
    }
    if (r.billingCycle === 'one_time' ? r.renewalDate !== null : r.billingCycle && (!r.renewalDate || (r.effectiveFrom && r.renewalDate <= r.effectiveFrom))) {
      issues.error('purchases', row, 'Renewal Date', r.billingCycle === 'one_time' ? 'one_time purchases have no renewal date.' : 'Enter a renewal date after Effective From.');
    }
    const policy = snapshot.approvalPolicy;
    if (policy?.mode === 'threshold' && r.currency && policy.currency && r.currency.toUpperCase() !== policy.currency) {
      issues.error('purchases', row, 'Currency', 'The approval policy threshold is in ' + policy.currency + '; purchases in another currency are refused. Ask the policy owner to review it, or record the purchase in ' + policy.currency + '.');
    }
    if (r.verified && r.verified !== 'Yes') issues.error('purchases', row, 'Contract Verified', 'Set to Yes only after checking the row against the contract or invoice.');
    const price = r.pricingModel === 'fixed' ? r.fixedPrice : r.unitPrice;
    if (price && r.discountAmount && /^\d/u.test(price)) {
      const subtotal = r.pricingModel === 'fixed' ? cents(price) : cents(price) * BigInt(r.purchasedQuantity ?? 0);
      if (cents(r.discountAmount) > subtotal) issues.error('purchases', row, 'Discount Amount', 'The discount exceeds the purchase subtotal.');
    }
    if (sub) {
      if (sub.billingCycle && r.billingCycle && sub.billingCycle !== r.billingCycle) {
        issues.warn('purchases', row, 'Billing Cycle', 'Differs from the subscription Billing Cycle (' + sub.billingCycle + ').');
      }
      if (sub.maximumAllowedUsers && r.purchasedQuantity > sub.maximumAllowedUsers) {
        issues.error('purchases', row, 'Purchased Quantity', 'Exceeds the subscription Maximum Allowed Users.');
      }
    }
    // Activation rules (subscription-purchase.service prepareOpeningPurchase).
    let activatable = true;
    const block = (field, message) => { activatable = false; issues.warn('purchases', row, field, message + ' The subscription stays a Draft until a current purchase is entered.'); };
    if (r.effectiveFrom && r.effectiveFrom > today) block('Effective From', 'Effective From is in the future.');
    if (r.renewalDate && r.renewalDate < today) block('Renewal Date', 'Renewal Date is before today.');
    if (sub?.startDate && r.effectiveFrom && r.effectiveFrom < sub.startDate) issues.error('purchases', row, 'Effective From', 'Effective From is before the subscription Start Date.');
    if (sub?.endDate) {
      if (r.effectiveFrom && r.effectiveFrom >= sub.endDate) issues.error('purchases', row, 'Effective From', 'Effective From must be before the subscription End Date.');
      if (r.renewalDate && r.renewalDate > sub.endDate) issues.error('purchases', row, 'Renewal Date', 'Renewal Date is after the subscription End Date.');
      if (today > sub.endDate) block('End Date', 'The contract has ended.');
    }
    const existingSub = existing ?? sub?.existing;
    const alreadyActive = existingSub && existingSub.status !== 'draft';
    if (activatable && existingSub?.status === 'draft' && existingSub.cost_center_id != null) {
      const center = snapshot.costCenters.find(item => item.id === existingSub.cost_center_id);
      const department = snapshot.departments.find(item => item.id === existingSub.department_id);
      if (!isEligibleCostCenter(center) || center.department_id !== department?.id || !isEligibleDepartment(department)) {
        issues.error('purchases', row, 'Subscription Key', 'The saved Cost Center and its organization must be active and unarchived before posting an opening purchase.');
      }
    }
    purchases.set(norm(r.key), { ...r, isDomain, activatable });
    plan.purchases.push({ row, action: alreadyActive ? 'skip' : activatable ? 'activate' : 'hold', data: r });
  }

  // 8 Invoices
  dup('invoices', rows.invoices, r => norm(r.key) + '|' + norm(r.invoiceNumber), 'Invoice Number');
  for (const r of rows.invoices) {
    if (!r.key) continue;
    const { existing } = subscriptionFor('invoices', r);
    if (!purchases.has(norm(r.key)) && existing?.status !== 'active') {
      issues.error('invoices', r.rowNumber, 'Subscription Key', 'Invoices need an activated purchase (sheet 7).');
    }
    if (r.currency && !/^[A-Za-z]{3}$/u.test(r.currency)) issues.error('invoices', r.rowNumber, 'Currency', 'Enter a three-letter currency code.');
    if (r.invoiceDate && r.paymentDueDate && r.paymentDueDate < r.invoiceDate) issues.error('invoices', r.rowNumber, 'Payment Due Date', 'Due date precedes the invoice date.');
    const done = existing && snapshot.invoices.some(i => i.subscription_id === existing.id && norm(i.invoice_number) === norm(r.invoiceNumber));
    plan.invoices.push({ row: r.rowNumber, action: done ? 'skip' : 'create', data: r });
  }

  // 9 Allocations
  dup('allocations', rows.allocations, r => norm(r.key) + '|' + norm(r.employeeCode), 'Employee Code');
  const seatsUsed = new Map();
  for (const r of rows.allocations) {
    if (!r.key) continue;
    const row = r.rowNumber;
    const { existing } = subscriptionFor('allocations', r);
    const purchase = purchases.get(norm(r.key));
    const pool = existing ? snapshot.pools.find(p => p.subscription_id === existing.id && p.status === 'active') : null;
    if (!purchase && !pool) issues.error('allocations', row, 'Subscription Key', 'Allocations need a seat-based purchase (sheet 7) or an existing license pool.');
    if (purchase?.isDomain) issues.error('allocations', row, 'Subscription Key', 'Domain registrations have no seats.');
    const employee = r.employeeCode ? employees.get(norm(r.employeeCode)) : null;
    if (r.employeeCode && !employee) issues.error('allocations', row, 'Employee Code', 'Employee code not found.');
    else if (employee && (!employee.is_active || employee.exit_date)) issues.error('allocations', row, 'Employee Code', 'The employee is inactive or has exited.');
    if (r.effectiveDate && r.effectiveDate > today) issues.error('allocations', row, 'Effective Date', 'Effective Date cannot be in the future.');
    if (purchase?.effectiveFrom && r.effectiveDate && r.effectiveDate < purchase.effectiveFrom) {
      issues.warn('allocations', row, 'Effective Date', 'Before the purchase Effective From date.');
    }
    if (r.expiryDate && ((r.effectiveDate && r.expiryDate < r.effectiveDate) || r.expiryDate < today)) {
      issues.error('allocations', row, 'Expiry Date', 'Expiry Date cannot precede the Effective Date or today (expired seats are history, not current allocations).');
    }
    const used = (seatsUsed.get(norm(r.key)) ?? 0) + 1;
    seatsUsed.set(norm(r.key), used);
    const capacity = purchase?.purchasedQuantity ?? pool?.purchased_quantity;
    if (capacity !== undefined && capacity !== null && used > capacity) issues.error('allocations', row, 'Subscription Key', 'More allocations than purchased seats (' + capacity + ').');
    const done = existing && employee && snapshot.allocations.some(a => a.subscription_id === existing.id && a.employee_id === employee.id);
    plan.allocations.push({ row, action: done ? 'skip' : purchase && !purchase.activatable ? 'hold' : 'create', data: r });
  }

  // 10 Cost rules: group by subscription and effective date.
  const groups = new Map();
  for (const r of rows.costRules) {
    if (!r.key || !r.effectiveFrom) continue;
    const id = norm(r.key) + '|' + r.effectiveFrom;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(r);
  }
  for (const group of groups.values()) {
    const [first] = group;
    const row = first.rowNumber;
    const { sub, existing } = subscriptionFor('costRules', first);
    if (new Set(group.map(r => r.method)).size > 1 || new Set(group.map(r => r.effectiveTo ?? '')).size > 1) {
      issues.error('costRules', row, 'Method', 'All rows of one rule (same key and Effective From) need the same Method and Effective To.');
    }
    const method = first.method;
    const usesTargets = method && !['dedicated', 'seat_based'].includes(method);
    const targets = group.filter(r => r.departmentName);
    if (!usesTargets && (targets.length || group.length > 1)) issues.error('costRules', row, 'Department Name', method + ' takes one row without departments.');
    if (usesTargets && targets.length !== group.length) issues.error('costRules', row, 'Department Name', 'Each row of this method needs a department.');
    dup('costRules', group, r => norm(r.departmentName), 'Department Name');
    for (const r of targets) {
      if (!departments.has(norm(r.departmentName))) issues.error('costRules', r.rowNumber, 'Department Name', 'Department not found (see the Reference sheet).');
      if (method === 'percentage' && r.percentage === null) issues.error('costRules', r.rowNumber, 'Percentage', 'Required for the percentage method.');
      if (method !== 'percentage' && r.percentage !== null) issues.error('costRules', r.rowNumber, 'Percentage', 'Only for the percentage method.');
      if (method === 'manual' && r.amount === null) issues.error('costRules', r.rowNumber, 'Manual Amount', 'Required for the manual method.');
      if (method !== 'manual' && r.amount !== null) issues.error('costRules', r.rowNumber, 'Manual Amount', 'Only for the manual method.');
    }
    if (method === 'percentage') {
      const total = targets.reduce((sum, r) => sum + (r.percentage ? Math.round(Number(r.percentage) * 10000) : 0), 0);
      if (total !== 1000000) issues.error('costRules', row, 'Percentage', 'Percentages of this rule total ' + total / 10000 + ', not 100.');
    }
    if (method === 'manual') {
      const month = first.effectiveFrom.slice(0, 7);
      const [y, m] = month.split('-').map(Number);
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      if (first.effectiveFrom !== month + '-01' || first.effectiveTo !== last) issues.error('costRules', row, 'Effective To', 'manual rules must cover exactly one calendar month.');
    }
    const pricing = purchases.get(norm(first.key))?.pricingModel
      ?? (existing ? snapshot.pricing.find(p => p.subscription_id === existing.id)?.pricing_model : null);
    if (method && method !== 'dedicated' && pricing && pricing !== (method === 'seat_based' ? 'per_seat' : 'fixed')) {
      issues.error('costRules', row, 'Method', method + ' needs ' + (method === 'seat_based' ? 'per_seat' : 'fixed') + ' pricing; this subscription is ' + pricing + '.');
    }
    if (method === 'dedicated' && sub && sub.scopeType !== 'department') {
      issues.error('costRules', row, 'Method', 'dedicated needs the subscription Scope = department.');
    }
    if (first.effectiveTo && first.effectiveTo < first.effectiveFrom) issues.error('costRules', row, 'Effective To', 'Effective To precedes Effective From.');
    const done = existing && snapshot.rules.some(x => x.subscription_id === existing.id && x.effective_from === first.effectiveFrom);
    plan.costRules.push({ row, action: done ? 'skip' : 'create', data: { ...first, targets } });
  }

  const errors = issues.list.filter(i => i.level === 'error');
  const summary = Object.fromEntries(sheets.map(sheet => [sheet.name, plan[sheet.key].reduce((acc, item) => {
    acc[item.action] = (acc[item.action] ?? 0) + 1; return acc;
  }, { rows: rows[sheet.key].length })]));
  return { ready: errors.length === 0, today, summary, errors: errors.length, warnings: issues.list.length - errors.length, issues: issues.list, plan };
}

module.exports = { buildPlan, readSnapshot, norm };
