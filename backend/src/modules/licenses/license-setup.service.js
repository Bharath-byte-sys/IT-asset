'use strict';

const { getDatabase } = require('../../config/database.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { filterDashboardSubscriptions } = require('../dashboard/it-dashboard-scope.js');
const { demoCondition, subscriptionScope } = require('../finance/financial-read.service.js');
const { draftRevision, isDemoLicenseReference, readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { statuses: subscriptionStatuses } = require('../reports/reports.definition.js');
const { subscriptionRevisionFields, currentSubscriptionTerm } = require('../subscriptions/subscription.repository.js');
const { confirmedQuantity, readPoolFinancial, revisePoolCapacity, revisionDate, revisionState } = require('./license-capacity-revision.js');
const { reviewSubscription } = require('./license-setup-candidates.js');
const { poolStatuses } = require('./license-pool-register.validation.js');
const { calculateLicenseSeatMetrics, occupiedLicenseSeats, readOperationalLicenseMetrics } = require('./license-operational-metrics.js');
const { preferBuhNameSql } = require('../organization/buh-name.js');
const { entriesOf } = require('../cost-allocation/subscription-user-allocation.js');

const setupStatuses = ['draft', 'active'];
const maxInteger = 4294967295;
const typeFields = ['id', 'code', 'name', 'description', 'is_exclusive as isExclusive', 'status'];

function invalid(message) {
  return new AuthError(400, 'INVALID_LICENSE_SETUP', message);
}

function bodyFields(body, keys) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !keys.includes(key))) {
    throw invalid('Use the supported license setup fields.');
  }
}

function textValue(value, limit, label, { optional = false } = {}) {
  if (optional && (value == null || (typeof value === 'string' && !value.trim()))) return null;
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > limit || /\x00/u.test(value)) {
    throw invalid('Enter ' + label + ' with up to ' + limit + ' characters.');
  }
  return value.trim();
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maxInteger) {
    throw invalid('Enter a valid ' + label + '.');
  }
  return value;
}

function isDemoType(code) {
  return code.toUpperCase().startsWith('DEMO-');
}

function typeView({ hasPools, hasActivePools, hasApprovalHistory, ...row }, canEdit = false) {
  const type = { ...row, isExclusive: Boolean(row.isExclusive) };
  if (!canEdit) return type;
  const editable = !isDemoType(row.code);
  return { ...type, editable, canRename: editable && !Number(hasPools) && !Number(hasApprovalHistory),
    canDeactivate: editable && !Number(hasActivePools) };
}

function typeRecords(db, includeUsage = false) {
  const query = db('license_types').select(typeFields);
  if (!includeUsage) return query;
  const pools = db('subscription_license_pools').whereColumn('license_type_id', 'license_types.id').select('id');
  const approvals = db('approval_requests')
    .whereRaw('JSON_VALUE(??, ? RETURNING UNSIGNED) = ??', ['snapshot', '$.licenseTypeId', 'license_types.id'])
    .select('id');
  return query.select(
    db.raw('EXISTS (?) AS ??', [pools, 'hasPools']),
    db.raw('EXISTS (?) AS ??', [pools.clone().where('status', 'active'), 'hasActivePools']),
    db.raw('EXISTS (?) AS ??', [approvals, 'hasApprovalHistory']),
  );
}

async function readTypes(db, canEdit = false) {
  const rows = await typeRecords(db, canEdit).orderBy('name').orderBy('id');
  return rows.map(row => typeView(row, canEdit));
}

function readTypePatch(body) {
  bodyFields(body, ['name', 'description', 'status']);
  if (!Object.keys(body).length) throw invalid('Choose a license type field to update.');
  const values = {};
  if (Object.hasOwn(body, 'name')) values.name = textValue(body.name, 100, 'a license type name');
  if (Object.hasOwn(body, 'description')) {
    values.description = textValue(body.description, 1000, 'a description', { optional: true });
  }
  if (Object.hasOwn(body, 'status')) {
    if (!['active', 'inactive'].includes(body.status)) throw invalid('Choose Active or Inactive.');
    values.status = body.status;
  }
  return values;
}

