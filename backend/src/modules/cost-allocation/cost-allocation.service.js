'use strict';

const { getDatabase } = require('../../config/database.js');
const { fixtureApprovalReference, fixtureMonth } = require('../../config/dashboard-finance-fixture.js');
const { AuthError } = require('../auth/auth.service.js');
const { sumMoney } = require('../finance/cost-calculation.service.js');
const { loadCostAllocationPreview } = require('../finance/cost-allocation-preview.repository.js');
const { demoCondition, periodRows, subscriptionScope } = require('../finance/financial-read.service.js');
const { hasDashboardFixturePrice } = require('../finance/dashboard-fixture-finance.js');
const { createOrganizationRepository } = require('../organization/organization.repository.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { currentFinancialRecord } = require('../subscriptions/subscription-financial.repository.js');
const { createCostAllocationRepository } = require('./cost-allocation.repository.js');
const { readMonthBody, readMonthQuery, readRule } = require('./cost-allocation.validation.js');

const previewAssumptions = Object.freeze({
  recognitionMethod: 'calendar_days',
  taxBasis: 'discounted_pre_tax',
  oneTimeTreatment: 'excluded',
  reportingCurrency: 'original',
  exchangeRateTreatment: 'not_converted',
  pendingTreatment: 'separate',
});
const postingPolicy = Object.freeze({ ...previewAssumptions, closingMethod: 'completed_month' });

function subscriptionRows(db) {
  return operationalSubscriptions(subscriptionScope(db)).where(query => query
    .where('s.status', '<>', 'archived').orWhereRaw('NOT ??', [demoCondition(db)]));
}

async function readSubscription(db, id) {
  const subscription = await subscriptionRows(db).where('s.id', id)
    .first('s.id', 's.department_id as departmentId', 's.pricing_model as pricingModel', 's.status',
      db.raw('?? AS isDemo', [demoCondition(db)]));
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  return subscription;
}

async function readCatalog(db) {
  const rows = await subscriptionRows(db)
    .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', 's.id')
      .andOn(db.raw("TRIM(t.status) = 'current'")))
    .leftJoin('subscription_financial_history as f', 'f.id', currentFinancialRecord(db))
    .select('s.id', 's.subscription_name as subscriptionName', 's.subscription_reference_id as subscriptionReferenceId',
      's.department_id as departmentId', 's.status', db.raw('COALESCE(f.pricing_model, s.pricing_model) AS pricingModel'),
      db.raw('?? AS isDemo', [demoCondition(db)]))
    .orderBy(['s.subscription_name', 's.id']);
  const organization = createOrganizationRepository(() => db);
  const departments = (await organization.listDepartments({ hideEmployeeBuhCodes: true })).map(department => ({
    id: department.id, departmentName: department.departmentName,
    divisionId: department.division?.id ?? null, divisionName: department.division?.divisionName ?? null,
    buhId: department.buh?.id ?? null,
    buhName: department.buh?.displayLabel ?? department.buh?.buhName ?? department.buh?.buhCode
      ?? (department.buh ? 'BUH ' + department.buh.id : null),
  }));
  return { subscriptions: rows.map(row => ({
    ...row, historical: row.status === 'archived', isDemo: Boolean(Number(row.isDemo)),
  })), departments };
}

async function ensureConfigurable(db, subscription) {
  if (subscription.status === 'archived' ||
      (Number(subscription.isDemo) && !await hasDashboardFixturePrice(db, Number(subscription.id)))) {
    throw new AuthError(409, 'SUBSCRIPTION_CONFIGURATION_UNAVAILABLE', 'Cost allocation is read-only for demo or archived subscriptions.');
  }
}

