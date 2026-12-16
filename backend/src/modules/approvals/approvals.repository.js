'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { officialSql } = require('../finance/financial-data-class.js');
const { demoWorkflowCondition, sampleCondition } = require('../finance/financial-read.service.js');
const { statuses, filters, readApprovalId, readUserId, readPolicyInput } = require('./approvals.validation.js');

const policyKey = 'purchase_approval';
const publicFields = [
  'subscriptionName', 'subscriptionReferenceId', 'vendorId', 'vendorName', 'productId', 'productName', 'description',
  'planName', 'licenseTypeId', 'licenseTypeName', 'purchasedQuantity', 'billingCycle', 'effectiveFrom', 'startDate',
  'billingStartDate', 'endDate', 'renewalDate', 'pricingModel', 'unitPrice', 'discountAmount', 'taxPercentage',
  'taxAmount', 'totalAmount', 'monthlyEquivalent', 'currency', 'ownerId', 'ownerName', 'responsibleManagerId',
  'responsibleManagerName', 'buhId', 'buhName', 'divisionId', 'divisionName', 'departmentId', 'departmentName',
  'scopeType', 'expectedRenewalCost', 'renewalCurrency', 'expectedSeats', 'renewalId', 'termId',
  'amendment', 'effectiveOnApproval', 'reason', 'autoRenewal', 'renewalNoticeDays', 'purchaseOrderNumber',
  'maximumAllowedUsers', 'billingMonths', 'exchangeCurrency', 'exchangeRate', 'domainPurchase', 'domainRenewal', 'previousRenewalId', 'previousApprovalRequestId', 'invoiceId', 'invoiceNumber', 'invoiceDate', 'invoiceDocumentId',
];
const snapshotNames = ['subscriptionName', 'vendorName', 'productName', 'buhName', 'divisionName', 'departmentName'];
const statusChangeFields = [...snapshotNames, 'subscriptionReferenceId', 'currentStatus', 'requestedStatus', 'action', 'reason', 'effectiveDate', 'impact'];

function json(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function utcColumn(db, column, alias) {
  return db.raw("DATE_FORMAT(??, '%Y-%m-%dT%H:%i:%s.%fZ') AS ??", [column, alias]);
}

function requestRecord(row) {
  if (!row) return null;
  return {
    id: String(row.id), requestType: row.request_type, subscriptionId: row.subscription_id,
    renewalId: row.renewal_id, termId: row.subscription_term_id, requesterId: row.requester_user_id,
    decisionActorId: row.decision_actor_user_id, status: row.status, remarks: row.remarks,
    requestedAmount: row.requested_amount, currency: row.currency, policyRevision: row.policy_revision,
    snapshot: json(row.snapshot),
  };
}

async function requestBy(db, conditions, lock = false) {
  const row = db('approval_requests').where(conditions).first();
  return requestRecord(await (lock ? row.forUpdate() : row));
}

async function statusChangeSupported(db) {
  const column = await db('information_schema.columns').whereRaw('table_schema = DATABASE()')
    .where({ table_name: 'approval_requests', column_name: 'request_type' }).first('column_type as type');
  return column?.type?.includes("'status_change'") === true;
}

function pendingStatusChange(db, subscriptionId) {
  return db('approval_requests').where({ subscription_id: subscriptionId, request_type: 'status_change', status: 'pending' }).first('id');
}

async function assertNoPendingStatusChange(db, subscriptionId) {
  if (await pendingStatusChange(db, subscriptionId).forShare()) {
    throw new AuthError(409, 'SUBSCRIPTION_STATUS_REQUEST_PENDING', 'Resolve the pending subscription status request first.');
  }
}

function readStatusChangeSubject(db, id) {
  return db('subscriptions as s').join('vendors as v', 's.vendor_id', 'v.id').join('products as p', 's.product_id', 'p.id')
    .leftJoin('buh_master as b', 's.buh_id', 'b.id').leftJoin('divisions as d', 's.division_id', 'd.id')
    .leftJoin('departments as dept', 's.department_id', 'dept.id').where('s.id', id)
    .first('s.subscription_name as subscriptionName', 's.subscription_reference_id as subscriptionReferenceId',
      'v.id as vendorId', 'v.vendor_name as vendorName', 'p.id as productId', 'p.product_name as productName',
      'b.id as buhId', 'b.buh_name as buhName', 'd.id as divisionId', 'd.division_name as divisionName',
      'dept.id as departmentId', 'dept.department_name as departmentName', db.raw('?? AS isDemo', [demoWorkflowCondition(db)]));
}

function activeUsers(db, role, permission) {
  return db('users as u').join('roles as r', 'r.id', 'u.role_id').join('employees as e', 'e.id', 'u.employee_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id').join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'r.code': role, 'p.code': permission, 'u.status': 'active', 'u.password_change_required': false, 'e.is_active': true })
    .whereNull('u.temporary_password_expires_at').whereNull('e.exit_date').whereNull('e.archived_at');
}