function poolEligibility(row, availableQuantity) {
  if (row.subscriptionStatus === 'draft') {
    return { code: 'subscription_draft', message: 'Employee allocation becomes available when the subscription is Active.' };
  }
  if (row.subscriptionStatus !== 'active') {
    return { code: 'subscription_ineligible', message: 'Employee allocation requires an Active subscription.' };
  }
  if (row.poolStatus !== 'active') {
    return { code: 'pool_inactive', message: 'This license pool is inactive.' };
  }
  if (row.licenseTypeStatus !== 'active') {
    return { code: 'license_type_inactive', message: 'This license type is inactive.' };
  }
  if (availableQuantity < 1) {
    return { code: 'pool_full', message: 'No seats are available in this pool.' };
  }
  return { code: 'eligible', message: 'Available for employee allocation.' };
}

function poolView({ subscriptionReference, ...row }) {
  const {
    totalPurchased: purchasedQuantity, totalAllocated: reservedQuantity, totalAvailable: availableQuantity, utilizationPercentage,
  } = calculateLicenseSeatMetrics(row.purchasedQuantity, row.reservedQuantity);
  const assignedQuantity = Number(row.assignedQuantity);
  return {
    ...row, purchasedQuantity, reservedQuantity, assignedQuantity, pendingQuantity: reservedQuantity - assignedQuantity,
    availableQuantity, utilizationPercentage,
    ...(isDemoLicenseReference(subscriptionReference) && { isDemoLicense: true }),
    eligibility: poolEligibility(row, availableQuantity),
  };
}

function poolRelations(db) {
  return db('subscription_license_pools as pool')
    .innerJoin('subscriptions as s', 's.id', 'pool.subscription_id')
    .innerJoin('vendors as v', 'v.id', 's.vendor_id')
    .innerJoin('products as p', join => join.on('p.id', 's.product_id').andOn('p.vendor_id', 's.vendor_id'))
    .innerJoin('license_types as lt', 'lt.id', 'pool.license_type_id');
}

function poolRows(db, poolIds) {
  return poolRelations(db)
    .modify(query => { if (poolIds) query.whereIn('pool.id', poolIds); })
    .leftJoin(occupiedLicenseSeats(db, poolIds), 'occupied.license_pool_id', 'pool.id')
    .select('pool.id', 'pool.subscription_id as subscriptionId', 'pool.license_type_id as licenseTypeId',
      'pool.status as poolStatus', 's.subscription_name as subscriptionName', 's.status as subscriptionStatus',
      's.subscription_reference_id as subscriptionReference',
      'v.vendor_name as vendorName', 'p.product_name as productName', 'lt.name as licenseTypeName',
      'lt.status as licenseTypeStatus', 'pool.purchased_quantity as purchasedQuantity',
      db.raw('COALESCE(occupied.seats, 0) as reservedQuantity'),
      db.raw('COALESCE(occupied.assigned, 0) as assignedQuantity'));
}

function searchPoolRows(query, q, names, ids) {
  if (!q) return query;
  const pattern = '%' + q.replace(/[!%_]/g, '!$&') + '%';
  const numericId = /^[1-9][0-9]{0,9}$/u.test(q) && Number(q) <= maxInteger ? Number(q) : null;
  return query.where(match => {
    for (const name of names) match.orWhereRaw("?? LIKE ? ESCAPE '!'", [name, pattern]);
    if (numericId !== null) for (const id of ids) match.orWhere(id, numericId);
  });
}

// The allocation picker offers free seats only for subscriptions without existing data. A subscription that already
// records its users (source entries), and a demonstration subscription, is treated as already allocated.
async function alreadyAllocatedSubscriptions(db, subscriptionIds) {
  if (!subscriptionIds.length) return new Set();
  const rows = await db('subscriptions as s').whereIn('s.id', subscriptionIds)
    .select('s.id', 's.internal_notes as internalNotes', db.raw('?? AS isDemo', [demoCondition(db)]));
  return new Set(rows.filter(row => Number(row.isDemo) || entriesOf(row.internalNotes).length > 0).map(row => Number(row.id)));
}

function pickerPoolView(row, allocated) {
  const view = { ...poolView(row), name: row.subscriptionName + ' / ' + row.licenseTypeName };
  if (!allocated.has(Number(row.subscriptionId))) return view;
  return { ...view, availableQuantity: 0,
    eligibility: { code: 'pool_full', message: 'This subscription is already allocated from its saved records.' } };
}