async function checkRuleTargets(trx, subscription, rule) {
  const { method, targets, effectiveFrom, effectiveTo } = rule;
  if (method === 'dedicated') {
    if (subscription.departmentId == null) {
      throw new AuthError(409, 'ALLOCATION_DEPARTMENT_REQUIRED', 'Assign an owning department before configuring dedicated costs.');
    }
    return;
  }
  const wantedModel = method === 'seat_based' ? 'per_seat' : 'fixed';
  const periods = await periodRows(trx, [subscription.id])
    .where(group => group.whereNull('f.effective_to').orWhere('f.effective_to', '>=', effectiveFrom))
    .where(group => group.whereNull('t.end_date').orWhere('t.end_date', '>=', effectiveFrom))
    .modify(query => {
      if (effectiveTo) query.where('f.effective_from', '<=', effectiveTo)
        .where(group => group.whereNull('t.start_date').orWhere('t.start_date', '<=', effectiveTo));
    });
  const models = periods.length ? periods.map(period => period.pricingModel ?? subscription.pricingModel)
    : [subscription.pricingModel];
  if (models.some(model => ['fixed', 'per_seat'].includes(model) && model !== wantedModel)) {
    throw new AuthError(409, 'INCOMPATIBLE_COST_ALLOCATION_METHOD',
      'Choose an allocation method that matches the recorded pricing model for these dates.');
  }
  if (targets.length) {
    const departments = await trx('departments').whereIn('id', targets.map(target => target.departmentId)).select('id');
    if (departments.length !== targets.length) {
      throw new AuthError(400, 'INVALID_ALLOCATION_DEPARTMENT', 'Select existing allocation departments.');
    }
  }
}

function attributionRollups(lines) {
  const allocated = lines.filter(line => line.bucket === 'allocated' && line.currency != null);
  const levels = [
    ['departments', 'departmentId', 'departmentName'],
    ['divisions', 'divisionId', 'divisionName'],
    ['buhs', 'buhId', 'buhName'],
    ['costCenters', 'costCenterId', 'costCenterName'],
  ];
  return Object.fromEntries(levels.map(([label, idKey, nameKey]) => {
    const groups = new Map();
    for (const line of allocated) {
      const id = line[idKey];
      if (id == null) continue;
      const { currency, amount } = line;
      const key = id + '|' + currency;
      if (!groups.has(key)) groups.set(key, { id, name: line[nameKey], currency, amounts: [] });
      const group = groups.get(key);
      group.name ??= line[nameKey];
      group.amounts.push(amount);
    }
    const totals = [...groups.values()].map(({ amounts, ...group }) => ({ ...group, amount: sumMoney(amounts) }));
    return [label, totals.sort((a, b) => a.id - b.id || a.currency.localeCompare(b.currency))];
  }));
}

function hasReconciledAmounts(preview) {
  return preview.totals.length > 0 && preview.totals.every(row => row.reconciled) && preview.issues.length === 0;
}

function createDashboardFixtureApprovedPolicy(database) {
  return async (subscriptionId, month) => {
    if (month !== fixtureMonth || !await hasDashboardFixturePrice(database(), subscriptionId)) return null;
    return { ...postingPolicy, approvalReference: fixtureApprovalReference };
  };
}

