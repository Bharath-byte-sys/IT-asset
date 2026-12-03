'use strict';

// Phase 1 vendor, product and subscription restoration from the two supplied source workbooks.
//
//   npm.cmd run import:phase1-catalog -- --dry-run
//   npm.cmd run import:phase1-catalog -- --apply
//
// Sources (default): backend/private-imports/AssetCentral_Vendors.xlsx and AssetCentral_Subscription_Data.xlsx.
// --dry-run only reads the database. --apply writes through the existing catalog service and the subscription
// import repository, one transaction per record, attributed to the active IT Admin account in the audit log.
// Every subscription is saved as a Draft: the sources hold no contract dates, quantities or license details,
// so nothing is activated and no license pool, allocation, financial history, renewal or approval is created.
// Re-running is safe: categories, vendors and products are matched by name and subscriptions by source key.

const path = require('node:path');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { parseArgs } = require('node:util');
const JSZip = require('jszip');
const { closeDatabase, getDatabase } = require('../config/database.js');
const { writeAuditEvent } = require('../modules/audit/audit.service.js');
const { createCatalogService } = require('../modules/vendors/catalog.service.js');
const { DOMAIN_CATEGORY_NAME } = require('../modules/vendors/catalog.repository.js');
const { createSubscriptionRepository } = require('../modules/subscriptions/subscription.repository.js');
const { readImportEntry } = require('../modules/subscriptions/subscription-draft.validation.js');

const TARGET_DATABASE = 'it_asset_management';
const privateDir = path.resolve(__dirname, '../../private-imports');
const VENDOR_HEADERS = ['Vendor Name', 'Contact Name', 'Contact Email', 'Department', 'Company', 'Status'];
const SOURCE_HEADERS = ['Domain', 'Domain ID', 'Renewal', '3year', '2year', 'Yearly INR Amount', 'Monthly INR Amount',
  'Yearly USD Amount', 'Monthly usd', 'Division', 'Department', 'Dep-Heads', 'Finance Terms'];
const CYCLES = { yearly: 'yearly', monthly: 'monthly', '2 year': 'two_year', '3 year': 'three_year' };

// Reviewed source-service mapping. `vendor` is the exact Vendor Name from AssetCentral_Vendors.xlsx.
// `group: true` keeps account-level entries of one service, cycle and currency together as one Draft
// (a combined Service Review that the License module asks to confirm before any pool is created).
const SERVICES = [
  { source: 'Hostinger', vendor: 'Hostinger PTE', product: 'Domain Registration', category: DOMAIN_CATEGORY_NAME, kind: 'domain',
    note: 'Source name "Hostinger"; the vendor master has one Hostinger record, "Hostinger PTE".' },
  { source: 'GoDaddy', vendor: 'GoDaddy', product: 'Domain Registration', category: DOMAIN_CATEGORY_NAME, kind: 'domain' },
  { source: 'WIX', vendor: 'WIX', product: 'Wix Website', category: 'Website Services', kind: 'website' },
  { source: 'n8n', vendor: 'n8n', product: 'n8n', category: 'Software Subscriptions', kind: 'service' },
  { source: 'Claude code', vendor: 'Anthropic', product: 'Claude Code', category: 'Software Subscriptions', kind: 'service', group: true,
    note: 'Claude Code is an Anthropic product; Anthropic is the vendor-master record.' },
  { source: 'Cursor -AI powered', vendor: 'Cursor.ai', product: 'Cursor', category: 'Software Subscriptions', kind: 'service' },
  { source: 'SLACK', vendor: 'Slack', product: 'Slack', category: 'Communication Services', kind: 'service', group: true },
  { source: 'Vonage', vendor: 'Vonage', product: 'Vonage', category: 'Communication Services', kind: 'service', group: true },
  { source: 'Google Workspace', vendor: 'Google India Private Limited', product: 'Google Workspace', category: 'Communication Services',
    kind: 'service', group: true, note: 'Google India Private Limited is the only Google record in the vendor master.' },
  { source: 'Quadra Systems. Net', vendor: 'QUADRASYSTEMS.NET INDIA PRIVATE LIMITED', product: 'O365', category: 'Communication Services',
    kind: 'service', note: 'Source name "Quadra Systems. Net" matches QUADRASYSTEMS.NET INDIA PRIVATE LIMITED.' },
  { source: 'Quadra Systems.', identifier: 'Net firewall', vendor: 'QUADRASYSTEMS.NET INDIA PRIVATE LIMITED', product: 'Firewall',
    category: 'Network Security', kind: 'service',
    note: 'Source splits "Quadra Systems.Net" across two columns ("Quadra Systems." + "Net firewall").' },
  { source: 'Bharati Airtel Sim Card', vendor: 'Airtel', product: 'Airtel SIM Card', category: 'Telecommunications', kind: 'service', group: true },
  { source: 'Sukra Peak Solutions', vendor: 'SUKRA PEAK TECH SYSTEMS', product: 'Rental Printer', category: 'Equipment Rental', kind: 'service',
    note: 'Source name "Sukra Peak Solutions"; the vendor master has one Sukra Peak record (copier/printer supplier contact).' },
  { source: 'Shri Omkar Systems', identifier: 'Spares', vendor: 'SHRI OMKAR SYSTEMS', product: 'Spares', category: 'Hardware & Spares', kind: 'service' },
  { source: 'Shri Omkar Systems', identifier: 'Rental Laptop', vendor: 'SHRI OMKAR SYSTEMS', product: 'Rental Laptop', category: 'Equipment Rental', kind: 'service' },
  { source: 'Vultr Subscription- Vultr.com', vendor: 'Vultr', product: 'Cloud Storage', category: 'Cloud Infrastructure', kind: 'service' },
  { source: 'Tata teleservices', hold: 'Three distinct Tata vendor records exist (TATA LEASE LINE 500MBPS, TATA LEASE LINE 100 MBPS, '
    + 'Tata Tele NXTGEN Solutions Limited). The source names only "Tata teleservices", so the contracting record cannot be identified.' },
];
const NO_VENDOR = ['Docusign', 'PV Syst SAS', 'Keka software technologies', 'ETAP Subscription Power Simulator', 'Microsoft UK',
  'Adobe Inc', 'Auto Desk', 'UnoTeam Software Private Limited', 'Izaap Technologies Pvt Ltd', 'Runway Pro', 'Microsoft Azure'];

