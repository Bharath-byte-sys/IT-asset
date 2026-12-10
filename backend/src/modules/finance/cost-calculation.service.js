'use strict';

const { AuthError } = require('../auth/auth.service.js');

const maxAmount = 99999999999999n;
const cycleMonths = new Map([
  ['monthly', 1n], ['quarterly', 3n], ['half_yearly', 6n],
  ['yearly', 12n], ['two_year', 24n], ['three_year', 36n],
]);
const exchangeScale = 1000000000000n;
const millisecondsPerDay = 86400000;

function invalidAmount(message) {
  return new AuthError(400, 'INVALID_LICENSE_PURCHASE', message);
}

function scaledDecimal(value, digits, scale, label, optional = false) {
  if (optional && (value == null || value === '')) return 0n;
  const pattern = new RegExp('^[0-9]{1,' + digits + '}(?:\\.[0-9]{1,' + scale + '})?$');
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw invalidAmount('Enter a nonnegative ' + label + ' with at most ' + scale + ' decimal places.');
  }
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(scale, '0'));
}

function decimalText(value, scale = 2) {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0');
  return (negative ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale);
}

function roundDivide(amount, divisor) {
  if (amount < 0n) return -roundDivide(-amount, divisor);
  return (amount + divisor / 2n) / divisor;
}

function readMoney(amount) {
  if (typeof amount !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/u.test(amount)) {
    throw new TypeError('An exact decimal money string is required.');
  }
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole + fraction.padEnd(2, '0'));
}

function count(value) {
  if (typeof value === 'string' && /^\d+$/u.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
}

function validCustomBillingMonths(months) {
  return Number.isInteger(months) && months >= 13 && months <= 65535;
}

function billingDuration(billingCycle, billingMonths, required) {
  if (billingCycle === 'other_multi_year') {
    if (billingMonths == null && !required) return null;
    if (!validCustomBillingMonths(billingMonths)) {
      throw invalidAmount('Enter a custom billing duration from 13 to 65535 whole months.');
    }
    return billingMonths;
  }
  if (billingMonths != null) throw invalidAmount('Custom billing months only apply to a custom multi-year cycle.');
  return null;
}

function readPurchaseDate(value, label) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/u.test(value)) {
    throw invalidAmount('Enter a valid ' + label + '.');
  }
  const timestamp = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString().slice(0, 10) !== value) {
    throw invalidAmount('Enter a valid ' + label + '.');
  }
  return value;
}

function validateRenewalDate(billingCycle, effectiveFrom, renewalDate) {
  if (billingCycle === 'one_time' && renewalDate !== null) {
    throw invalidAmount('One-time purchases do not have a renewal date.');
  }
  if (billingCycle !== 'one_time' && (renewalDate === null || renewalDate <= effectiveFrom)) {
    throw invalidAmount('Enter a renewal date after the effective date.');
  }
}

function periodInputs({ billingCycle, billingMonths, pricingModel = 'per_seat', currency, exchangeCurrency, exchangeRate }) {
  if (pricingModel !== 'per_seat' && pricingModel !== 'fixed') {
    throw invalidAmount('Select per-seat or fixed-price billing.');
  }
  const duration = billingDuration(billingCycle, billingMonths, true);
  const target = typeof exchangeCurrency === 'string' ? exchangeCurrency.trim().toUpperCase() : exchangeCurrency;
  if (target == null && exchangeRate == null) {
    return { pricing_model: pricingModel, billing_months: duration, exchange_currency: null, exchange_rate: null };
  }
  if (typeof target !== 'string' || !/^[A-Z]{3}$/u.test(target) || target === currency) {
    throw invalidAmount('Enter a different three-letter exchange currency together with the recorded rate.');
  }
  const rate = scaledDecimal(exchangeRate, 12, 12, 'exchange rate');
  if (rate === 0n) throw invalidAmount('The recorded exchange rate must be positive.');
  return {
    pricing_model: pricingModel, billing_months: duration,
    exchange_currency: target, exchange_rate: decimalText(rate, 12),
  };
}