const optionSize = 25;
const filterFields = {
  vendorId: 'v.id', productId: 'p.id', subscriptionId: 's.id', licenseTypeId: 'lt.id',
  subscriptionStatus: 's.status', poolStatus: 'pool.status',
};
const sortFields = {
  id: 'pool.id', subscriptionName: 's.subscription_name', vendorName: 'v.vendor_name',
  productName: 'p.product_name', licenseTypeName: 'lt.name', purchased: 'pool.purchased_quantity',
  subscriptionStatus: 's.status', poolStatus: 'pool.status',
};
const occupiedOrder = {
  assigned: 'COALESCE(occupied.assigned, 0)',
  pending: 'COALESCE(occupied.seats, 0) - COALESCE(occupied.assigned, 0)',
  occupied: 'COALESCE(occupied.seats, 0)',
  available: 'pool.purchased_quantity - COALESCE(occupied.seats, 0)',
};
const optionFields = {
  vendors: ['v.id', 'v.vendor_name'],
  products: ['p.id', 'p.product_name'],
  subscriptions: ['s.id', 's.subscription_name'],
};
const operationalCondition = "pool.status = 'active' AND s.status = 'active' AND lt.status = 'active'";
const seatAvailability = 'pool.purchased_quantity > COALESCE(occupied.seats, 0)';

function scopeSubscriptionIds(db, scope, scopeOperational) {
  if (!scopeOperational && !Object.keys(scope).length) return undefined;
  return filterDashboardSubscriptions(db, subscriptionScope(db).select('s.id'), scope, db.raw('UTC_DATE()'));
}

function scopedPools(db, ids, operational) {
  return operationalSubscriptions(poolRelations(db)).modify(query => {
    if (ids) query.whereIn('s.id', ids);
    if (operational) query.whereRaw(operationalCondition);
  });
}

function registerPools(db, criteria, scopeIds) {
  const { q, eligibility, scopeOperational } = criteria;
  const query = scopedPools(db, scopeIds, scopeOperational || eligibility === 'operational');
  for (const [key, field] of Object.entries(filterFields)) {
    if (criteria[key] !== undefined) query.where(field, criteria[key]);
  }
  searchPoolRows(query, q, ['s.subscription_name', 's.subscription_reference_id', 'v.vendor_name', 'p.product_name',
    'lt.name', 'lt.code'], ['pool.id', 's.id']);
  if (eligibility && eligibility !== 'operational') {
    query.leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id');
    query.whereRaw((eligibility === 'eligible' ? '' : 'NOT ') + '(' + operationalCondition + ' AND ' + seatAvailability + ')');
  }
  return query;
}

function orderedPoolIds(db, query, criteria) {
  if (Object.hasOwn(occupiedOrder, criteria.sort)) {
    if (!criteria.eligibility || criteria.eligibility === 'operational') {
      query.leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id');
    }
    query.orderByRaw(occupiedOrder[criteria.sort] + ' ' + criteria.direction);
  } else {
    query.orderBy(sortFields[criteria.sort], criteria.direction);
  }
  if (criteria.sort === 'subscriptionName') query.orderBy('lt.name');
  if (criteria.sort !== 'id') query.orderBy('pool.id');
  return query.pluck('pool.id');
}

function optionPage(rows, page) {
  return { items: rows.slice(0, optionSize), pagination: { page, hasNext: rows.length > optionSize } };
}

