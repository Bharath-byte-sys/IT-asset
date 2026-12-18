'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { readPurchaseDate } = require('../finance/cost-calculation.service.js');

const methods = new Set(['dedicated', 'seat_based', 'equal', 'license_based', 'percentage', 'manual']);

function invalid(message) {
  return new AuthError(400, 'INVALID_COST_ALLOCATION', message);
}

function record(value, keys) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key));
}

function readMonth(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/u.test(value)) {
    throw invalid('Choose a valid calendar month.');
  }
  return value;
}

function readMonthQuery(query, preview = false) {
  if (!record(query, preview ? ['month', 'recognitionMethod'] : ['month'])
      || (preview && query.recognitionMethod !== 'calendar_days')) {
    throw invalid(preview ? 'Choose a month and the calendar-days preview.' : 'Choose a calendar month.');
  }
  return readMonth(query.month);
}

function readMonthBody(body) {
  if (!record(body, ['month'])) throw invalid('Send the calendar month only.');
  return readMonth(body.month);
}

function readDate(value, label) {
  try {
    return readPurchaseDate(value, label);
  } catch (error) {
    if (error.code !== 'INVALID_LICENSE_PURCHASE') throw error;
    throw invalid(error.message);
  }
}

function scaledText(value, digits, scale, label) {
  const pattern = new RegExp('^\\d{1,' + digits + '}(?:\\.\\d{1,' + scale + '})?$');
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw invalid('Enter a nonnegative ' + label + ' with no more than ' + scale + ' decimal places.');
  }
  const [whole, fraction = ''] = value.split('.');
  return [BigInt(whole).toString(), fraction.padEnd(scale, '0')].join('.');
}

function readTarget(input, method) {
  const permitted = ['departmentId'];
  if (method === 'percentage') permitted.push('percentage');
  if (method === 'manual') permitted.push('amount');
  if (!record(input, permitted) || !Number.isSafeInteger(input.departmentId)
      || input.departmentId < 1 || input.departmentId > 4294967295) {
    throw invalid('Select a valid department for each allocation rule.');
  }
  const { departmentId } = input;
  if (method === 'percentage') {
    const percentage = scaledText(input.percentage, 3, 4, 'percentage');
    const share = BigInt(percentage.replace('.', ''));
    if (share <= 0n || share > 1000000n) throw invalid('Each department percentage must be above zero and at most 100.');
    return { departmentId, percentage, amount: null };
  }
  if (method === 'manual') {
    return { departmentId, percentage: null, amount: scaledText(input.amount, 12, 2, 'manual amount') };
  }
  return { departmentId, percentage: null, amount: null };
}

function lastDayOf(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, monthNumber, 0));
  return date.toISOString().slice(0, 10);
}

function readRule(body) {
  if (!record(body, ['method', 'effectiveFrom', 'effectiveTo', 'targets', 'supersedeCurrent']) || !methods.has(body.method)) {
    throw invalid('Select a supported cost allocation method.');
  }
  const { method, supersedeCurrent = false } = body;
  if (typeof supersedeCurrent !== 'boolean') throw invalid('Confirm whether this rule supersedes an open rule.');
  const effectiveFrom = readDate(body.effectiveFrom, 'effective start date');
  const effectiveTo = body.effectiveTo == null ? null : readDate(body.effectiveTo, 'effective end date');
  if (effectiveTo && effectiveTo < effectiveFrom) throw invalid('The effective end date must follow or equal the start date.');
  if (!Array.isArray(body.targets)) throw invalid('Provide the allocation department list.');
  const usesTargets = method !== 'dedicated' && method !== 'seat_based';
  if (usesTargets !== (body.targets.length > 0)) {
    throw invalid(usesTargets ? 'Select at least one department.' : 'This method determines departments from saved ownership or seat usage.');
  }
  const targets = body.targets.map(target => readTarget(target, method));
  if (new Set(targets.map(target => target.departmentId)).size !== targets.length) {
    throw invalid('Select each department only once.');
  }
  if (method === 'percentage' && targets.reduce((sum, target) => sum + BigInt(target.percentage.replace('.', '')), 0n) !== 1000000n) {
    throw invalid('Department percentages must add up to exactly 100%.');
  }
  if (method === 'manual') {
    const month = effectiveFrom.slice(0, 7);
    if (effectiveFrom !== month + '-01' || effectiveTo !== lastDayOf(month)) {
      throw invalid('Manual amounts must cover one whole calendar month.');
    }
  }
  return { method, effectiveFrom, effectiveTo, targets, supersedeCurrent };
}

async function checkRuleTargets(trx, subscription, rule) {
  const { method, targets } = rule;
  if (method === 'dedicated') {
    if (subscription.departmentId == null) {
      throw new AuthError(409, 'ALLOCATION_DEPARTMENT_REQUIRED', 'Assign an owning department before configuring dedicated costs.');
    }
    return;
  }
  // Any category may be chosen whatever the pricing model; only License Based needs license seats to weigh by.
  if (subscription.seatlessPurchase && method === 'license_based') {
    throw new AuthError(409, 'INCOMPATIBLE_COST_ALLOCATION_METHOD',
      'Choose an allocation method that fits a fixed-price service without seats.');
  }
  if (targets.length) {
    const departments = await trx('departments').whereIn('id', targets.map(target => target.departmentId)).select('id');
    if (departments.length !== targets.length) {
      throw new AuthError(400, 'INVALID_ALLOCATION_DEPARTMENT', 'Select existing allocation departments.');
    }
  }
}

module.exports = { checkRuleTargets, readMonthBody, readMonthQuery, readRule };
