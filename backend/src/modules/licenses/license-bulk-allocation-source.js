'use strict';

const { createHash } = require('node:crypto');
const { AuthError } = require('../auth/auth.service.js');
const { currentPeriod, demoCondition, periodRows, subscriptionScope } = require('../finance/financial-read.service.js');
const { buhDisplayLabelSql } = require('../organization/buh-display-label.js');
const { noteMarker, readDraftNotes } = require('../subscriptions/subscription-draft.validation.js');
const { isSeatlessPurchase } = require('../subscriptions/subscription-opening-source.js');
const { currentLicenseDate, lockPool } = require('./license-allocation-mutations.js');
const { occupiedLicenseSeats } = require('./license-operational-metrics.js');

const sourceKeyPattern = /^[a-z0-9_-]{1,80}$/iu;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const subscriptionFields = ['s.id', 's.status', 's.subscription_name as subscriptionName',
  's.product_id as productId', 'p.product_name as productName', 's.vendor_id as vendorId', 'v.vendor_name as vendorName'];

function text(value) {
  if (Number.isSafeInteger(value) && value > 0) value = String(value);
  return typeof value === 'string' && value.length <= 254 && !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : '';
}

function email(value) {
  const address = text(value).toLowerCase();
  return emailPattern.test(address) ? address : '';
}

function readSourceRows(subscription) {
  const { provenance } = readDraftNotes(subscription.internalNotes).metadata;
  if (!provenance || isSeatlessPurchase(subscription.productCategory, provenance)) return { rows: [], combined: false };
  const { workbookSources, recordType } = provenance;
  const sources = Array.isArray(workbookSources) ? workbookSources : [];
  const rows = sources.flatMap(entry => {
    if (typeof entry?.sourceKey !== 'string' || !sourceKeyPattern.test(entry.sourceKey) ||
        !entry.values || typeof entry.values !== 'object') return [];
    const values = entry.values;
    const account = text(values['Domain ID']);
    const explicitEmail = text(values['Employee Email'] ?? values.Email);
    const explicitCode = text(values['Employee ID'] ?? values['Employee Code']);
    const address = email(explicitEmail || account);
    // An account handle is only usable as an email. Employee codes require a named employee field.
    const code = explicitCode.toLowerCase();
    return [{ sourceKey: entry.sourceKey, address, code, invalidEmail: Boolean(explicitEmail && !address) }];
  });
  return { rows, combined: recordType === 'service_review' && sources.length > 1 };
}

function sourceSubscriptions(db) {
  return subscriptionScope(db).join('vendors as v', 'v.id', 's.vendor_id')
    .whereRaw('NOT ??', [demoCondition(db)])
    .select(...subscriptionFields, 's.internal_notes as internalNotes', 'pc.category_name as productCategory');
}

function publicSubscription({ id, status, subscriptionName, productName, vendorName }) {
  return { id, status, subscriptionName, productName, vendorName };
}

async function readBulkSources(db) {
  const subscriptions = await sourceSubscriptions(db)
    .whereIn('s.status', ['draft', 'pending_approval', 'active', 'suspended'])
    .whereRaw('LOCATE(?, ??) > 0', [noteMarker.trim(), 's.internal_notes'])
    .orderBy(['s.subscription_name', 's.id']);
  return subscriptions.filter(subscription => readSourceRows(subscription).rows.length > 0).map(publicSubscription);
}

async function employeeMatches(db, sources, { lock, hideEmployeeCodes }) {
  const addresses = [...new Set(sources.map(row => row.address).filter(Boolean))];
  const codes = [...new Set(sources.map(row => row.code).filter(Boolean))];
  if (!addresses.length && !codes.length) return [];
  const query = db('employees as e')
    .leftJoin('departments as d', 'd.id', 'e.department_id')
    .leftJoin('divisions as div', 'div.id', 'd.division_id')
    .leftJoin('buh_master as b', 'b.id', 'div.buh_id')
    .where(matches => {
      if (addresses.length) matches.whereIn(db.raw('LOWER(TRIM(e.work_email))'), addresses);
      if (codes.length) matches.orWhereIn(db.raw('LOWER(TRIM(e.employee_code))'), codes);
    })
    .select('e.id', 'e.full_name as employeeName', 'e.work_email as email', 'e.employee_code as code',
      'e.is_active as active', 'e.exit_date as exitDate', 'd.id as departmentId', 'div.id as divisionId', 'b.id as buhId',
      'd.department_name as departmentName', 'div.division_name as divisionName',
      db.raw(buhDisplayLabelSql(db, { hideEmployeeCodes }) + ' AS buhName'))
    .orderBy('e.id');
  return lock ? query.forShare() : query;
}

function indexByIdentity(employees, identity) {
  const index = new Map();
  for (const employee of employees) {
    const value = identity(employee);
    if (!value) continue;
    const matches = index.get(value) ?? [];
    matches.push(employee);
    index.set(value, matches);
  }
  return index;
}

