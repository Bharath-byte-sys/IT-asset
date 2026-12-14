'use strict';

const { getDatabase } = require('../../config/database.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { changedAssetTestMarkers, fields, invalid, pathId } = require('./physical-asset.validation.js');
const { calculateDepreciation, civilDate, moneyUnits, moneyText, residualFromPercent, methods, monthsPerPeriod } =
  require('./asset-depreciation-calculation.js');
const { assetDepreciationAt } = require('./asset-depreciation-projection.js');

const policyPrefix = 'physical_assets.depreciation.policy.';
const schedulePrefix = 'physical_assets.depreciation.schedule.';
const policyKey = id => policyPrefix + id;
const scheduleKey = id => schedulePrefix + id;
const dateText = value => value == null ? null : (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);
const conflict = (code, message) => new AuthError(409, code, message);
const notFound = label => new AuthError(404, 'ASSET_DEPRECIATION_NOT_FOUND', 'The ' + label + ' could not be found.');

function requiredInteger(value, label, maximum) {
  const count = Number(value);
  if (!/^\d+$/u.test(String(value)) || !Number.isInteger(count) || count < 1 || count > maximum) {
    throw invalid('Enter ' + label + ' between 1 and ' + maximum + '.');
  }
  return count;
}

function readPolicyInput(input) {
  const values = fields.body(input, ['name', 'categoryId', 'method', 'usefulLifeMonths', 'residualValuePercent',
    'wdvRatePercent', 'frequency', 'financialYearStartMonth', 'effectiveDate']);
  const method = fields.choice(values.method, 'a depreciation method', methods);
  const residual = fields.money(values.residualValuePercent, 'the residual value percent');
  const rate = fields.money(values.wdvRatePercent, 'the annual WDV rate');
  if (residual == null || moneyUnits(residual) > 10000n) throw invalid('Enter a residual value percentage from 0 to 100.');
  if (method === 'straight_line' && rate != null) throw invalid('Clear the annual WDV rate for straight-line depreciation.');
  if (method === 'written_down_value' && (rate == null || moneyUnits(rate) === 0n || moneyUnits(rate) > 10000n)) {
    throw invalid('Enter an annual WDV rate greater than 0 and at most 100%.');
  }
  return {
    row: {
      policy_name: fields.text(values.name, 'the policy name', { required: true, max: 150 }),
      category_id: fields.id(values.categoryId, 'an asset category'),
      method, useful_life_months: requiredInteger(values.usefulLifeMonths, 'useful life in months', 600),
      residual_value_percent: residual, wdv_rate_percent: rate,
      frequency: fields.choice(values.frequency, 'a depreciation frequency', Object.keys(monthsPerPeriod)),
      financial_year_start_month: requiredInteger(values.financialYearStartMonth, 'the first financial year month', 12),
    },
    effectiveDate: civilDate(values.effectiveDate, 'the policy effective date'),
  };
}

function readScheduleInput(input) {
  const values = fields.body(input, ['assetId', 'policyId', 'startDate']);
  return {
    assetId: fields.id(values.assetId, 'a physical asset', { required: true }),
    policyId: fields.id(values.policyId, 'a depreciation policy', { required: true }),
    startDate: values.startDate == null || values.startDate === '' ? null : civilDate(values.startDate, 'the depreciation start date'),
  };
}

function parsed(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

function policyView(row, metadata) {
  const recorded = metadata ?? {};
  const approved = row.status === 'active' && recorded.status === 'approved' && recorded.effectiveDate
    && recorded.approvalReference && recorded.approvedBy && recorded.approvedAt;
  const status = approved ? 'approved'
    : row.status === 'inactive' && ['draft', 'retired'].includes(recorded.status) ? recorded.status : 'unconfigured';
  return {
    id: Number(row.id), name: row.policy_name, categoryId: row.category_id, categoryName: row.category_name ?? null,
    method: row.method, usefulLifeMonths: row.useful_life_months, residualValuePercent: row.residual_value_percent,
    wdvRatePercent: row.wdv_rate_percent, frequency: row.frequency, financialYearStartMonth: row.financial_year_start_month,
    status, effectiveDate: recorded.effectiveDate ?? null, approvalReference: recorded.approvalReference ?? null,
    approvedBy: recorded.approvedBy ?? null, approvedAt: recorded.approvedAt ?? null,
  };
}

async function settings(db, key) {
  const row = await db('app_settings').where('setting_key', key).first('setting_value');
  return parsed(row?.setting_value);
}

async function saveSettings(db, key, value, actor) {
  const values = { setting_value: JSON.stringify(value), updated_by: actor, updated_at: db.raw('UTC_TIMESTAMP(3)') };
  await db('app_settings').insert({ setting_key: key, revision: 1, ...values }).onConflict('setting_key')
    .merge({ ...values, revision: db.raw('revision + 1') });
}

async function databaseDate(db) {
  const [[row]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS utc_today, UTC_TIMESTAMP(3) AS utc_now");
  return { today: row.utc_today, now: row.utc_now instanceof Date ? row.utc_now.toISOString() : String(row.utc_now) };
}

async function policyRecord(db, id, lock = false) {
  const query = db('depreciation_policies').where('id', id).first();
  const row = await (lock ? query.forUpdate() : query);
  if (!row) throw notFound('depreciation policy');
  return policyView(row, await settings(db, policyKey(id)));
}

async function requireCategory(db, categoryId) {
  if (categoryId != null && !await db('asset_categories').where('id', categoryId).first('id')) {
    throw invalid('Choose an existing asset category.');
  }
}

async function assetRecord(db, id, lock = false) {
  const query = db('physical_assets').where('id', id).first();
  const asset = await (lock ? query.forUpdate() : query);
  if (!asset) throw notFound('physical asset');
  return asset;
}

const genuine = asset => asset.data_class === 'official' && !changedAssetTestMarkers({}, asset);
const validCurrency = currency => /^[A-Z]{3}$/u.test(currency ?? '');

function sameBasis(asset, schedule, metadata) {
  return asset.capitalization_status === 'capitalized' && moneyUnits(asset.capitalized_cost) != null
    && moneyUnits(asset.capitalized_cost) === moneyUnits(schedule.depreciable_cost)
    && validCurrency(metadata?.currency) && metadata.currency === asset.currency;
}

function assetView(row) {
  return { id: Number(row.id), assetCode: row.asset_code, assetName: row.asset_name, categoryId: row.category_id,
    currency: row.currency, capitalizedCost: row.capitalization_status === 'capitalized' ? row.capitalized_cost : null,
    capitalizationStatus: row.capitalization_status, depreciationStartDate: dateText(row.depreciation_start_date),
    purchaseCost: row.purchase_cost, purchaseDate: dateText(row.purchase_date) };
}

async function audit(db, actor, action, id, previousValues, newValues, remarks) {
  return writeAuditEvent(db, { actorUserId: actor.actorUserId, ipAddress: actor.ipAddress,
    module: 'physical_assets', action: 'asset_depreciation_' + action, recordId: id, previousValues, newValues, remarks });
}

async function addPolicy(db, input, actor) {
  await requireCategory(db, input.row.category_id);
  const [id] = await db('depreciation_policies').insert({ ...input.row, status: 'inactive', created_by: actor.actorUserId });
  await saveSettings(db, policyKey(id), { status: 'draft', effectiveDate: input.effectiveDate }, actor.actorUserId);
  const item = await policyRecord(db, id);
  await audit(db, actor, 'policy_created', id, null, item);
  return item;
}

async function changePolicy(db, id, input, actor) {
  const before = await policyRecord(db, id, true);
  if (before.status !== 'draft') throw conflict('DEPRECIATION_POLICY_LOCKED', 'Only a draft depreciation policy can be edited.');
  await requireCategory(db, input.row.category_id);
  await db('depreciation_policies').where('id', id).update(input.row);
  await saveSettings(db, policyKey(id), { status: 'draft', effectiveDate: input.effectiveDate }, actor.actorUserId);
  const after = await policyRecord(db, id);
  await audit(db, actor, 'policy_updated', id, before, after);
  return after;
}

async function decidePolicy(db, id, action, reference, actor) {
  const before = await policyRecord(db, id, true);
  const required = action === 'approve' ? 'draft' : 'approved';
  if (before.status !== required) {
    throw conflict('DEPRECIATION_POLICY_TRANSITION', 'This depreciation policy is not eligible for that status change.');
  }
  const { now } = await databaseDate(db);
  const metadata = action === 'approve'
    ? { status: 'approved', effectiveDate: before.effectiveDate, approvalReference: reference, approvedBy: actor.actorUserId, approvedAt: now }
    : { ...await settings(db, policyKey(id)), status: 'retired', retiredBy: actor.actorUserId, retiredAt: now };
  await db('depreciation_policies').where('id', id).update({ status: action === 'approve' ? 'active' : 'inactive' });
  await saveSettings(db, policyKey(id), metadata, actor.actorUserId);
  const item = await policyRecord(db, id);
  await audit(db, actor, action === 'approve' ? 'policy_approved' : 'policy_retired', id, before, item, reference);
  return item;
}

function readCapitalizationInput(input) {
  const values = fields.body(input, ['capitalizedCost', 'capitalizationDate', 'financeReference']);
  const cost = values.capitalizedCost == null || values.capitalizedCost === '' ? null
    : fields.money(values.capitalizedCost, 'the capitalized cost');
  return {
    cost,
    date: values.capitalizationDate == null || values.capitalizationDate === '' ? null
      : civilDate(values.capitalizationDate, 'the capitalization date'),
    reference: fields.text(values.financeReference, 'the Finance capitalization reference', { required: true, max: 150 }),
  };
}

// Finance confirms the capitalized cost of a registered asset (Phase 2 PRD §5.14 and §7). This is the only way an asset
// becomes eligible for a depreciation schedule; the change is appended to asset_cost_history and audited.
async function capitalizeAsset(db, id, input, actor) {
  const asset = await assetRecord(db, id, true);
  if (asset.capitalization_status !== 'pending') {
    throw conflict('DEPRECIATION_CAPITALIZATION_LOCKED', 'Only an asset pending capitalization can be capitalized.');
  }
  if (asset.status === 'disposed') throw conflict('DEPRECIATION_ASSET_DISPOSED', 'A disposed asset cannot be capitalized.');
  if (!genuine(asset)) throw conflict('DEPRECIATION_ASSET_CLASS', 'Capitalization requires a verified company asset.');
  const category = await db('asset_categories').where('id', asset.category_id).first('capitalization_applicable');
  if (!category?.capitalization_applicable) throw invalid('This asset category is not capitalized.');
  if (!validCurrency(asset.currency)) throw invalid('Record the asset purchase currency before capitalization.');
  const cost = input.cost ?? String(asset.purchase_cost);
  const costUnits = moneyUnits(cost);
  if (costUnits == null || costUnits === 0n) throw invalid('Enter a capitalized cost greater than zero.');
  if (costUnits < (moneyUnits(String(asset.residual_value)) ?? 0n)) {
    throw invalid('The capitalized cost cannot be less than the residual value.');
  }
  const purchaseDate = dateText(asset.purchase_date);
  const effectiveDate = input.date ?? purchaseDate;
  const { today } = await databaseDate(db);
  if (!effectiveDate) throw invalid('Enter the capitalization date.');
  if (effectiveDate > today) throw invalid('The capitalization date cannot be in the future.');
  if (purchaseDate && effectiveDate < purchaseDate) throw invalid('The capitalization date cannot precede the purchase date.');
  const priorUnits = moneyUnits(String(asset.capitalized_cost)) ?? 0n;
  const capitalizedCost = moneyText(costUnits);
  const before = assetView(asset);
  await db('physical_assets').where('id', id).update({
    capitalization_status: 'capitalized', capitalized_cost: capitalizedCost,
    depreciation_start_date: asset.depreciation_start_date ?? effectiveDate,
  });
  const delta = costUnits - priorUnits;
  await db('asset_cost_history').insert({
    asset_id: id, change_type: 'capitalization', amount_delta: (delta < 0n ? '-' : '') + moneyText(delta < 0n ? -delta : delta),
    capitalized_cost_after: capitalizedCost, currency: asset.currency, effective_date: effectiveDate,
    reason: 'Finance capitalization ' + input.reference, actor_user_id: actor.actorUserId,
  });
  const item = assetView(await assetRecord(db, id));
  await audit(db, actor, 'asset_capitalized', id, before, item, input.reference);
  return item;
}

async function removeDraft(db, id, actor) {
  const before = await policyRecord(db, id, true);
  if (before.status !== 'draft') throw conflict('DEPRECIATION_POLICY_LOCKED', 'Only an unused draft depreciation policy can be deleted.');
  if (await db('physical_assets').where('depreciation_policy_id', id).first('id')
    || await db('asset_depreciation_schedules').where('policy_id', id).first('id')) {
    throw conflict('DEPRECIATION_POLICY_IN_USE', 'The depreciation policy is referenced by an asset or schedule.');
  }
  await db('app_settings').where('setting_key', policyKey(id)).delete();
  await db('depreciation_policies').where('id', id).delete();
  await audit(db, actor, 'policy_deleted', id, before);
}

async function schedulePlan(db, input, persist) {
  const asset = await assetRecord(db, input.assetId, persist);
  const policy = await policyRecord(db, input.policyId, persist);
  if (persist ? policy.status !== 'approved' : !['draft', 'approved'].includes(policy.status)) {
    throw conflict('DEPRECIATION_POLICY_APPROVAL_REQUIRED', 'Select a configured depreciation policy. Generating a schedule requires recorded Finance approval.');
  }
  if (asset.status === 'disposed') throw conflict('DEPRECIATION_ASSET_DISPOSED', 'A disposed asset cannot start a depreciation schedule.');
  const category = await db('asset_categories').where('id', asset.category_id).first('depreciation_applicable');
  if (!category?.depreciation_applicable || (policy.categoryId != null && Number(policy.categoryId) !== Number(asset.category_id))) {
    throw invalid('Choose a depreciation-eligible asset covered by the policy.');
  }
  if (asset.depreciation_policy_id != null && Number(asset.depreciation_policy_id) !== policy.id) {
    throw conflict('DEPRECIATION_ASSET_POLICY_CHANGED', 'The asset already specifies a different depreciation policy.');
  }
  if (persist && !genuine(asset)) throw conflict('DEPRECIATION_ASSET_CLASS', 'Depreciation schedules require a verified company asset.');
  // A preview may estimate from the purchase cost. Saving a schedule still requires the Finance-confirmed capitalized cost.
  const capitalized = asset.capitalization_status === 'capitalized';
  const cost = moneyUnits(capitalized || persist ? asset.capitalized_cost : asset.purchase_cost);
  const percent = moneyUnits(policy.residualValuePercent);
  if ((persist && !capitalized) || cost == null || !validCurrency(asset.currency)) {
    throw conflict('DEPRECIATION_CAPITALIZATION_REQUIRED', persist ? 'A confirmed capitalized cost and currency are required.'
      : 'Record the purchase cost and currency of this asset first.');
  }
  if (percent == null || percent > 10000n) throw conflict('DEPRECIATION_POLICY_INVALID', 'The approved residual percentage is invalid.');
  const recordedStart = dateText(asset.depreciation_start_date);
  const start = input.startDate ?? recordedStart;
  if (!start) throw invalid('Enter the verified depreciation start date.');
  if (recordedStart && start !== recordedStart) throw invalid('Use the depreciation start date recorded on the asset.');
  const purchaseDate = dateText(asset.purchase_date);
  if (!policy.effectiveDate || start < policy.effectiveDate || (purchaseDate && start < purchaseDate)) {
    throw invalid('The depreciation start must be on or after the policy effective date and the recorded purchase date.');
  }
  const basis = moneyText(cost);
  const residual = moneyText(residualFromPercent(cost, percent));
  const periods = calculateDepreciation({ capitalizedCost: basis, residualValue: residual, life: policy.usefulLifeMonths,
    method: policy.method, wdvRate: policy.wdvRatePercent, frequency: policy.frequency, startDate: start,
    financialYearStartMonth: policy.financialYearStartMonth });
  return { asset, policy, basis, residual, periods, start, end: periods.at(-1).periodEnd };
}

function periodView(row) {
  if (!row) return null;
  return { id: String(row.id), periodStart: dateText(row.period_start), periodEnd: dateText(row.period_end),
    financialYear: row.financial_year, openingBookValue: row.opening_book_value, depreciationAmount: row.depreciation_amount,
    accumulatedDepreciation: row.accumulated_depreciation, closingBookValue: row.closing_book_value, status: row.status,
    postedAt: row.posted_at instanceof Date ? row.posted_at.toISOString() : row.posted_at ?? null };
}

function postingBlocker({ enabled, asset, schedule, metadata, policy, next, today }) {
  if (!enabled) return 'Depreciation posting is disabled until Finance authorizes production posting.';
  if (policy?.status !== 'approved') return 'A Finance-approved policy is required.';
  if (policy.effectiveDate > dateText(schedule.start_date)) return 'The schedule begins before the policy effective date.';
  if (schedule.status !== 'active' || !next) return 'There are no open depreciation periods to post.';
  if (!genuine(asset) || asset.status === 'disposed') return 'Only eligible company assets can be posted.';
  if (!sameBasis(asset, schedule, metadata)) return 'The confirmed asset basis or schedule currency has changed.';
  const fiscalMonth = metadata?.financialYearStartMonth;
  if (!Number.isInteger(fiscalMonth) || fiscalMonth < 1 || fiscalMonth > 12) return 'The schedule has no valid fiscal-year snapshot.';
  if (dateText(next.period_end) >= today) return 'The next depreciation period has not ended.';
  return null;
}

function scheduleView(row, asset, policy, metadata, periods, next, options) {
  return { id: Number(row.id), assetId: Number(asset.id), assetCode: asset.asset_code, assetName: asset.asset_name,
    policyId: row.policy_id, policyName: policy?.name ?? null, method: row.method, frequency: row.frequency,
    currency: metadata?.currency ?? null, depreciableCost: row.depreciable_cost, residualValue: row.residual_value,
    financialYearStartMonth: metadata?.financialYearStartMonth ?? null, usefulLifeMonths: row.useful_life_months,
    startDate: dateText(row.start_date), endDate: dateText(row.end_date), status: row.status, periods: periods.map(periodView),
    nextPeriodStart: dateText(next?.period_start),
    postingBlocker: postingBlocker({ ...options, asset, schedule: row, metadata, policy, next }) };
}

async function scheduleRecord(db, id, enabled) {
  const row = await db('asset_depreciation_schedules').where('id', id).first();
  if (!row) throw notFound('depreciation schedule');
  const [asset, policy, metadata, periods, clock, posted] = await Promise.all([
    assetRecord(db, row.asset_id), row.policy_id ? policyRecord(db, row.policy_id) : null, settings(db, scheduleKey(id)),
    db('asset_depreciation_entries').where('schedule_id', id).orderBy('period_start').orderBy('id'), databaseDate(db),
    assetDepreciationAt(db, row.asset_id),
  ]);
  return {
    ...scheduleView(row, asset, policy, metadata, periods,
      periods.find(period => period.status === 'calculated'), { enabled, today: clock.today }),
    currentBookValue: posted?.net_book_value ?? null, postedAccumulatedDepreciation: posted?.accumulated_depreciation ?? null,
  };
}

async function overview(db, enabled) {
  const nextPeriods = db('asset_depreciation_entries').where('status', 'calculated').groupBy('schedule_id')
    .min('period_start as period_start').min('period_end as period_end').select('schedule_id').as('next_period');
  const [assets, categories, policies, schedules, metadataRows, clock] = await Promise.all([
    db('physical_assets').select('*').orderBy('asset_code'),
    db('asset_categories').select('id', 'category_name as name').orderBy('category_name'),
    db('depreciation_policies as p').leftJoin('asset_categories as c', 'c.id', 'p.category_id')
      .select('p.*', 'c.category_name').orderBy('p.policy_name'),
    db('asset_depreciation_schedules as s').leftJoin(nextPeriods, 'next_period.schedule_id', 's.id')
      .select('s.*', 'next_period.period_start', 'next_period.period_end').orderBy('s.start_date', 'desc').orderBy('s.id', 'desc'),
    db('app_settings').whereRaw('LEFT(setting_key, ?) = ?', [policyPrefix.length, policyPrefix])
      .orWhereRaw('LEFT(setting_key, ?) = ?', [schedulePrefix.length, schedulePrefix]).select('setting_key', 'setting_value'),
    databaseDate(db),
  ]);
  const metadata = new Map(metadataRows.map(row => [row.setting_key, parsed(row.setting_value)]));
  const policyViews = policies.map(row => policyView(row, metadata.get(policyKey(row.id))));
  const policyById = new Map(policyViews.map(row => [row.id, row]));
  const assetById = new Map(assets.map(row => [Number(row.id), row]));
  return {
    assets: assets.map(assetView), categories, policies: policyViews, postingEnabled: enabled,
    schedules: schedules.map(row => scheduleView(row, assetById.get(Number(row.asset_id)), policyById.get(Number(row.policy_id)),
      metadata.get(scheduleKey(row.id)), [], row.period_start ? row : null, { enabled, today: clock.today })),
  };
}

async function generateSchedule(db, input, actor, enabled) {
  const { asset, policy, basis, residual, periods, start, end } = await schedulePlan(db, input, true);
  const open = await db('asset_depreciation_schedules').where('open_asset_id', asset.id).first('id', 'policy_id', 'start_date');
  if (open) {
    if (Number(open.policy_id) === policy.id && dateText(open.start_date) === start) return scheduleRecord(db, open.id, enabled);
    throw conflict('DEPRECIATION_SCHEDULE_EXISTS', 'An active depreciation schedule already exists for this asset.');
  }
  if (await db('asset_depreciation_entries').where('asset_id', asset.id).whereIn('status', ['posted', 'reversed']).first('id')) {
    throw conflict('DEPRECIATION_HISTORY_EXISTS', 'Recorded depreciation requires an approved carry-forward before generating a replacement schedule.');
  }
  const [id] = await db('asset_depreciation_schedules').insert({ asset_id: asset.id, policy_id: policy.id, method: policy.method,
    depreciable_cost: basis, residual_value: residual, useful_life_months: policy.usefulLifeMonths, frequency: policy.frequency,
    wdv_rate_percent: policy.wdvRatePercent, start_date: start, end_date: end, created_by: actor.actorUserId, status: 'active' });
  await saveSettings(db, scheduleKey(id), {
    currency: asset.currency, financialYearStartMonth: policy.financialYearStartMonth,
  }, actor.actorUserId);
  await db('asset_depreciation_entries').insert(periods.map(period => ({
    schedule_id: id, asset_id: asset.id, period_start: period.periodStart, period_end: period.periodEnd,
    financial_year: period.financialYear, opening_book_value: period.openingBookValue, depreciation_amount: period.depreciationAmount,
    accumulated_depreciation: period.accumulatedDepreciation, closing_book_value: period.closingBookValue, status: 'calculated',
  })));
  await audit(db, actor, 'schedule_generated', id, null, { assetId: asset.id, policyId: policy.id, start, end, basis, residual, currency: asset.currency });
  return scheduleRecord(db, id, enabled);
}

async function previewSchedule(db, input) {
  const { asset, policy, basis, residual, periods, start, end } = await schedulePlan(db, input, false);
  return { id: null, assetId: Number(asset.id), assetCode: asset.asset_code, assetName: asset.asset_name, policyId: policy.id,
    policyName: policy.name, method: policy.method, frequency: policy.frequency, currency: asset.currency, depreciableCost: basis,
    residualValue: residual, financialYearStartMonth: policy.financialYearStartMonth, usefulLifeMonths: policy.usefulLifeMonths,
    startDate: start, endDate: end, status: 'preview', periods: periods.map(period => ({ ...period, status: 'preview' })),
    nextPeriodStart: null, postingBlocker: 'Generate the approved schedule before posting.' };
}

async function postPeriod(db, id, periodStart, actor) {
  const reference = await db('asset_depreciation_schedules').where('id', id).first('asset_id');
  if (!reference) throw notFound('depreciation schedule');
  const asset = await assetRecord(db, reference.asset_id, true);
  const schedule = await db('asset_depreciation_schedules').where('id', id).forUpdate().first();
  const entries = db('asset_depreciation_entries').where('schedule_id', id);
  const posted = await entries.clone().where({ period_start: periodStart, status: 'posted' }).first();
  if (posted?.reversal_of_entry_id == null && posted && !await db('asset_depreciation_entries')
    .where({ reversal_of_entry_id: posted.id, status: 'posted' }).first('id')) {
    return { item: await scheduleRecord(db, id, true), alreadyPosted: true };
  }
  const next = await entries.clone().where('status', 'calculated').orderBy('period_start').forUpdate().first();
  const policy = schedule.policy_id ? await policyRecord(db, schedule.policy_id, true) : null;
  const metadata = await settings(db, scheduleKey(id));
  const { today } = await databaseDate(db);
  const blocker = postingBlocker({ enabled: true, asset, schedule, metadata, policy, next, today });
  if (blocker) throw conflict('DEPRECIATION_POSTING_BLOCKED', blocker);
  if (dateText(next.period_start) !== periodStart) throw conflict('DEPRECIATION_PERIOD_SEQUENCE', 'Post the earliest unposted period first.');
  const history = db('asset_depreciation_entries').where('asset_id', asset.id);
  if (await history.clone().whereIn('status', ['posted', 'reversed']).where('period_start', '<=', dateText(next.period_end))
    .where('period_end', '>=', periodStart).first('id')) {
    throw conflict('DEPRECIATION_PERIOD_EXISTS', 'Depreciation for this asset and period already exists.');
  }
  if (await entries.clone().where(builder => builder.where('status', 'reversed').orWhereNotNull('reversal_of_entry_id')).first('id')) {
    throw conflict('DEPRECIATION_HISTORY_CHANGED', 'Resolve the schedule reversal before posting later periods.');
  }
  const previous = await entries.clone().where('status', 'posted').orderBy('period_end', 'desc').first();
  if (previous ? moneyUnits(previous.closing_book_value) !== moneyUnits(next.opening_book_value)
    : moneyUnits(schedule.depreciable_cost) !== moneyUnits(next.opening_book_value)) {
    throw conflict('DEPRECIATION_HISTORY_CHANGED', 'The unposted period no longer matches the verified opening balance.');
  }
  const expected = calculateDepreciation({ capitalizedCost: schedule.depreciable_cost, residualValue: schedule.residual_value,
    life: schedule.useful_life_months, method: schedule.method, wdvRate: schedule.wdv_rate_percent, frequency: schedule.frequency,
    startDate: dateText(schedule.start_date), financialYearStartMonth: metadata.financialYearStartMonth })
    .find(period => period.periodStart === periodStart);
  if (!expected || expected.periodEnd !== dateText(next.period_end) || expected.financialYear !== next.financial_year
    || moneyUnits(expected.openingBookValue) !== moneyUnits(next.opening_book_value)
    || moneyUnits(expected.depreciationAmount) !== moneyUnits(next.depreciation_amount)
    || moneyUnits(expected.accumulatedDepreciation) !== moneyUnits(next.accumulated_depreciation)
    || moneyUnits(expected.closingBookValue) !== moneyUnits(next.closing_book_value)) {
    throw conflict('DEPRECIATION_PERIOD_CHANGED', 'The calculated period does not match its depreciation schedule. Review it before posting.');
  }
  const updated = await entries.clone().where({ id: next.id, status: 'calculated' })
    .update({ status: 'posted', posted_by_user_id: actor.actorUserId, posted_at: db.raw('UTC_TIMESTAMP(3)') });
  if (updated !== 1) throw conflict('DEPRECIATION_PERIOD_EXISTS', 'The depreciation period changed before posting.');
  await audit(db, actor, 'period_posted', id, { status: 'calculated' }, {
    assetId: Number(asset.id), entryId: String(next.id), periodStart, depreciationAmount: next.depreciation_amount,
    closingBookValue: next.closing_book_value, currency: metadata.currency,
  });
  return { item: await scheduleRecord(db, id, true), alreadyPosted: false };
}

function translate(error) {
  if (error instanceof AuthError) return error;
  if (error.code === 'ER_DUP_ENTRY' || ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
    return conflict('DEPRECIATION_WRITE_CONFLICT', 'The write conflicted with another record. Refresh and review the policy or schedule.');
  }
  if (error.code === 'ER_ROW_IS_REFERENCED_2') return conflict('DEPRECIATION_POLICY_IN_USE', 'The policy is referenced by another record.');
  if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
    return new AuthError(503, 'DEPRECIATION_SCHEMA_UNAVAILABLE', 'The configured depreciation tables are unavailable.');
  }
  return error;
}

function createAssetDepreciationService({ database = getDatabase,
  postingEnabled = () => process.env.PHYSICAL_ASSET_DEPRECIATION_POSTING_ENABLED === '1' } = {}) {
  async function transact(work, options) {
    try { return await database().transaction(work, options); } catch (error) { throw translate(error); }
  }
  const read = work => transact(work, { readOnly: true });
  const write = work => transact(work, { isolationLevel: 'read committed' });
  const getPolicyId = value => pathId(value, 'depreciation policy');
  const getScheduleId = value => pathId(value, 'depreciation schedule');
  return {
    overview: () => read(db => overview(db, postingEnabled())),
    getSchedule: id => read(db => scheduleRecord(db, getScheduleId(id), postingEnabled())),
    addPolicy: (body, actor) => write(db => addPolicy(db, readPolicyInput(body), actor)),
    changePolicy: (id, body, actor) => write(db => changePolicy(db, getPolicyId(id), readPolicyInput(body), actor)),
    deletePolicy: (id, actor) => write(db => removeDraft(db, getPolicyId(id), actor)),
    decidePolicy: (id, action, body, actor) => {
      const values = fields.body(body ?? {}, action === 'approve' ? ['approvalReference'] : []);
      const reference = action === 'approve'
        ? fields.text(values.approvalReference, 'the Finance approval reference', { required: true, max: 150 }) : null;
      return write(db => decidePolicy(db, getPolicyId(id), action, reference, actor));
    },
    capitalize: async (id, body, actor) => {
      const input = readCapitalizationInput(body);
      return write(db => capitalizeAsset(db, pathId(id, 'physical asset'), input, actor));
    },
    preview: body => read(db => previewSchedule(db, readScheduleInput(body))),
    generate: (body, actor) => write(db => generateSchedule(db, readScheduleInput(body), actor, postingEnabled())),
    post: (id, body, actor) => {
      if (!postingEnabled()) throw new AuthError(403, 'DEPRECIATION_POSTING_DISABLED', 'Depreciation posting is disabled until Finance authorizes production posting.');
      const values = fields.body(body, ['periodStart']);
      const start = civilDate(values.periodStart, 'the period start date');
      return write(db => postPeriod(db, getScheduleId(id), start, actor));
    },
  };
}

module.exports = { createAssetDepreciationService, readPolicyInput };