async function listPagedPools(db, criteria, canCreate, canRevise) {
  const scopeIds = scopeSubscriptionIds(db, criteria.scope, criteria.scopeOperational);
  const registerIds = scopeIds ?? scopeSubscriptionIds(db, {}, criteria.eligibility === 'operational');
  const filtered = registerPools(db, criteria, registerIds);
  const { total } = await filtered.clone().count('* as total').first();
  const count = Number(total);
  const { pageSize } = criteria;
  const totalPages = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.min(criteria.page, totalPages);
  const ids = await orderedPoolIds(db, filtered.clone(), criteria).limit(pageSize).offset((page - 1) * pageSize);
  const rows = ids.length ? await poolRows(db, ids) : [];
  const byId = new Map(rows.map(row => [row.id, poolView(row)]));
  const pools = ids.map(id => byId.get(id));
  const subscriptionIds = [...new Set(pools.map(pool => pool.subscriptionId))];
  const date = canRevise && pools.length ? await revisionDate(db) : null;
  const financial = date ? await readPoolFinancial(db, subscriptionIds, date) : new Map();
  const related = date ? await db('subscription_license_pools').whereIn('subscription_id', subscriptionIds)
    .select('subscription_id as id').count('* as total').groupBy('subscription_id') : [];
  const poolCounts = new Map(related.map(({ id, total }) => [id, Number(total)]));
  const types = await readTypes(db, canCreate);
  const setup = canCreate ? await db('subscriptions').whereIn('status', setupStatuses).distinct('status') : [];
  const summary = await readOperationalLicenseMetrics(db, { subscriptionIds: scopeIds });
  return {
    types, summary, revisionDate: date,
    pagination: { page, pageSize, total: count, totalPages },
    pools: pools.map(pool => withRevision(pool, financial.get(pool.subscriptionId),
      poolCounts.get(pool.subscriptionId), date, canRevise)),
    hasSetupSubscriptions: setup.length > 0, onlyDraftSubscriptions: setup.length === 1 && setup[0].status === 'draft',
    filterOptions: { subscriptionStatuses, poolStatuses },
    actions: { create: canCreate, createType: canCreate, editType: canCreate, revise: canRevise },
  };
}

function readSetupSubscriptions(db) {
  return db('subscriptions as s').whereIn('s.status', setupStatuses)
    .join('vendors as v', 'v.id', 's.vendor_id')
    .join('products as p', join => join.on('p.id', 's.product_id').andOn('p.vendor_id', 's.vendor_id'))
    .leftJoin('product_categories as category', 'category.id', 'p.category_id')
    .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', 's.id')
      .andOn(db.raw("TRIM(t.status) = 'current'")))
    .select(...subscriptionRevisionFields, 'v.vendor_name as vendorName', 'p.product_name as productName',
      'category.category_name as productCategory', 's.pricing_model as pricingModel', 't.billing_cycle as billingCycle')
    .orderBy('s.subscription_name').orderBy('s.id');
}

function selectableSubscription(row, pools, financial, date) {
  const existingLicenseTypeIds = pools.map(pool => pool.licenseTypeId);
  const confirmedPurchasedQuantity = pools.length ? null : confirmedQuantity(financial, date);
  const { requiredEvidence, requiresEvidenceConfirmation } = reviewSubscription(row);
  return {
    id: row.id, name: row.subscriptionName, vendorId: row.vendorId, vendorName: row.vendorName,
    productId: row.productId, productName: row.productName, status: row.status, revision: draftRevision(row),
    existingLicenseTypeIds, confirmedPurchasedQuantity,
    requiresEvidenceConfirmation: confirmedPurchasedQuantity === null && requiresEvidenceConfirmation,
    ...(confirmedPurchasedQuantity === null && requiredEvidence && { requiredEvidence }),
  };
}

function withRevision(pool, records, poolCount, date, canRevise) {
  if (!canRevise) return { ...pool, canRevise: false, revisionUnavailableReason: 'You do not have permission to revise capacity.' };
  const { reason, period, revision } = revisionState(pool, records, poolCount, date);
  if (reason) return { ...pool, canRevise: false, revisionUnavailableReason: reason };
  return { ...pool, canRevise: true, revision, confirmedFinancialPeriod: period };
}

async function setupOperation(work, duplicateMessage) {
  try {
    return await work();
  } catch (error) {
    if (error?.code === 'ER_DUP_ENTRY' && duplicateMessage) throw new AuthError(409, 'LICENSE_SETUP_DUPLICATE', duplicateMessage);
    if (error?.code === 'ER_LOCK_DEADLOCK' || error?.code === 'ER_LOCK_WAIT_TIMEOUT') {
      throw new AuthError(409, 'LICENSE_SETUP_CONFLICT', 'The license setup changed. Reload and try again.');
    }
    if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') {
      throw new AuthError(503, 'LICENSE_SETUP_UNAVAILABLE', 'License setup is unavailable.');
    }
    throw error;
  }
}