function calculatePurchaseAmounts({
  purchasedQuantity, billingCycle, billingMonths, pricingModel = 'per_seat', unitPrice, fixedPrice,
  discountAmount, taxPercentage,
}) {
  const quantity = count(purchasedQuantity);
  if (quantity === null) throw invalidAmount('Enter a nonnegative purchased quantity.');
  if (pricingModel !== 'per_seat' && pricingModel !== 'fixed') {
    throw invalidAmount('Select per-seat or fixed-price billing.');
  }
  const fixed = pricingModel === 'fixed';
  if (fixed ? unitPrice != null : fixedPrice != null) {
    throw invalidAmount('Enter only the price that matches the selected pricing model.');
  }
  const price = scaledDecimal(fixed ? fixedPrice : unitPrice, 12, 2, fixed ? 'fixed price' : 'unit price');
  const discount = scaledDecimal(discountAmount, 12, 2, 'discount amount', true);
  const taxRate = scaledDecimal(taxPercentage, 3, 4, 'tax percentage', true);
  if (taxRate > 1000000n) throw invalidAmount('Enter a tax percentage from 0 to 100.');
  const subtotal = fixed ? price : price * quantity;
  if (discount > subtotal) throw invalidAmount('The discount cannot exceed the purchase subtotal.');
  const taxable = subtotal - discount;
  const tax = roundDivide(taxable * taxRate, 1000000n);
  const total = taxable + tax;
  if (total > maxAmount) throw invalidAmount('The purchase total exceeds the database amount range.');
  const duration = billingDuration(billingCycle, billingMonths, false);
  const months = duration ? BigInt(duration) : cycleMonths.get(billingCycle);
  const monthly = months ? roundDivide(taxable, months) : null;
  return {
    unit_price: decimalText(price), discount_amount: decimalText(discount),
    tax_percentage: decimalText(taxRate, 4), tax_amount: decimalText(tax),
    total_amount: decimalText(total), monthly_equivalent: monthly === null ? null : decimalText(monthly),
  };
}

function calculatePeriodMetrics({
  monthlyEquivalent, totalAmount, pricingModel, billingCycle, purchasedQuantity, allocatedQuantity, availableQuantity,
}) {
  const oneTime = billingCycle === 'one_time';
  const monthly = oneTime || monthlyEquivalent == null ? null : readMoney(monthlyEquivalent);
  const capacity = count(purchasedQuantity);
  const allocated = count(allocatedQuantity);
  const available = count(availableQuantity);
  const hasSeatPrice = monthly !== null && pricingModel === 'per_seat' && capacity !== null && capacity > 0n;
  const seatAmount = seats => hasSeatPrice && seats !== null && seats <= capacity
    ? decimalText(roundDivide(monthly * seats, capacity)) : null;
  const consistentCounts = allocated === null || available === null || allocated + available <= capacity;
  return {
    contractualRecurringCost: !oneTime ? totalAmount ?? null : null,
    oneTimeAmount: oneTime ? totalAmount ?? null : null,
    monthlyEquivalentCost: monthly === null ? null : decimalText(monthly),
    annualizedRecurringCost: monthly === null ? null : decimalText(monthly * 12n),
    monthlyCostPerSeat: seatAmount(1n),
    allocatedLicenseCost: consistentCounts ? seatAmount(allocated) : null,
    unusedLicenseCost: consistentCounts ? seatAmount(available) : null,
  };
}

function recordedMoney(value) {
  return typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/u.test(value) ? readMoney(value) : null;
}

function normalizeRecordedCycleTotal({ billingCycle, billingMonths, totalAmount, taxAmount, taxPercentage }) {
  const months = billingCycle === 'other_multi_year' && validCustomBillingMonths(billingMonths)
    ? BigInt(billingMonths) : cycleMonths.get(billingCycle);
  const total = recordedMoney(totalAmount);
  // A recorded cycle total is discounted already. Strip only known tax.
  const tax = taxAmount == null && (taxPercentage == null || /^0+(?:\.0+)?$/u.test(taxPercentage))
    ? 0n : recordedMoney(taxAmount);
  if (!months || total == null || tax == null || tax > total) return null;
  return roundDivide(total - tax, months);
}

function calculateRecordedRecurringCosts(period) {
  const { billingCycle, monthlyEquivalent } = period;
  if (billingCycle === 'one_time') return null;
  // Prefer the saved monthly amount. A legacy cycle total can supply a missing monthly amount.
  const monthly = monthlyEquivalent == null ? normalizeRecordedCycleTotal(period) : recordedMoney(monthlyEquivalent);
  if (monthly == null) return null;
  const { monthlyEquivalentCost, annualizedRecurringCost } =
    calculatePeriodMetrics({ billingCycle, monthlyEquivalent: decimalText(monthly) });
  return { monthlyEquivalentCost, annualizedRecurringCost };
}

