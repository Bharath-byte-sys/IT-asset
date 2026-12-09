'use strict';

const { fields, invalid } = require('./physical-asset.validation.js');

const dayMs = 86400000;
// Least common multiple of the possible lengths of a service month.
const monthUnits = 377580n;
const monthsPerPeriod = { monthly: 1, quarterly: 3, yearly: 12 };
const methods = ['straight_line', 'written_down_value'];

function moneyUnits(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (!/^\d{1,16}(\.\d{1,2})?$/u.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole + fraction.padEnd(2, '0'));
}

function moneyText(units) {
  const digits = units.toString().padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

const min = (a, b) => a < b ? a : b;
const rounded = (units, divisor) => (units + divisor / 2n) / divisor;
const iso = value => new Date(value).toISOString().slice(0, 10);
const atUtc = value => Date.parse(value + 'T00:00:00Z');

function civilDate(value, label) {
  const date = fields.date(value, label, { required: true });
  if (date < '1000-01-01' || date > '9949-12-31') throw invalid('Enter ' + label + ' between 1000 and 9949.');
  return date;
}

function addMonths(date, count) {
  const value = new Date(date);
  const month = value.getUTCMonth() + count;
  const year = value.getUTCFullYear();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(value.getUTCDate(), lastDay));
}

function financialPeriod(date, financialYearStartMonth, frequency) {
  const value = new Date(date);
  const start = financialYearStartMonth - 1;
  const month = value.getUTCMonth();
  const year = value.getUTCFullYear() - Number(month < start);
  const monthsSinceStart = (month - start + 12) % 12;
  const periodMonths = monthsPerPeriod[frequency];
  const periodStart = start + Math.floor(monthsSinceStart / periodMonths) * periodMonths;
  const financialYear = String(year).padStart(4, '0') + '-' + String((year + 1) % 100).padStart(2, '0');
  return { financialYear, boundary: Date.UTC(year, periodStart + periodMonths, 1) };
}

function fiscalSegments(start, life, financialYearStartMonth, frequency) {
  const pieces = [];
  for (let month = 0; month < life; month += 1) {
    const serviceStart = addMonths(start, month);
    const serviceEnd = addMonths(start, month + 1);
    const unitsPerDay = monthUnits / BigInt((serviceEnd - serviceStart) / dayMs);
    for (let cursor = serviceStart; cursor < serviceEnd;) {
      const { financialYear, boundary } = financialPeriod(cursor, financialYearStartMonth, frequency);
      const end = Math.min(boundary, serviceEnd);
      const units = unitsPerDay * BigInt((end - cursor) / dayMs);
      const previous = pieces.at(-1);
      if (previous?.boundary === boundary) {
        previous.end = end;
        previous.units += units;
      } else pieces.push({ start: cursor, end, units, financialYear, boundary });
      cursor = end;
    }
  }
  return pieces;
}

function residualFromPercent(cost, percent) {
  return rounded(cost * percent, 10000n);
}

function calculateDepreciation({ capitalizedCost, residualValue, life, method, wdvRate, frequency, startDate, financialYearStartMonth }) {
  const cost = moneyUnits(capitalizedCost);
  const residual = moneyUnits(residualValue);
  const rate = moneyUnits(wdvRate);
  if (cost == null || residual == null || residual > cost) throw invalid('Enter valid capitalized cost and residual value.');
  if (!Number.isInteger(life) || life < 1 || life > 600) throw invalid('Useful life must be 1 to 600 months.');
  if (!Number.isInteger(financialYearStartMonth) || financialYearStartMonth < 1 || financialYearStartMonth > 12
    || !Object.hasOwn(monthsPerPeriod, frequency)) throw invalid('Enter a valid financial-year start and frequency.');
  if (!methods.includes(method) || (method === 'straight_line' && wdvRate != null)
    || (method === 'written_down_value' && (rate == null || rate === 0n || rate > 10000n))) {
    throw invalid('Enter a valid depreciation method and annual rate.');
  }
  const start = atUtc(civilDate(startDate, 'the depreciation start date'));
  const usefulUnits = BigInt(life) * monthUnits;
  let opening = cost;
  let service = 0n;
  return fiscalSegments(start, life, financialYearStartMonth, frequency).map(segment => {
    service += segment.units;
    // Straight line rounds cumulative depreciation so all rounded periods reconcile to the residual floor.
    // WDV applies the approved annual rate to each opening balance, prorated by the elapsed service months.
    const charge = method === 'straight_line'
      ? rounded((cost - residual) * service, usefulUnits) - (cost - opening)
      : rounded(opening * rate * segment.units, 120000n * monthUnits);
    const depreciation = min(charge, opening - residual);
    const closing = opening - depreciation;
    const period = {
      periodStart: iso(segment.start), periodEnd: iso(segment.end - dayMs), financialYear: segment.financialYear,
      openingBookValue: moneyText(opening), depreciationAmount: moneyText(depreciation),
      accumulatedDepreciation: moneyText(cost - closing), closingBookValue: moneyText(closing),
    };
    opening = closing;
    return period;
  });
}

module.exports = { calculateDepreciation, civilDate, moneyUnits, moneyText, residualFromPercent, methods, monthsPerPeriod };