function resolveEmployee(entry, indexes) {
  const emailMatches = indexes.email.get(entry.address) ?? [];
  const codeMatches = indexes.code.get(entry.code) ?? [];
  const matches = [...new Set([...emailMatches, ...codeMatches])];
  if (matches.length === 0) return { employee: null, ambiguous: false };
  if (matches.length > 1 || entry.invalidEmail ||
      (entry.address && !emailMatches.length) || (entry.code && !codeMatches.length)) {
    return { employee: null, ambiguous: true };
  }
  return { employee: matches[0], ambiguous: false };
}

function matchingRows(sources, employees, assigned, pool) {
  const indexes = {
    email: indexByIdentity(employees, employee => email(employee.email)),
    code: indexByIdentity(employees, employee => text(employee.code).toLowerCase()),
  };
  const resolved = sources.map(source => ({ ...source, ...resolveEmployee(source, indexes) }));
  const counts = new Map();
  const keys = row => [
    'row:' + row.sourceKey,
    ...(row.address ? ['email:' + row.address] : []),
    ...(row.code ? ['code:' + row.code] : []),
    ...(row.employee ? ['employee:' + row.employee.id] : []),
  ];
  for (const row of resolved) {
    for (const key of keys(row)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return resolved.map(row => {
    const { employee, ambiguous } = row;
    const duplicate = keys(row).some(key => counts.get(key) > 1);
    const inactive = employee && (Number(employee.active) !== 1 || employee.exitDate != null);
    const alreadyAllocated = employee && assigned.has(Number(employee.id));
    const flags = [
      ...(duplicate ? ['duplicate'] : []),
      ...(ambiguous ? ['ambiguous'] : []),
      ...(!employee && !ambiguous ? ['unmatched'] : []),
      ...(inactive ? ['inactive'] : []),
      ...(alreadyAllocated ? ['already_allocated'] : []),
    ];
    return {
      sourceKey: row.sourceKey, employeeId: employee?.id ?? null, employeeName: employee?.employeeName ?? null,
      email: employee?.email ?? (row.address || null), departmentName: employee?.departmentName ?? null,
      divisionName: employee?.divisionName ?? null, buhName: employee?.buhName ?? null,
      licenseTypeName: pool?.licenseTypeName ?? null, matchStatus: flags[0] ?? 'matched', flags,
      selectable: !flags.length && Boolean(pool?.eligible),
    };
  });
}

async function approvedOpening(db, subscription, pools, combined) {
  if (!combined || subscription.status !== 'active' || !pools.length) return null;
  // The opening approval covered the original, revision-locked imported contract.
  // Its proof is separate from the workbook's grouping and the current price.
  const rows = await db('approval_requests')
    .where({ request_type: 'subscription', subscription_id: subscription.id, status: 'approved' })
    .select('id', 'snapshot').orderBy('id', 'desc');
  for (const row of rows) {
    const snapshot = typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot;
    const { purchase, vendorId, productId, licenseTypeId } = snapshot ?? {};
    if (purchase && Number(vendorId) === Number(subscription.vendorId) && Number(productId) === Number(subscription.productId) &&
        pools.some(pool => pool.licenseTypeId === Number(licenseTypeId))) {
      return { id: String(row.id), licenseTypeId: Number(licenseTypeId) };
    }
  }
  return null;
}

function poolBlocker(pool, subscription, context) {
  if (subscription.status !== 'active') return context.combined
    ? 'An Active subscription with an approved shared contract and verified seats is required.'
    : 'An Active subscription is required for bulk allocation.';
  if (pool.poolStatus !== 'active' || pool.typeStatus !== 'active') return 'The license pool and license type must be Active.';
  if (context.combined && pool.licenseTypeId !== context.approval?.licenseTypeId) {
    return 'The workbook entries do not establish a shared contract. A recorded opening approval for this pool is required.';
  }
  if (context.activePools !== 1 || !context.period || pool.purchasedQuantity <= 0 ||
      pool.purchasedQuantity !== Number(context.period.quantity)) {
    return 'The current posted purchased quantity must match a single Active license pool.';
  }
  return pool.availableQuantity > 0 ? null : 'No purchased seat is available in this license pool.';
}

async function readPoolOptions(db, subscriptionId) {
  const rows = await db('subscription_license_pools as p')
    .join('license_types as lt', 'lt.id', 'p.license_type_id')
    .leftJoin(occupiedLicenseSeats(db, db('subscription_license_pools').select('id').where('subscription_id', subscriptionId)),
      'occupied.license_pool_id', 'p.id')
    .where('p.subscription_id', subscriptionId)
    .select('p.id', 'p.status as poolStatus', 'lt.status as typeStatus', 'lt.id as licenseTypeId',
      'lt.name as licenseTypeName', 'lt.is_exclusive as exclusive', 'p.purchased_quantity as purchasedQuantity',
      db.raw('COALESCE(occupied.seats, 0) AS occupiedQuantity'))
    .orderBy(['lt.name', 'p.id']);
  return rows.map(row => ({
    ...row, id: Number(row.id), licenseTypeId: Number(row.licenseTypeId), purchasedQuantity: Number(row.purchasedQuantity),
    availableQuantity: Math.max(0, Number(row.purchasedQuantity) - Number(row.occupiedQuantity)),
  }));
}

function publicPool({ id, licenseTypeId, licenseTypeName, purchasedQuantity, availableQuantity, blocker }) {
  return { id, licenseTypeId, licenseTypeName, purchasedQuantity, availableQuantity, eligible: blocker == null, blocker };
}

async function assignedEmployees(db, subscriptionId, pool, employees) {
  if (!pool || !employees.length) return new Set();
  const matches = db('license_allocations').whereIn('employee_id', employees.map(row => row.id)).where(groups => {
    groups.where('license_pool_id', pool.id).whereNotNull('active_employee_id');
    if (Number(pool.exclusive) === 1) groups.orWhere(exclusive => exclusive.where('subscription_id', subscriptionId)
      .whereNotNull('exclusive_employee_id'));
  });
  return new Set((await matches.pluck('employee_id')).map(Number));
}

async function readBulkPreview(db, { subscriptionId, poolId }, { lock = false, hideEmployeeCodes = false } = {}) {
  // Match the order of normal allocation: lock the selected pool before its parent.
  if (lock && Number((await lockPool(db, poolId)).subscription_id) !== subscriptionId) {
    throw new AuthError(404, 'LICENSE_POOL_NOT_FOUND', 'The selected license pool is not linked to this subscription.');
  }
  const query = sourceSubscriptions(db).where('s.id', subscriptionId).first();
  const subscription = await (lock ? query.forShare() : query);
  const sources = subscription && readSourceRows(subscription);
  if (!sources?.rows.length) {
    throw new AuthError(404, 'LICENSE_BULK_SOURCE_NOT_FOUND', 'The subscription has no linked workbook allocation entries.');
  }
  const today = await currentLicenseDate(db);
  const pools = await readPoolOptions(db, subscriptionId);
  const periods = periodRows(db, [subscriptionId]).whereRaw("TRIM(t.status) = 'current'");
  const period = subscription.status === 'active' && pools.length
    ? currentPeriod(await (lock ? periods.forShare() : periods), today) : null;
  const approval = await approvedOpening(db, subscription, pools, sources.combined);
  const context = { combined: sources.combined, period, approval, activePools: pools.filter(pool => pool.poolStatus === 'active').length };
  const publicPools = pools.map(pool => publicPool({ ...pool, blocker: poolBlocker(pool, subscription, context) }));
  const eligiblePools = publicPools.filter(pool => pool.eligible);
  const selected = poolId ?? (publicPools.length === 1 ? publicPools[0].id
    : eligiblePools.length === 1 ? eligiblePools[0].id : null);
  const pool = publicPools.find(item => item.id === selected) ?? null;
  if (poolId != null && !pool) throw new AuthError(404, 'LICENSE_POOL_NOT_FOUND', 'The selected license pool is not linked to this subscription.');
  const employees = await employeeMatches(db, sources.rows, { lock, hideEmployeeCodes });
  const assigned = await assignedEmployees(db, subscriptionId, pools.find(item => item.id === selected), employees);
  const rows = matchingRows(sources.rows, employees, assigned, pool);
  const blocker = pool ? pool.blocker : subscription.status !== 'active'
    ? (sources.combined ? 'Workbook entries are grouped for review. Bulk allocation requires an Active subscription with an approved shared contract and verified seats.'
      : 'Bulk allocation requires an Active subscription and verified purchased seats.')
    : pools.length ? 'Select the license pool for the verified purchase.' : 'This subscription has no recorded license pool.';
  const revision = createHash('sha256').update(JSON.stringify([
    publicSubscription(subscription), today, sources, pool, context, employees,
    [...assigned].sort((a, b) => a - b),
  ])).digest('hex');
  return { subscription: publicSubscription(subscription), pools: publicPools, pool, rows, revision, blocker };
}

function confirmedBulkRows(preview, { sourceKeys, revision }) {
  if (preview.blocker || !preview.pool?.eligible) {
    throw new AuthError(409, 'LICENSE_BULK_INELIGIBLE', preview.blocker ?? 'Select a verified license pool.');
  }
  if (preview.revision !== revision) {
    throw new AuthError(409, 'LICENSE_BULK_STALE_PREVIEW', 'The source matches or purchased seats changed. Review a fresh preview.');
  }
  const rows = new Map(preview.rows.filter(row => row.selectable).map(row => [row.sourceKey, row]));
  const chosen = sourceKeys.map(key => rows.get(key));
  if (chosen.some(row => row == null)) {
    throw new AuthError(409, 'LICENSE_BULK_INVALID_SELECTION', 'Select only eligible matches from the current workbook preview.');
  }
  if (chosen.length > preview.pool.availableQuantity) {
    throw new AuthError(409, 'LICENSE_POOL_FULL', 'The selection exceeds the available purchased seats.');
  }
  return chosen;
}

module.exports = { confirmedBulkRows, readBulkPreview, readBulkSources, sourceKeyPattern };