// Give leftover cents to the largest remainders. The caller supplies a stable order for ties.
function splitCents(amount, weights) {
  const sum = weights.reduce((total, weight) => total + weight, 0n);
  if (sum === 0n) return weights.map(() => 0n);
  const shares = weights.map((weight, index) => {
    const product = amount * weight;
    return { index, amount: product / sum, remainder: product % sum };
  });
  const remaining = amount - shares.reduce((total, share) => total + share.amount, 0n);
  const ranked = [...shares].sort((a, b) => a.remainder === b.remainder ? a.index - b.index
    : a.remainder > b.remainder ? -1 : 1);
  for (let index = 0; index < Number(remaining); index++) ranked[index].amount++;
  return shares.map(share => share.amount);
}

function sumMoney(amounts) {
  return decimalText(amounts.reduce((sum, amount) => sum + readMoney(amount), 0n));
}

function convertMoney(amount, exchangeRate) {
  if (amount == null || exchangeRate == null) return null;
  const rate = scaledDecimal(exchangeRate, 12, 12, 'exchange rate');
  if (rate === 0n) throw invalidAmount('The recorded exchange rate must be positive.');
  return decimalText(roundDivide(readMoney(amount) * rate, exchangeScale));
}

function dayIndex(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
    throw new TypeError('An ISO calendar date is required.');
  }
  const value = new Date(date + 'T00:00:00.000Z');
  if (!Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== date) {
    throw new TypeError('An ISO calendar date is required.');
  }
  return value.getTime() / millisecondsPerDay;
}

function calendarMonth(month) {
  if (typeof month !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month)) {
    throw new TypeError('Select a valid calendar month.');
  }
  const first = dayIndex(month + '-01');
  const next = new Date(first * millisecondsPerDay);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const calendarDays = next.getTime() / millisecondsPerDay - first;
  return { first, last: first + calendarDays - 1, calendarDays };
}

function calendarRecognitionSegments(periods, { first, last }) {
  const segments = periods.map(period => ({
    period,
    from: Math.max(first, dayIndex(period.effectiveFrom), period.serviceStart == null ? first : dayIndex(period.serviceStart)),
    to: Math.min(last, period.effectiveTo == null ? last : dayIndex(period.effectiveTo),
      period.serviceEnd == null ? last : dayIndex(period.serviceEnd)),
  })).filter(segment => segment.from <= segment.to).sort((a, b) => a.from - b.from);
  let previousEnd = first - 1;
  for (const { from, to } of segments) {
    if (from <= previousEnd) throw new TypeError('Overlapping financial periods require reconciliation.');
    previousEnd = to;
  }
  return segments;
}

// The caller explicitly opts in to this preview and supplies one subscription's effective periods.
function calculateRecognitionPreview(periods, { month, method }) {
  if (method !== 'calendar_days') throw new TypeError('Select the calendar-days preview method.');
  const window = calendarMonth(month);
  const segments = calendarRecognitionSegments(periods, window);
  const { calendarDays } = window;
  const byCurrency = new Map();
  let unrecognizedPeriodCount = 0;
  for (const { period, from, to } of segments) {
    if (period.monthlyEquivalent == null) {
      unrecognizedPeriodCount += 1;
      continue;
    }
    const weighted = readMoney(period.monthlyEquivalent) * BigInt(to - from + 1);
    byCurrency.set(period.currency, (byCurrency.get(period.currency) ?? 0n) + weighted);
  }
  const amounts = Array.from(byCurrency, ([currency, weighted]) => ({
    currency, amount: decimalText(roundDivide(weighted, BigInt(calendarDays))),
  }));
  return { month, method, calendarDays, amounts, unrecognizedPeriodCount };
}

module.exports = {
  calendarMonth, calendarRecognitionSegments, calculatePeriodMetrics, calculatePurchaseAmounts,
  calculateRecordedRecurringCosts,
  calculateRecognitionPreview, convertMoney, dayIndex, decimalText, periodInputs, readMoney, readPurchaseDate,
  roundDivide, splitCents, sumMoney, validateRenewalDate,
};