function createCostAllocationService({
  database = getDatabase, repository = createCostAllocationRepository, calculator = loadCostAllocationPreview,
  approvedPolicy = async () => null,
} = {}) {
  async function safe(operation) {
    try {
      return await operation();
    } catch (error) {
      if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
        throw new AuthError(503, 'COST_ALLOCATION_UNAVAILABLE', 'Cost allocation records are unavailable.');
      }
      if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_DUP_ENTRY'].includes(error.code)) {
        throw new AuthError(409, 'COST_ALLOCATION_CONFLICT', 'Cost allocation changed. Reload and try again.');
      }
      throw error;
    }
  }

  function rulesFor(db, subscriptionId) {
    return repository(() => db).listRules(subscriptionId);
  }

  async function requirePolicy(subscriptionId, month) {
    const policy = await approvedPolicy(subscriptionId, month);
    const reference = policy?.approvalReference;
    if (typeof reference !== 'string' || !reference.trim() || reference.length > 120
        || !Object.entries(postingPolicy).every(([key, value]) => policy[key] === value)
        || (reference.trim().startsWith('DASHBOARD-FIXTURE-NOT-ACTUAL-') &&
          (reference.trim() !== fixtureApprovalReference || month !== fixtureMonth ||
            !await hasDashboardFixturePrice(database(), subscriptionId)))) {
      throw new AuthError(409, 'ACCOUNTING_POLICY_APPROVAL_REQUIRED',
        'Monthly posting and closing require an approved accounting policy.');
    }
    return reference.trim();
  }

  return {
    catalog: () => safe(() => database().transaction(readCatalog, { readOnly: true })),
    async rules(rawId) {
      const id = readSubscriptionId(rawId);
      return safe(() => database().transaction(async trx => {
        await readSubscription(trx, id);
        return rulesFor(trx, id);
      }, { readOnly: true }));
    },
    async addRule(rawId, body, rawActorId, audit = {}) {
      const id = readSubscriptionId(rawId);
      const actorId = readSubscriptionId(rawActorId);
      const rule = readRule(body);
      return safe(async () => {
        await readSubscription(database(), id);
        return repository(database).addRule(id, rule, actorId, { ipAddress: audit.ipAddress, async validate(trx, proposedRules) {
          const subscription = await readSubscription(trx, id);
          await ensureConfigurable(trx, subscription);
          await checkRuleTargets(trx, subscription, rule);
          if (rule.method !== 'manual') return;
          const preview = await calculator(trx, id, rule.effectiveFrom.slice(0, 7), proposedRules);
          if (!hasReconciledAmounts(preview) || preview.totals.length !== 1
              || preview.totals[0].recognizedAmount !== sumMoney(rule.targets.map(target => target.amount))) {
            throw new AuthError(409, 'MANUAL_COST_NOT_RECONCILED',
              'Manual amounts must match the eligible cost for that month in a single recorded currency.');
          }
          return { currency: preview.totals[0].currency };
        } });
      });
    },
    async preview(rawId, query) {
      const id = readSubscriptionId(rawId);
      const month = readMonthQuery(query, true);
      return safe(() => database().transaction(async trx => {
        const subscription = await readSubscription(trx, id);
        const preview = await calculator(trx, id, month, await rulesFor(trx, id));
        return { ...preview, isDemo: Boolean(Number(subscription.isDemo)), assumptions: previewAssumptions,
          rollups: attributionRollups(preview.lines), postingStatus: 'approval_required' };
      }, { readOnly: true }));
    },
    async ledger(rawId, query) {
      const id = readSubscriptionId(rawId);
      const month = readMonthQuery(query);
      return safe(async () => {
        await readSubscription(database(), id);
        const ledger = await repository(database).readMonth(id, month);
        return { ...ledger, rollups: attributionRollups(ledger.items) };
      });
    },
    async post(rawId, body, rawActorId, audit) {
      const id = readSubscriptionId(rawId);
      const actorId = readSubscriptionId(rawActorId);
      const month = readMonthBody(body);
      const approvalReference = await requirePolicy(id, month);
      return safe(() => repository(database).postMonth(id, month, actorId, async trx => {
        const subscription = await readSubscription(trx, id);
        const fixture = approvalReference === fixtureApprovalReference &&
          await hasDashboardFixturePrice(trx, id);
        if (Number(subscription.isDemo) && !fixture) {
          throw new AuthError(409, 'DEMO_EXPENDITURE_BLOCKED', 'Demo purchases are excluded from official expenditure.');
        }
        const preview = await calculator(trx, id, month, await rulesFor(trx, id));
        if (!hasReconciledAmounts(preview) || preview.lines.length === 0) {
          throw new AuthError(409, 'MONTH_COST_NOT_RECONCILED', 'Resolve the month preview issues before posting expense.');
        }
        return { approvalReference, lines: preview.lines };
      }, audit));
    },
    async close(rawId, body, rawActorId, audit) {
      const id = readSubscriptionId(rawId);
      const actorId = readSubscriptionId(rawActorId);
      const month = readMonthBody(body);
      await requirePolicy(id, month);
      return safe(() => repository(database).closeMonth(id, month, actorId, audit));
    },
  };
}

module.exports = { attributionRollups, createCostAllocationService, createDashboardFixtureApprovedPolicy };