function createLicenseSetupService(database = getDatabase) {
  return {
    poolPage(criteria, { canCreate, canRevise = false }) {
      return setupOperation(() => database().transaction(db => listPagedPools(db, criteria, canCreate, canRevise), { readOnly: true }));
    },

    poolOptions({ kind, q, page, scope, scopeOperational }) {
      return setupOperation(async () => {
        const db = database();
        const [id, name] = optionFields[kind];
        const query = scopedPools(db, scopeSubscriptionIds(db, scope, scopeOperational), scopeOperational);
        searchPoolRows(query, q, kind === 'subscriptions' ? [name, 's.subscription_reference_id'] : [name], [id]);
        const rows = await query.distinct({ id, name }).orderBy(name).orderBy(id)
          .limit(optionSize + 1).offset((page - 1) * optionSize);
        return optionPage(rows, page);
      });
    },

    subscriptionOptions({ q, page }) {
      return setupOperation(() => database().transaction(async db => {
        const query = readSetupSubscriptions(db);
        searchPoolRows(query, q, ['s.subscription_name', 's.subscription_reference_id', 'v.vendor_name', 'p.product_name'], ['s.id']);
        const candidates = await query.limit(optionSize + 1).offset((page - 1) * optionSize);
        const rows = candidates.slice(0, optionSize);
        if (!rows.length) return optionPage([], page);
        const ids = rows.map(row => row.id);
        const pools = await db('subscription_license_pools as pool')
          .join('license_types as lt', 'lt.id', 'pool.license_type_id').whereIn('pool.subscription_id', ids)
          .select('pool.subscription_id as subscriptionId', 'pool.license_type_id as licenseTypeId')
          .orderBy('lt.name').orderBy('pool.id');
        const bySubscription = Map.groupBy(pools, pool => pool.subscriptionId);
        const date = await revisionDate(db);
        const financial = await readPoolFinancial(db, ids, date);
        return {
          items: rows.map(row => selectableSubscription(row, bySubscription.get(row.id) ?? [], financial.get(row.id), date)),
          pagination: { page, hasNext: candidates.length > optionSize },
        };
      }, { readOnly: true }));
    },

    async listTypes() {
      return setupOperation(() => readTypes(database()));
    },

    list({ canCreate, canRevise = false, filters, operationalOnly = false }) {
      return setupOperation(() => database().transaction(async db => {
        const types = await readTypes(db, canCreate);
        const pools = (await operationalSubscriptions(poolRows(db))
          .orderBy('s.subscription_name').orderBy('lt.name').orderBy('pool.id')).map(poolView);
        const poolsBySubscription = Map.groupBy(pools, pool => pool.subscriptionId);
        const cohort = (filters || operationalOnly) && filterDashboardSubscriptions(db, subscriptionScope(db).select('s.id'),
          filters ?? {}, db.raw('UTC_DATE()'));
        const selectedIds = cohort && new Set((await cohort).map(row => row.id));
        const selectedPools = selectedIds ? pools.filter(pool => selectedIds.has(pool.subscriptionId) &&
          (!operationalOnly || ['eligible', 'pool_full'].includes(pool.eligibility.code))) : pools;
        const subscriptions = canCreate ? await readSetupSubscriptions(db) : [];
        const date = canCreate || canRevise ? await revisionDate(db) : null;
        const financialIds = new Set(subscriptions.map(row => row.id));
        if (canRevise) for (const pool of pools) financialIds.add(pool.subscriptionId);
        const financial = await readPoolFinancial(db, [...financialIds], date);
        const summary = await readOperationalLicenseMetrics(db, selectedIds ? { subscriptionIds: [...selectedIds] } : undefined);
        return {
          types,
          summary,
          pools: selectedPools.map(pool => withRevision(pool, financial.get(pool.subscriptionId),
            poolsBySubscription.get(pool.subscriptionId).length, date, canRevise)),
          subscriptions: subscriptions.map(row =>
            selectableSubscription(row, poolsBySubscription.get(row.id) ?? [], financial.get(row.id), date)),
          revisionDate: date,
          actions: { create: canCreate, createType: canCreate, editType: canCreate, revise: canRevise },
        };
      }, { readOnly: true }));
    },

    createType(body, actorUserId, audit = {}) {
      bodyFields(body, ['code', 'name', 'description', 'isExclusive']);
      const code = textValue(body.code, 50, 'a license type code');
      if (isDemoType(code)) throw invalid('Choose a code outside the reserved Demo license type prefix.');
      const name = textValue(body.name, 100, 'a license type name');
      const description = textValue(body.description, 1000, 'a description', { optional: true });
      if (typeof body.isExclusive !== 'boolean') throw invalid('Select whether the license type is exclusive.');
      return setupOperation(() => database().transaction(async db => {
        const [id] = await db('license_types').insert({ code, name, description, is_exclusive: body.isExclusive });
        const { id: recordId, ...newValues } = typeView(await db('license_types').where({ id }).first(typeFields));
        if (actorUserId != null) await writeAuditEvent(db, {
          actorUserId, module: 'licenses', action: 'license_type_created', recordId,
          newValues, ipAddress: audit.ipAddress,
        });
        return { id: recordId, ...newValues };
      }), 'A license type with that code or name already exists.');
    },

    updateType(rawId, body, actorUserId, audit = {}) {
      const id = readSubscriptionId(rawId);
      const patch = readTypePatch(body);
      return setupOperation(() => database().transaction(async db => {
        // Purchase and allocation writers hold a shared lock while using this type.
        const saved = await typeRecords(db).where('id', id).first().forUpdate();
        if (!saved) throw new AuthError(404, 'LICENSE_TYPE_NOT_FOUND', 'The license type could not be found.');
        const current = typeView(await typeRecords(db, true).where('id', id).first(), true);
        if (!current.editable) {
          throw new AuthError(409, 'LICENSE_TYPE_PROTECTED', 'This license type is reserved for demonstration data.');
        }
        const changes = Object.fromEntries(Object.entries(patch).filter(([field, value]) => current[field] !== value));
        if (Object.hasOwn(changes, 'name') && !current.canRename) {
          throw new AuthError(409, 'LICENSE_TYPE_NAME_IN_USE', 'Keep the name used by existing license pools or approval history.');
        }
        if (changes.status === 'inactive' && !current.canDeactivate) {
          throw new AuthError(409, 'LICENSE_TYPE_ACTIVE_POOLS', 'This license type is still used by active pools.');
        }
        const fields = Object.keys(changes);
        if (!fields.length) return current;
        await db('license_types').where({ id }).update(changes);
        await writeAuditEvent(db, {
          actorUserId, module: 'licenses', action: 'license_type_modified', recordId: id,
          previousValues: Object.fromEntries(fields.map(field => [field, current[field]])),
          newValues: changes, ipAddress: audit.ipAddress,
        });
        return { ...current, ...changes };
      }, { isolationLevel: 'read committed' }), 'A license type with that name already exists.');
    },

    createPool(body, actorUserId, audit = {}) {
      bodyFields(body, ['subscriptionId', 'subscriptionRevision', 'licenseTypeId', 'purchasedQuantity', 'verified',
        'contractBoundaryVerified']);
      const subscriptionId = positiveInteger(body.subscriptionId, 'subscription ID');
      const licenseTypeId = positiveInteger(body.licenseTypeId, 'license type ID');
      const enteredQuantity = body.purchasedQuantity == null ? null : positiveInteger(body.purchasedQuantity, 'purchased quantity');
      if (Object.hasOwn(body, 'verified') && body.verified !== true) {
        throw invalid('Use a confirmed purchased quantity.');
      }
      if (Object.hasOwn(body, 'contractBoundaryVerified') && typeof body.contractBoundaryVerified !== 'boolean') {
        throw invalid('Confirm the seated entitlement and contract boundary.');
      }
      if (typeof body.subscriptionRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(body.subscriptionRevision)) {
        throw invalid('Reload and select the current subscription.');
      }
      const duplicate = 'This subscription already has a pool for the selected license type.';
      return setupOperation(() => database().transaction(async db => {
        const subscription = await db('subscriptions as s').where('s.id', subscriptionId)
          .select(...subscriptionRevisionFields, 's.pricing_model as pricingModel').first().forUpdate();
        if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
        if (!setupStatuses.includes(subscription.status)) {
          throw new AuthError(409, 'LICENSE_POOL_SUBSCRIPTION_INELIGIBLE', 'Choose a Draft or Active subscription.');
        }
        const term = await currentSubscriptionTerm(db, subscriptionId)
          .first('billing_cycle', 'maximum_allowed_users').forShare();
        if (body.subscriptionRevision !== draftRevision({ ...subscription, billingCycle: term?.billing_cycle ?? null })) {
          throw new AuthError(409, 'SUBSCRIPTION_SAVE_CONFLICT', 'The subscription changed. Reload and select it again.');
        }
        const pools = await db('subscription_license_pools').where({ subscription_id: subscriptionId })
          .select('license_type_id', 'purchased_quantity', 'status');
        if (pools.some(pool => Number(pool.license_type_id) === licenseTypeId)) {
          throw new AuthError(409, 'LICENSE_SETUP_DUPLICATE', duplicate);
        }
        let purchasedQuantity = enteredQuantity;
        let hasConfirmedQuantity = false;
        if (!pools.length && term) {
          const date = await revisionDate(db);
          const confirmed = confirmedQuantity((await readPoolFinancial(db, [subscriptionId], date)).get(subscriptionId), date);
          if (confirmed !== null) {
            if (enteredQuantity !== null && enteredQuantity !== confirmed) {
              throw new AuthError(409, 'LICENSE_POOL_CONFIRMED_QUANTITY',
                'Use the confirmed subscription quantity and submit subsequent changes as capacity revisions.');
            }
            purchasedQuantity = confirmed;
            hasConfirmedQuantity = true;
          }
        }
        if (purchasedQuantity == null) throw invalid('Enter the confirmed purchased quantity.');
        if (term?.maximum_allowed_users != null) {
          const totalPurchased = pools.filter(pool => pool.status === 'active')
            .reduce((total, pool) => total + Number(pool.purchased_quantity), purchasedQuantity);
          if (totalPurchased > term.maximum_allowed_users) {
            throw invalid('Purchased quantity must not exceed the saved maximum allowed users.');
          }
        }
        if (!hasConfirmedQuantity) {
          if (body.verified !== true) throw invalid('Confirm the purchased quantity against the purchase records.');
          const catalog = await db('products as p')
            .leftJoin('product_categories as category', 'category.id', 'p.category_id')
            .where({ 'p.id': subscription.productId, 'p.vendor_id': subscription.vendorId })
            .first('category.category_name as productCategory').forShare();
          const review = reviewSubscription({ ...subscription, ...catalog });
          if (review.requiresEvidenceConfirmation && body.contractBoundaryVerified !== true) {
            throw new AuthError(400, 'LICENSE_SETUP_EVIDENCE_REQUIRED', review.requiredEvidence);
          }
        }
        const type = await db('license_types').where({ id: licenseTypeId, status: 'active' }).first('id').forShare();
        if (!type) throw new AuthError(409, 'LICENSE_TYPE_INELIGIBLE', 'Select an active license type.');
        const [id] = await db('subscription_license_pools').insert({
          subscription_id: subscriptionId, license_type_id: licenseTypeId, purchased_quantity: purchasedQuantity,
        });
        const item = poolView(await poolRows(db).where('pool.id', id).first());
        if (actorUserId != null) await writeAuditEvent(db, {
          actorUserId, module: 'licenses', action: 'license_pool_created', recordId: id,
          newValues: {
            subscriptionId: item.subscriptionId, licensePoolId: id,
            licenseTypeId: item.licenseTypeId, licenseTypeName: item.licenseTypeName,
            purchasedQuantity: item.purchasedQuantity, status: item.poolStatus,
          },
          ipAddress: audit.ipAddress,
        });
        return item;
      }, { isolationLevel: 'read committed' }), duplicate);
    },

    reviseCapacity(id, body, actorUserId, audit = {}) {
      return setupOperation(() => database().transaction(async db => {
        const { poolId, financialPeriodId } = await revisePoolCapacity(db, id, body, actorUserId, audit);
        return { ...poolView(await poolRows(db).where('pool.id', poolId).first()), financialPeriodId };
      }, { isolationLevel: 'read committed' }));
    },

    lookups(query, { hideEmployeeCodes = false } = {}) {
      const { kind, q = '', page: pageText = '1' } = query;
      if (!['pools', 'employees'].includes(kind) || Object.keys(query).some(key => !['kind', 'q', 'page'].includes(key))
          || typeof q !== 'string' || [...q].length > 100 || /[\x00-\x1f\x7f]/u.test(q)
          || typeof pageText !== 'string' || !/^[1-9]\d{0,4}$/u.test(pageText)) {
        throw new AuthError(400, 'INVALID_LICENSE_LOOKUP', 'Use a supported license lookup and search with up to 100 characters.');
      }
      // Paged so the dropdown can reach every pool and every employee in the master, not only the first page.
      const page = Number(pageText);
      const pageSize = 50;
      const paged = rows => ({ items: rows.slice(0, pageSize), pagination: { page, hasNext: rows.length > pageSize } });
      const search = q.trim();
      const pattern = '%' + search.replace(/[!%_]/g, '!$&') + '%';
      const numericId = /^[1-9]\d{0,9}$/u.test(search) && Number(search) <= maxInteger ? Number(search) : null;
      const applySearch = (builder, columns, idColumn) => {
        if (!search) return builder;
        return builder.where(match => {
          for (const column of columns) match.orWhereRaw("?? LIKE ? ESCAPE '!'", [column, pattern]);
          if (numericId !== null) match.orWhere(idColumn, numericId);
        });
      };
      return setupOperation(async () => {
        const db = database();
        if (kind === 'pools') {
          const pools = await applySearch(poolRows(db), ['s.subscription_name', 'v.vendor_name', 'p.product_name', 'lt.name'], 'pool.id')
            .orderByRaw("s.status = 'active' AND pool.status = 'active' AND lt.status = 'active' DESC")
            .orderBy('s.subscription_name').orderBy('lt.name').orderBy('pool.id')
            .limit(pageSize + 1).offset((page - 1) * pageSize);
          const allocated = await alreadyAllocatedSubscriptions(db, pools.map(row => Number(row.subscriptionId)));
          return paged(pools.map(row => pickerPoolView(row, allocated)));
        }
        const employeeRows = db('employees as e')
          .leftJoin('departments as d', 'd.id', 'e.department_id')
          .leftJoin('divisions as v', 'v.id', 'd.division_id')
          .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
          // Only original employees: SAMPLE (SMP...) and test fixture records are never offered for allocation.
          .whereRaw("COALESCE(CAST(e.employee_code AS BINARY) NOT LIKE 'SMP%', TRUE)")
          .whereRaw("COALESCE(LOWER(e.work_email) NOT LIKE '%@sample.assetcentral.test' AND LOWER(e.work_email) NOT LIKE '%@example.invalid', TRUE)");
        // Every original employee in the master is listed; inactive or exited ones are returned as ineligible (shown disabled).
        const columns = ['e.full_name', 'e.work_email', ...(hideEmployeeCodes ? [] : ['e.employee_code'])];
        const rows = await applySearch(employeeRows, columns, 'e.id')
          .select('e.id', 'e.full_name as name', 'e.work_email as email',
            'v.division_name as divisionName', 'd.department_name as departmentName',
            db.raw("CASE WHEN e.is_active AND e.exit_date IS NULL THEN TRUE ELSE FALSE END AS eligible"),
            db.raw(preferBuhNameSql('b.id', "CASE WHEN EXISTS (SELECT 1 FROM employees WHERE employee_code = b.buh_code) " +
              "THEN CONCAT('BUH ', b.id) ELSE b.buh_code END") + ' AS buhName'),
            hideEmployeeCodes ? db.raw('NULL AS employeeCode') : 'e.employee_code as employeeCode')
          .orderBy('eligible', 'desc').orderBy('e.full_name').orderBy('e.id')
          .limit(pageSize + 1).offset((page - 1) * pageSize);
        return paged(rows.map(({ eligible, ...row }) => ({
          ...row,
          eligibility: Number(eligible) ? { code: 'eligible', message: 'Available for an assignment.' }
            : { code: 'employee_ineligible', message: 'Select an active employee who has not exited.' },
        })));
      });
    },
  };
}

module.exports = { createLicenseSetupService };