function eligibleUser(db, id, role, permission, lock = false) {
  const query = activeUsers(db, role, permission).where('u.id', id).first('u.id', 'e.full_name as displayName');
  return lock ? query.forShare() : query;
}

function eligibleAdmins(db, { configured = false, excludeId, lock = false } = {}) {
  const query = activeUsers(db, 'admin', 'requests.monitor')
    .select('u.id', 'e.full_name as displayName').orderBy('u.id');
  if (configured) query.join('approval_decision_makers as adm', 'adm.user_id', 'u.id');
  if (excludeId != null) query.whereNot('u.id', excludeId);
  return lock ? query.forShare() : query;
}

async function readPolicy(db, lock = false) {
  const query = db('app_settings').where('setting_key', policyKey).first('setting_value', 'revision');
  const row = await (lock ? query.forUpdate() : query);
  if (!row) return null;
  try {
    const { mode, currency, thresholdAmount, basis, adminDirectActivation } = json(row.setting_value);
    const { policy } = readPolicyInput({ mode, currency, thresholdAmount, adminDirectActivation, approverUserIds: [], expectedRevision: row.revision });
    if (basis !== policy.basis) throw new TypeError('Invalid amount basis');
    return { ...policy, revision: row.revision };
  } catch {
    throw new AuthError(503, 'APPROVAL_POLICY_INVALID', 'The saved approval policy is unavailable. Ask the configuration owner to review it.');
  }
}

function scopedRequests(db, actor) {
  const query = db('approval_requests as ar')
    .join('users as requester', 'requester.id', 'ar.requester_user_id')
    .join('employees as requester_employee', 'requester_employee.id', 'requester.employee_id')
    .leftJoin('users as decider', 'decider.id', 'ar.decision_actor_user_id')
    .leftJoin('employees as decider_employee', 'decider_employee.id', 'decider.employee_id');
  if (actor.role === 'it_manager') query.where('ar.requester_user_id', actor.id);
  return query;
}

function snapshotValue(db, key, numeric = false) {
  return db.raw('JSON_VALUE(ar.snapshot, ?' + (numeric ? ' RETURNING UNSIGNED' : '') + ')', ['$.' + key]);
}

function withDemoFlag(db, query) {
  return query.join('subscriptions as s', 's.id', 'ar.subscription_id')
    .leftJoin('subscription_terms as approval_term', 'approval_term.id', 'ar.subscription_term_id')
    .select(db.raw('(?? OR COALESCE(NOT (' + officialSql('approval_term') + '), FALSE)) AS isDemo', [demoWorkflowCondition(db)]),
      db.raw('?? AS isSample', [sampleCondition(db)]));
}

async function isDemoRequest(db, id) {
  const request = await withDemoFlag(db, db('approval_requests as ar').where('ar.id', id)).first();
  return Number(request?.isDemo) === 1;
}

function requestFields(db, query) {
  return withDemoFlag(db, query).select('ar.*', 'requester_employee.full_name as requesterName', 'decider_employee.full_name as decisionActorName',
    utcColumn(db, 'ar.submitted_at', 'submittedAt'), utcColumn(db, 'ar.decision_at', 'decisionAt'));
}

function requestView(row, actor, authorized) {
  const { snapshot, ...request } = requestRecord(row);
  const isDemo = Number(row.isDemo) === 1;
  const isSample = Number(row.isSample) === 1;
  const pending = request.status === 'pending' && !isDemo;
  const own = Number(request.requesterId) === Number(actor.id);
  const decide = pending && authorized && !own;
  return {
    ...request, ...(snapshot.amendment === true && { amendment: true }), ...(isDemo && { isDemo }), ...(isSample && { isSample }),
    requestedAmount: request.requestedAmount == null ? null : String(request.requestedAmount), requesterName: row.requesterName,
    submittedAt: row.submittedAt, decisionAt: row.decisionAt, decisionActorName: row.decisionActorName,
    ...Object.fromEntries(snapshotNames.map(key => [key, snapshot[key] ?? null])),
    actions: { approve: decide, reject: decide, return: decide && request.requestType !== 'status_change', withdraw: pending && own },
  };
}

async function historyRows(db, ids) {
  if (!ids.length) return [];
  return db('approval_history as h').join('users as u', 'u.id', 'h.actor_user_id')
    .join('employees as e', 'e.id', 'u.employee_id').whereIn('h.approval_request_id', ids)
    .select('h.id', 'h.approval_request_id as requestId', 'h.action', 'h.actor_user_id as actorId', 'e.full_name as actorName',
      'h.previous_status as previousStatus', 'h.new_status as newStatus', 'h.remarks',
      utcColumn(db, 'h.occurred_at', 'occurredAt')).orderBy('h.id')
    .then(rows => rows.map(row => ({ ...row, id: String(row.id), requestId: String(row.requestId) })));
}

