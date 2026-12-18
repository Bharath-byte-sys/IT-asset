'use strict';

const { decimalText, readMoney, roundDivide } = require('../finance/cost-calculation.service.js');

const vendorBillingCycles = Object.freeze({
  monthly: 1n, every_two_months: 2n, quarterly: 3n, half_yearly: 6n, yearly: 12n,
});
const vendorBillingCurrencies = new Set(['INR', 'USD', 'GBP', 'EUR', 'AED', 'AUD', 'CAD', 'SGD', 'JPY']);

function calculateVendorBilling(billingCycle, amount) {
  const monthly = roundDivide(readMoney(amount), vendorBillingCycles[billingCycle]);
  return { monthlyEquivalentCost: decimalText(monthly), annualizedRecurringCost: decimalText(monthly * 12n) };
}

module.exports = { calculateVendorBilling, vendorBillingCycles, vendorBillingCurrencies };