const key = value => String(value ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();
const blank = value => value === null || value === undefined || String(value).trim() === '';
const num = value => blank(value) ? null : Number(value);
const cents = value => Math.round(Number(value) * 100);
const money = c => (c < 0 ? '-' : '') + Math.floor(Math.abs(c) / 100) + '.' + String(Math.abs(c) % 100).padStart(2, '0');
const slug = value => String(value).replace(/[^A-Za-z0-9]+/gu, '_').replace(/^_|_$/gu, '').slice(0, 60);

// ---------- Workbook reader (read-only; the supplied files use prefixed tags and absolute part targets) ----------
const decode = s => s.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&apos;/gu, "'")
  .replace(/&#(\d+);/gu, (m, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/giu, (m, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/gu, '&');
const texts = xml => (xml.match(/<t(?:\s[^>]*)?>[\s\S]*?<\/t>|<t(?:\s[^>]*)?\/>/gu) || [])
  .map(t => decode(t.replace(/^<t[^>]*>|<\/t>$|^<t[^>]*\/>$/gu, ''))).join('');
const columnIndex = ref => [...ref.replace(/\d+/gu, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readTable(file, headers) {
  const bytes = readFileSync(file);
  const zip = await JSZip.loadAsync(bytes);
  const part = async name => {
    const entry = zip.file(name);
    if (!entry) throw new Error(path.basename(file) + ' is missing ' + name + '.');
    return (await entry.async('string')).replace(/<(\/?)x:/gu, '<$1');
  };
  const sheetName = decode(((await part('xl/workbook.xml')).match(/<sheet\b[^>]*\bname="([^"]*)"/u) || [])[1] ?? '');
  const shared = zip.file('xl/sharedStrings.xml') ? ((await part('xl/sharedStrings.xml')).match(/<si>[\s\S]*?<\/si>/gu) || []).map(texts) : [];
  const sheet = await part('xl/worksheets/sheet1.xml');
  const grid = [];
  for (const row of sheet.match(/<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/gu) || []) {
    const number = Number(row.match(/\br="(\d+)"/u)[1]);
    const cells = [];
    for (const cell of row.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/gu) || []) {
      const ref = cell.match(/\br="([A-Z]+\d+)"/u)[1];
      const type = (cell.match(/\bt="([^"]+)"/u) || [])[1];
      const raw = (cell.match(/<v>([\s\S]*?)<\/v>/u) || [])[1];
      let value = null;
      if (type === 's') value = shared[Number(raw)];
      else if (type === 'inlineStr') value = texts(cell);
      else if (type === 'str' || type === 'e') value = raw === undefined ? null : decode(raw);
      else if (type === 'b') value = raw === '1';
      else if (raw !== undefined) value = Number(raw);
      if (cell.includes('<f>')) throw new Error(path.basename(file) + ' ' + ref + ' holds a formula; supply values only.');
      cells[columnIndex(ref)] = value === '' ? null : value;
    }
    grid.push({ number, cells });
  }
  const [head, ...body] = grid;
  if (!head || headers.some((h, i) => head.cells[i] !== h) || head.cells.length > headers.length) {
    throw new Error(path.basename(file) + ': expected the columns ' + headers.join(', ') + '.');
  }
  const rows = body.filter(row => row.cells.some(value => !blank(value))).map(row => ({
    rowNumber: row.number,
    values: Object.fromEntries(headers.map((h, i) => [h, row.cells[i] ?? null])),
  }));
  return { filename: path.basename(file), sha256: createHash('sha256').update(bytes).digest('hex'), sheetName, rows };
}

// ---------- Organization matching (approved rule: master department = source base name + division suffix) ----------
function organizationMatcher(divisions, departments) {
  const divisionByName = new Map(divisions.map(d => [key(d.division_name), d]));
  return (divisionText, departmentText) => {
    const division = String(divisionText ?? '').trim();
    const department = String(departmentText ?? '').trim();
    if (!division && !department) return { scopeType: 'unassigned', scopeId: null, match: 'blank' };
    if (key(division) === 'org' && key(department) === 'org') return { scopeType: 'organization', scopeId: null, match: 'organization' };
    const found = divisionByName.get(key(division));
    if (!found) return { scopeType: 'unassigned', scopeId: null, match: 'division_not_found' };
    const inDivision = departments.filter(d => d.division_id === found.id && d.status === 'active');
    const exact = inDivision.find(d => key(d.department_name) === key(department));
    if (exact) return { scopeType: 'department', scopeId: exact.id, divisionId: found.id, match: 'exact', departmentName: exact.department_name };
    const suffix = (found.division_name.match(/\((S|L)\)\s*$/u) || [])[1];
    const base = department.replace(/\s*\((?:PS|PL|S|L)\)\s*$/u, '').replace(/^R&D$/iu, 'Research & Development').trim();
    const alias = inDivision.find(d => [base + (suffix ? ' (' + suffix + ')' : ''), base].some(name => key(d.department_name) === key(name)));
    if (alias) return { scopeType: 'department', scopeId: alias.id, divisionId: found.id, match: 'alias', departmentName: alias.department_name };
    return { scopeType: 'division', scopeId: found.id, divisionId: found.id, match: 'department_not_found' };
  };
}

// ---------- Financial reading ----------
function readCost(values) {
  const flags = [];
  const cycle = CYCLES[key(values.Renewal)] ?? null;
  if (!blank(values.Renewal) && !cycle) flags.push('Unsupported billing cycle "' + values.Renewal + '".');
  const yInr = num(values['Yearly INR Amount']); const mInr = num(values['Monthly INR Amount']);
  const yUsd = num(values['Yearly USD Amount']); const mUsd = num(values['Monthly usd']);
  const two = num(values['2year']); const three = num(values['3year']);
  if (two !== null && yInr !== null && cents(two) !== 2 * cents(yInr)) flags.push('2-year total is not twice the annual amount.');
  if (three !== null && yInr !== null && Math.abs(cents(three) - 3 * cents(yInr)) > 2) flags.push('3-year total is not three times the annual amount.');
  if (cycle === 'two_year' && two === null) flags.push('2-year cycle without a 2-year contract total.');
  if (cycle === 'three_year' && three === null) flags.push('3-year cycle without a 3-year contract total.');
  let primary = null;
  if (mInr !== null) primary = { currency: 'INR', monthly: cents(mInr), basis: 'monthly INR amount' };
  else if (yInr !== null) primary = { currency: 'INR', monthly: Math.round(cents(yInr) / 12), basis: 'annual INR amount / 12' };
  else if (mUsd !== null) primary = { currency: 'USD', monthly: cents(mUsd), basis: 'monthly USD amount' };
  else if (yUsd !== null) primary = { currency: 'USD', monthly: Math.round(cents(yUsd) / 12), basis: 'annual USD amount / 12' };
  if (primary?.currency === 'INR' && mUsd !== null) {
    const rate = primary.monthly / cents(mUsd);
    if (rate < 94 || rate > 98) flags.push('INR and USD amounts imply ' + rate.toFixed(2) + ' INR/USD, unlike the sheet\'s ~96.');
  }
  if (primary?.currency === 'USD' && yUsd !== null && mUsd !== null && Math.abs(cents(yUsd) - 12 * cents(mUsd)) > 12) {
    flags.push('Yearly USD ' + yUsd + ' is not 12 x monthly USD ' + mUsd + '.');
  }
  if (!primary) flags.push('No amount in the source.');
  const equivalent = primary?.currency === 'INR' && mUsd !== null ? { currency: 'USD', monthly: cents(mUsd) } : null;
  // A recurring monthly figure needs a billing cycle; without one the amount stays in the source entry only.
  const usable = cycle !== null && primary !== null;
  if (!cycle) flags.push('Billing cycle missing: amount kept in the source entry, no monthly cost recorded.');
  return { cycle, primary, equivalent, usable, flags, yInr, two, three, yUsd };
}

function sourceCostOf(costs) {
  if (!costs.every(c => c.usable)) return null;
  const currency = new Set(costs.map(c => c.primary.currency));
  const eqCurrency = new Set(costs.map(c => c.equivalent?.currency ?? 'none'));
  if (currency.size !== 1 || eqCurrency.size !== 1) return null;
  const monthly = costs.reduce((s, c) => s + c.primary.monthly, 0);
  const result = { currency: [...currency][0], monthlyAmount: money(monthly) };
  if (costs[0].equivalent) {
    result.equivalentCurrency = costs[0].equivalent.currency;
    result.equivalentAmount = money(costs.reduce((s, c) => s + c.equivalent.monthly, 0));
  }
  return result;
}

function attribution(costs, entries) {
  const [c] = costs;
  if (entries.length > 1) {
    const unit = c.primary ? c.primary.currency + ' ' + money(c.primary.monthly) : 'n/a';
    const same = costs.every(x => x.primary?.monthly === c.primary?.monthly);
    return 'Sum of ' + entries.length + ' account-level source entries' + (same ? ' at ' + unit + ' per month each' : '')
      + '. Source rows ' + entries.map(e => e.rowNumber).join(', ') + '.';
  }
  const parts = [];
  if (c.two !== null) parts.push('2-year contract total INR ' + money(cents(c.two)));
  if (c.three !== null) parts.push('3-year contract total INR ' + money(cents(c.three)));
  if (c.yInr !== null) parts.push('annual ' + (c.two !== null || c.three !== null ? 'equivalent ' : '') + 'INR ' + money(cents(c.yInr)));
  if (c.yUsd !== null && c.primary?.currency === 'USD') parts.push('annual USD ' + money(cents(c.yUsd)));
  if (c.usable) parts.push('monthly from ' + c.primary.basis);
  else parts.push('no monthly cost recorded because the billing cycle is not stated');
  return ('Source row ' + entries[0].rowNumber + ': ' + parts.join('; ') + '.').slice(0, 255);
}

// ---------- Plan ----------
async function readSnapshot(db) {
  const [[{ name }]] = await db.raw('SELECT DATABASE() AS name');
  if (name !== TARGET_DATABASE) throw new Error('The connection must use ' + TARGET_DATABASE + '.');
  const [admins, divisions, departments, categories, vendors, contacts, products, subscriptions] = await Promise.all([
    db('users as u').join('roles as r', 'r.id', 'u.role_id').where({ 'r.code': 'admin', 'u.status': 'active' }).select('u.id'),
    db('divisions').select('id', 'division_name', 'status'),
    db('departments').select('id', 'department_name', 'division_id', 'status'),
    db('product_categories').select('id', 'category_name', 'status'),
    db('vendors').select('id', 'vendor_name', 'vendor_code', 'status'),
    db('vendor_contacts').select('id', 'vendor_id', 'contact_email'),
    db('products').select('id', 'vendor_id', 'category_id', 'product_name'),
    db('subscriptions').select('id', 'internal_notes'),
  ]);
  return { database: name, admins, divisions, departments, categories, vendors, contacts, products, subscriptions };
}

async function buildPlan(vendorSource, subscriptionSource, snapshot) {
  const { suggestVendorCode } = await import(pathToFileURL(path.resolve(__dirname, '../../../frontend/src/modules/admin/vendors/vendorValues.js')).href);
  const issues = [];
  const issue = (sheet, rowNumber, level, message) => issues.push({ sheet, rowNumber, level, message });

  // Vendors
  const existingVendors = new Map(snapshot.vendors.map(v => [key(v.vendor_name), v]));
  const knownCodes = snapshot.vendors.map(v => ({ vendorCode: v.vendor_code }));
  const seen = new Map();
  const vendors = vendorSource.rows.map(({ rowNumber, values }) => {
    const name = String(values['Vendor Name'] ?? '').trim();
    const contactName = String(values['Contact Name'] ?? '').trim();
    const contactEmail = String(values['Contact Email'] ?? '').trim();
    const status = key(values.Status);
    const problems = [];
    if (!name) problems.push('Vendor Name is blank.');
    if (!contactName || !contactEmail) problems.push('Contact name or email is blank.');
    if (contactEmail && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/u.test(contactEmail)) problems.push('Contact email is not one valid address.');
    if (!['active', 'inactive'].includes(status)) problems.push('Status must be Active or Inactive.');
    if (seen.has(key(name))) problems.push('Duplicate of source row ' + seen.get(key(name)) + '.');
    seen.set(key(name), rowNumber);
    problems.forEach(p => issue('Vendors', rowNumber, 'error', p));
    const existing = existingVendors.get(key(name)) ?? null;
    const vendorCode = existing ? existing.vendor_code : suggestVendorCode(name, knownCodes);
    if (!existing) knownCodes.push({ vendorCode });
    const notes = ['Imported from ' + vendorSource.filename + ' row ' + rowNumber + '.',
      !blank(values.Department) && 'Source department: ' + String(values.Department).trim() + '.',
      !blank(values.Company) && 'Purchasing company: ' + String(values.Company).trim() + '.'].filter(Boolean).join(' ');
    return { rowNumber, name, vendorCode, status, contactName, contactEmail, notes, existingId: existing?.id ?? null,
      action: problems.length ? 'hold' : existing ? 'skip_existing' : 'create' };
  });
  const sharedEmails = Object.entries(vendors.reduce((m, v) => ({ ...m, [key(v.contactEmail)]: [...(m[key(v.contactEmail)] ?? []), v.name] }), {}))
    .filter(([, names]) => names.length > 1);
  for (const [email, names] of sharedEmails) {
    issue('Vendors', null, 'warning', 'Contact ' + email + ' is shared by ' + names.join(', ') + '. Kept as separate vendors, each with its own contact.');
  }
  const vendorByName = new Map(vendors.filter(v => v.action !== 'hold').map(v => [v.name, v]));

  // Source entries -> service mapping
  const match = organizationMatcher(snapshot.divisions, snapshot.departments);
  const departmentName = new Map(snapshot.departments.map(d => [d.id, d.department_name]));
  const divisionName = new Map(snapshot.divisions.map(d => [d.id, d.division_name]));
  const scopeLabel = s => s.scopeType === 'department' ? departmentName.get(s.scopeId) : s.scopeType === 'division' ? divisionName.get(s.scopeId)
    : s.scopeType === 'organization' ? 'Organization-wide' : 'Unassigned';
  const entries = subscriptionSource.rows.map(({ rowNumber, values }) => {
    const service = String(values.Domain ?? '').trim();
    const identifier = blank(values['Domain ID']) ? null : String(values['Domain ID']).trim();
    const rule = SERVICES.find(s => key(s.source) === key(service) && (!s.identifier || key(s.identifier) === key(identifier)));
    const cost = readCost(values);
    const scope = match(values.Division, values.Department);
    const finance = blank(values['Finance Terms']) ? null : String(values['Finance Terms']).trim();
    const entry = { rowNumber, service, identifier, values, rule, cost, scope, finance, outcome: null, reason: null, subscriptionKey: null };
    if (finance && !['COS', 'OPEX', 'G&A'].includes(finance)) cost.flags.push('Unsupported Finance Terms "' + finance + '".');
    if (scope.match === 'division_not_found') cost.flags.push('Division "' + values.Division + '" is not in the organization master.');
    if (scope.match === 'department_not_found') cost.flags.push('Department "' + values.Department + '" is not in division "' + values.Division + '"; division kept.');
    if (!rule) {
      entry.outcome = 'held_no_vendor';
      entry.reason = NO_VENDOR.some(n => key(n) === key(service))
        ? 'No vendor record for "' + service + '" in the supplied vendor master.' : 'Service "' + service + '" has no reviewed mapping.';
    } else if (rule.hold) {
      entry.outcome = 'held_vendor_ambiguous';
      entry.reason = rule.hold;
    } else if (!vendorByName.has(rule.vendor)) {
      entry.outcome = 'held_vendor_invalid';
      entry.reason = 'Mapped vendor "' + rule.vendor + '" is not an importable vendor record.';
    }
    return entry;
  });

  // Group mapped entries into subscriptions
  const groups = new Map();
  for (const entry of entries.filter(e => !e.outcome)) {
    const { rule } = entry;
    const unit = rule.kind === 'domain' || rule.kind === 'website' ? 'item:' + key(entry.identifier)
      : rule.group ? 'group:' + (entry.cost.cycle ?? 'none') + ':' + (entry.cost.primary?.currency ?? 'none') : 'single';
    const id = [rule.vendor, rule.product, unit].join('|');
    if (!groups.has(id)) groups.set(id, { rule, entries: [] });
    groups.get(id).entries.push(entry);
  }
  const productGroups = new Map();
  for (const g of groups.values()) productGroups.set(g.rule.vendor + '|' + g.rule.product, (productGroups.get(g.rule.vendor + '|' + g.rule.product) ?? 0) + 1);

  const subscriptions = [];
  for (const { rule, entries: members } of groups.values()) {
    const [first] = members;
    if (members.length > 1 && !rule.group) throw new Error('Unexpected duplicate source rows ' + members.map(m => m.rowNumber) + ' for ' + rule.product + '.');
    const cycleSet = new Set(members.map(m => m.cost.cycle));
    const cycle = cycleSet.size === 1 ? first.cost.cycle : null;
    const split = rule.group && productGroups.get(rule.vendor + '|' + rule.product) > 1;
    const name = rule.kind === 'domain' || rule.kind === 'website' ? first.identifier
      : rule.product + (split ? ' (' + (cycle ?? 'cycle not stated').replace('_', ' ') + ')' : '');
    const scopes = new Set(members.map(m => m.scope.scopeType + ':' + (m.scope.scopeId ?? '')));
    const scope = scopes.size === 1 ? first.scope : { scopeType: 'unassigned', scopeId: null, match: 'mixed' };
    const finance = new Set(members.map(m => m.finance));
    const sourceKey = rule.kind === 'domain' ? 'DOMAIN-' + slug(first.identifier)
      : rule.kind === 'website' ? 'WEBSITE-' + slug(rule.vendor) + '-' + slug(first.identifier)
      : 'SERVICE-' + slug(rule.vendor) + '-' + slug(rule.product) + (split ? '-' + (cycle ?? 'NONE') : '');
    const workbookSources = members.map(m => ({ sourceKey: 'ROW-' + String(m.rowNumber).padStart(3, '0'),
      filename: subscriptionSource.filename, sheet: subscriptionSource.sheetName, rowNumber: m.rowNumber, values: m.values }));
    const sourceCost = sourceCostOf(members.map(m => m.cost));
    const scopeText = members.length > 1 && scopes.size > 1 ? 'Multiple (' + new Set(members.map(m => key(m.values.Department))).size + ' source departments)'
      : [first.values.Division, first.values.Department].filter(v => !blank(v)).join(' / ') || null;
    const provenance = {
      sourceKey,
      recordType: rule.kind === 'domain' ? 'domain_tracking' : rule.kind === 'website' ? 'website_tracking' : 'service_review',
      sourceCostAttribution: attribution(members.map(m => m.cost), members),
      sourceScope: scopeText ? String(scopeText).slice(0, 100) : null,
      expenseClassification: finance.size === 1 && [...finance][0] && ['COS', 'OPEX', 'G&A'].includes([...finance][0]) ? [...finance][0] : null,
      ...(scope.divisionId && { expectedDivisionId: scope.divisionId }),
      expectedVendorName: rule.vendor,
      expectedProductName: rule.product,
    };
    const draft = { subscriptionName: name, vendorId: 0, productId: 0, billingCycle: cycle, scopeType: scope.scopeType,
      scopeId: scope.scopeId, sourceCost };
    const exists = snapshot.subscriptions.find(s => s.internal_notes?.includes(JSON.stringify(sourceKey)));
    const draftReasons = ['no contract start/end or renewal dates', 'no purchased quantity or license details'];
    if (!cycle) draftReasons.push('billing cycle not stated');
    if (!sourceCost) draftReasons.push('no single recurring monthly cost');
    subscriptions.push({ sourceKey, name, rule, draft, provenance, workbookSources, domain: rule.kind === 'domain',
      scopeLabel: scopeLabel(scope), scopeMatch: scope.match, rows: members.map(m => m.rowNumber),
      action: exists ? 'skip_existing' : 'create', status: 'draft', draftReasons });
    for (const m of members) {
      m.outcome = members.length > 1 ? 'grouped' : rule.kind === 'domain' ? 'domain' : rule.kind === 'website' ? 'website' : 'single';
      m.subscriptionKey = sourceKey;
    }
  }

  // Validate every draft with the application's own import validator.
  for (const s of subscriptions) {
    try {
      readImportEntry({ draft: { ...s.draft, vendorId: 1, productId: 1 }, provenance: s.provenance }, { domainOnly: s.domain });
    } catch (error) {
      issue('Subscription Data', s.rows[0], 'error', s.name + ': ' + error.message);
      s.action = 'hold';
    }
    const notesBytes = Buffer.byteLength(JSON.stringify({ provenance: { ...s.provenance, workbookSources: s.workbookSources } }), 'utf8');
    if (notesBytes > 60000) { issue('Subscription Data', s.rows[0], 'error', s.name + ': source metadata too large.'); s.action = 'hold'; }
  }
  for (const e of entries) for (const f of e.cost.flags) issue('Subscription Data', e.rowNumber, 'warning', f);

  const categoryNames = [...new Set(subscriptions.map(s => s.rule.category))];
  const existingCategories = new Map(snapshot.categories.map(c => [key(c.category_name), c]));
  const categories = categoryNames.map(name => ({ name, protected: name === DOMAIN_CATEGORY_NAME,
    existingId: existingCategories.get(key(name))?.id ?? null, action: existingCategories.has(key(name)) ? 'skip_existing' : 'create' }));
  const productKeys = new Map();
  for (const s of subscriptions) productKeys.set(s.rule.vendor + '|' + s.rule.product, s.rule);
  const products = [...productKeys.values()].map(rule => {
    const vendor = vendorByName.get(rule.vendor);
    const existing = vendor.existingId && snapshot.products.find(p => p.vendor_id === vendor.existingId && key(p.product_name) === key(rule.product));
    return { vendor: rule.vendor, product: rule.product, category: rule.category, existingId: existing?.id ?? null,
      action: existing ? 'skip_existing' : 'create', note: rule.note ?? null };
  });

  const errors = issues.filter(i => i.level === 'error').length;
  const count = (list, action) => list.filter(i => i.action === action).length;
  return {
    ready: errors === 0, database: snapshot.database, actorUserId: snapshot.admins.length === 1 ? snapshot.admins[0].id : null,
    sources: { vendors: { file: vendorSource.filename, sheet: vendorSource.sheetName, sha256: vendorSource.sha256, rows: vendorSource.rows.length },
      subscriptions: { file: subscriptionSource.filename, sheet: subscriptionSource.sheetName, sha256: subscriptionSource.sha256, rows: subscriptionSource.rows.length } },
    summary: {
      vendors: { create: count(vendors, 'create'), skipExisting: count(vendors, 'skip_existing'), hold: count(vendors, 'hold') },
      categories: { create: count(categories, 'create'), skipExisting: count(categories, 'skip_existing') },
      products: { create: count(products, 'create'), skipExisting: count(products, 'skip_existing') },
      subscriptions: { create: count(subscriptions, 'create'), skipExisting: count(subscriptions, 'skip_existing'), hold: count(subscriptions, 'hold'),
        domains: subscriptions.filter(s => s.domain).length, nonDomain: subscriptions.filter(s => !s.domain).length },
      sourceEntries: Object.fromEntries(['domain', 'website', 'single', 'grouped', 'held_no_vendor', 'held_vendor_ambiguous', 'held_vendor_invalid']
        .map(o => [o, entries.filter(e => e.outcome === o).length])),
      errors, warnings: issues.length - errors,
    },
    issues, vendors, categories, products, subscriptions, entries,
  };
}

// ---------- Apply ----------
async function applyPlan(plan, db, log) {
  if (!plan.ready) throw new Error('Import refused: the plan has errors.');
  if (!plan.actorUserId) throw new Error('Exactly one active IT Admin account is required as the audit actor.');
  const audit = { actorUserId: plan.actorUserId };
  const catalog = createCatalogService();
  const repository = createSubscriptionRepository();
  const tally = { categoriesCreated: 0, vendorsCreated: 0, contactsCreated: 0, productsCreated: 0, subscriptionsCreated: 0,
    domainsCreated: 0, termsCreated: 0, skippedExisting: 0, failures: 0 };
  const failures = [];
  const attempt = async (label, operation) => {
    try { return await operation(); } catch (error) {
      tally.failures += 1; failures.push({ label, code: error.code ?? null, message: error.message });
      log('FAILED ' + label + ': ' + (error.code ? error.code + ' ' : '') + error.message);
      return null;
    }
  };

  const categoryIds = new Map((await db('product_categories').select('id', 'category_name')).map(c => [key(c.category_name), c.id]));
  for (const c of plan.categories) {
    if (categoryIds.has(key(c.name))) { tally.skippedExisting += 1; continue; }
    await attempt('category ' + c.name, async () => {
      if (c.protected) {
        // Canonical system category: product services refuse to create it, so it is provisioned once here.
        await db.transaction(async trx => {
          const [id] = await trx('product_categories').insert({ category_name: DOMAIN_CATEGORY_NAME, status: 'active' });
          await writeAuditEvent(trx, { actorUserId: audit.actorUserId, module: 'product_categories', action: 'product_category_created',
            recordId: id, newValues: { categoryName: DOMAIN_CATEGORY_NAME, description: null, status: 'active' },
            remarks: 'Canonical Domain Registration category provisioned for the Phase 1 source import.' });
          categoryIds.set(key(c.name), id);
        });
      } else {
        const item = await catalog.createProductCategory({ categoryName: c.name }, audit);
        categoryIds.set(key(c.name), item.id);
      }
      tally.categoriesCreated += 1;
      log('Category created: ' + c.name);
    });
  }

  const vendorIds = new Map((await db('vendors').select('id', 'vendor_name')).map(v => [key(v.vendor_name), v.id]));
  for (const v of plan.vendors.filter(x => x.action !== 'hold')) {
    if (vendorIds.has(key(v.name))) { tally.skippedExisting += 1; continue; }
    await attempt('vendor ' + v.name, async () => {
      const item = await catalog.createVendor({ vendorName: v.name, vendorCode: v.vendorCode, status: v.status, notes: v.notes,
        contact: { contactName: v.contactName, contactEmail: v.contactEmail } }, audit);
      vendorIds.set(key(v.name), item.id);
      tally.vendorsCreated += 1; tally.contactsCreated += (item.contacts ?? []).length;
      log('Vendor created: ' + v.name + ' [' + item.vendorCode + ']');
    });
  }

  const productIds = new Map((await db('products').select('id', 'vendor_id', 'product_name')).map(p => [p.vendor_id + '|' + key(p.product_name), p.id]));
  for (const p of plan.products) {
    const vendorId = vendorIds.get(key(p.vendor));
    const categoryId = categoryIds.get(key(p.category));
    if (!vendorId || !categoryId) { tally.failures += 1; failures.push({ label: 'product ' + p.product, message: 'Vendor or category missing.' }); continue; }
    if (productIds.has(vendorId + '|' + key(p.product))) { tally.skippedExisting += 1; continue; }
    await attempt('product ' + p.vendor + ' / ' + p.product, async () => {
      const item = await catalog.createProduct({ productName: p.product, vendorId, categoryId, status: 'active' }, audit);
      productIds.set(vendorId + '|' + key(p.product), item.id);
      tally.productsCreated += 1;
      log('Product created: ' + p.vendor + ' / ' + p.product);
    });
  }

  for (const s of plan.subscriptions.filter(x => x.action !== 'hold')) {
    const vendorId = vendorIds.get(key(s.rule.vendor));
    const productId = productIds.get(vendorId + '|' + key(s.rule.product));
    await attempt('subscription ' + s.name, async () => {
      const options = { ...(s.domain ? { domainOnly: true } : { nonDomainOnly: true }), userId: audit.actorUserId };
      const parsed = readImportEntry({ draft: { ...s.draft, vendorId, productId }, provenance: s.provenance }, { domainOnly: s.domain });
      // The validator keeps the core provenance; the source rows are attached unchanged for the register and detail views.
      parsed.provenance = { ...parsed.provenance, recordType: s.provenance.recordType, workbookSources: s.workbookSources,
        ...(s.domain || s.provenance.recordType === 'website_tracking' ? { workbookSource: s.workbookSources[0] } : {}) };
      const [result] = await repository.createImportedDrafts([parsed], options);
      if (!result.inserted) { tally.skippedExisting += 1; return; }
      tally.subscriptionsCreated += 1;
      if (s.domain) tally.domainsCreated += 1;
      if (s.draft.billingCycle) tally.termsCreated += 1;
      log((s.domain ? 'Domain' : 'Subscription') + ' draft created: ' + s.name);
    });
  }
  return { tally, failures };
}

// ---------- Reports ----------
function reconciliationCsv(plan) {
  const cell = v => { const s = v == null ? '' : String(v); return /[",\n]/u.test(s) ? '"' + s.replace(/"/gu, '""') + '"' : s; };
  const byKey = new Map(plan.subscriptions.map(s => [s.sourceKey, s]));
  const head = ['Source Row', 'Domain', 'Domain ID', 'Renewal', 'Outcome', 'Subscription', 'Subscription Key', 'Vendor', 'Product',
    'Category', 'Saved Scope', 'Scope Match', 'Expense Class', 'Monthly Cost Recorded', 'Status', 'Reason / Flags'];
  const lines = plan.entries.map(e => {
    const s = byKey.get(e.subscriptionKey);
    const cost = s?.draft.sourceCost;
    return [e.rowNumber, e.service, e.identifier, e.values.Renewal, e.outcome, s?.name, e.subscriptionKey, s?.rule.vendor, s?.rule.product,
      s?.rule.category, s ? s.scopeLabel : null, e.scope.match, e.finance,
      cost ? cost.currency + ' ' + cost.monthlyAmount + (cost.equivalentCurrency ? ' (' + cost.equivalentCurrency + ' ' + cost.equivalentAmount + ')' : '') : null,
      s ? 'Draft' : 'Not imported', [e.reason, ...e.cost.flags].filter(Boolean).join(' ')].map(cell).join(',');
  });
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}

async function main() {
  const { values } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, apply: { type: 'boolean' },
    vendors: { type: 'string', default: path.join(privateDir, 'AssetCentral_Vendors.xlsx') },
    subscriptions: { type: 'string', default: path.join(privateDir, 'AssetCentral_Subscription_Data.xlsx') },
  } });
  if (Boolean(values['dry-run']) === Boolean(values.apply)) throw new Error('Choose --dry-run or --apply.');
  const db = getDatabase();
  const vendorSource = await readTable(values.vendors, VENDOR_HEADERS);
  const subscriptionSource = await readTable(values.subscriptions, SOURCE_HEADERS);
  const plan = await db.transaction(async trx => buildPlan(vendorSource, subscriptionSource, await readSnapshot(trx)), { readOnly: true });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19);
  const mode = values.apply ? 'apply' : 'dry-run';
  const base = path.join(privateDir, 'phase1-catalog-' + mode + '-' + stamp);
  const write = (file, text) => writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ mode, database: plan.database, ready: plan.ready, sources: plan.sources, summary: plan.summary }, null, 2));
  for (const i of plan.issues.filter(x => x.level === 'error')) console.log('ERROR ' + i.sheet + ' row ' + i.rowNumber + ': ' + i.message);
  let outcome = null;
  if (values.apply) {
    outcome = await applyPlan(plan, db, line => console.log(line));
    console.log(JSON.stringify(outcome.tally, null, 2));
  }
  const { entries, ...rest } = plan;
  write(base + '.json', JSON.stringify({ mode, ...rest, entries: entries.map(({ rule, ...e }) => e), outcome }, null, 2) + '\n');
  write(base + '-reconciliation.csv', reconciliationCsv(plan));
  console.log('Report: ' + base + '.json\nReconciliation: ' + base + '-reconciliation.csv' + (values.apply ? '' : '\nNothing was changed.'));
  if (outcome?.tally.failures) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => closeDatabase());
}

module.exports = { buildPlan, readTable, organizationMatcher, readCost, SERVICES };