async function withHistory(db, rows, actor, authorized) {
  const grouped = new Map();
  for (const event of await historyRows(db, rows.map(row => row.id))) {
    const group = grouped.get(event.requestId) ?? [];
    grouped.set(event.requestId, [...group, event]);
  }
  return rows.map(row => {
    const approval = requestView(row, actor, authorized);
    const snapshot = json(row.snapshot);
    const fields = approval.requestType === 'status_change' ? statusChangeFields : publicFields;
    return { ...approval, snapshot: Object.fromEntries(fields.filter(key => Object.hasOwn(snapshot, key)).map(key => [key, snapshot[key]])),
      history: grouped.get(approval.id) ?? [] };
  });
}

async function readRequests(db, actor, options, authorized) {
  const query = scopedRequests(db, actor);
  if (options.requestType) query.where('ar.request_type', options.requestType);
  for (const key of filters) if (options[key] != null) query.whereRaw('? = ?', [snapshotValue(db, key, true), options[key]]);
  const exactId = /^(subscription|request)\s*#\s*([+-]?[0-9]+)$/iu.exec(options.q ?? '');
  if (exactId) {
    const [, type, value] = exactId;
    if (type.toLowerCase() === 'subscription') {
      query.where('ar.subscription_id', readUserId(value, 'Subscription ID'));
    } else {
      query.whereRaw('ar.id = CAST(? AS UNSIGNED)', [readApprovalId(value)]);
    }
  } else if (options.q) {
    const pattern = '%' + options.q.replace(/[!%_]/g, '!$&') + '%';
    const columns = [db.raw('CAST(ar.id AS CHAR)'), 'requester_employee.full_name', ...snapshotNames.map(key => snapshotValue(db, key))];
    query.where(builder => {
      for (const column of columns) builder.orWhereRaw("?? COLLATE utf8mb4_0900_as_ci LIKE ? ESCAPE '!'", [column, pattern]);
    });
  }
  const groups = await query.clone().select('ar.status').count('* as count').groupBy('ar.status');
  const summary = Object.fromEntries(statuses.map(status => [status, Number(groups.find(row => row.status === status)?.count ?? 0)]));
  summary.total = Object.values(summary).reduce((total, count) => total + count, 0);
  const total = options.status ? summary[options.status] : summary.total;
  const totalPages = Math.max(1, Math.ceil(total / options.pageSize));
  const pagination = { total, totalPages, pageSize: options.pageSize, page: Math.min(options.page, totalPages) };
  if (options.status) query.where('ar.status', options.status);
  const columns = { id: 'ar.id', requestType: 'ar.request_type', requesterName: 'requester_employee.full_name',
    requestedAmount: 'ar.requested_amount', currency: 'ar.currency', submittedAt: 'ar.submitted_at', status: 'ar.status' };
  if (options.sort === 'requestedAmount') query.orderBy('ar.currency', options.direction);
  const requestedField = columns[options.sort] ?? snapshotValue(db, options.sort);
  const rows = await requestFields(db, query).orderBy(requestedField, options.direction).orderBy('ar.id', 'desc')
    .limit(pagination.pageSize).offset((pagination.page - 1) * pagination.pageSize);
  return { items: rows.map(row => requestView(row, actor, authorized)), summary, pagination };
}

async function readRequestDetail(db, actor, id, authorized) {
  const rows = await requestFields(db, scopedRequests(db, actor).where('ar.id', id));
  return (await withHistory(db, rows, actor, authorized))[0] ?? null;
}

async function readSubscriptionHistory(db, actor, subscriptionId, authorized) {
  const rows = await requestFields(db, scopedRequests(db, actor).where('ar.subscription_id', subscriptionId)).orderBy('ar.id', 'desc');
  return withHistory(db, rows, actor, authorized);
}

async function readNotifications(db, actorId) {
  const scoped = db('notification_logs').where('recipient_user_id', actorId).whereNotNull('approval_history_id');
  const [rows, unread] = await Promise.all([
    scoped.clone().select('id', 'payload', utcColumn(db, 'created_at', 'createdAt'), utcColumn(db, 'read_at', 'readAt'))
      .orderBy('id', 'desc').limit(100),
    scoped.clone().whereNull('read_at').count('* as count').first(),
  ]);
  return { items: rows.map(row => ({ id: String(row.id), ...json(row.payload), createdAt: row.createdAt, readAt: row.readAt })),
    unreadCount: Number(unread.count) };
}

module.exports = {
  policyKey, requestBy, activeUsers, eligibleUser, eligibleAdmins, readPolicy, readRequests,
  readRequestDetail, readSubscriptionHistory, readNotifications, isDemoRequest, json,
  statusChangeSupported, readStatusChangeSubject, assertNoPendingStatusChange,
};
