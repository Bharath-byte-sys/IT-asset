'use strict';

const { AuthError } = require('../auth/auth.service.js');

const statuses = Object.freeze(['draft', 'pending_approval', 'active', 'suspended', 'expired', 'cancelled', 'archived']);
const renewalStatuses = Object.freeze(['upcoming', 'review_required', 'renewal_approved', 'renewed', 'renewal_rejected', 'cancelled', 'expired']);
const identity = [
  ['vendorName', 'Vendor'], ['productName', 'Product'], ['subscriptionName', 'Subscription'],
  ['subscriptionStatus', 'Subscription status'],
];
const organization = [['buhName', 'BUH'], ['divisionName', 'Division'], ['departmentName', 'Department']];
const demo = ['isDemo', 'Demo subscription', 'boolean'];
const seatCounts = [
  ['purchasedSeats', 'Purchased seats', 'integer'], ['assignedSeats', 'Allocated seats', 'integer'],
  ['pendingSeats', 'Pending reservations', 'integer'], ['occupiedSeats', 'Occupied seats', 'integer'],
  ['unusedSeats', 'Available seats', 'integer'], ['assignedUtilizationPercentage', 'Assigned-seat utilization', 'percent'],
  ['occupancyPercentage', 'Occupied capacity', 'percent'],
];
const monthlyExpenditure = [
  ['month', 'Month', 'month'], ['subscriptionCount', 'Subscription count', 'integer'], ['currency', 'Currency'],
  ['amount', 'Monthly expenditure', 'money'], ['annualizedAmount', 'Annualized expenditure', 'money'],
];
const empty = {
  finance: 'No approved expenditure has been posted for the selected filters.',
  license: 'No license records match the selected filters.',
  subscriptions: 'No subscription records match the selected filters.',
  renewals: 'No saved renewal or expiry dates match the selected filters.',
};

function report(type, label, dateMode, columns, defaultSort, direction = 'asc',
  source = dateMode === 'periods' ? 'finance' : 'license') {
  return {
    type, label, dateMode, defaultSort, direction, source, emptyMessage: empty[source],
    columns: columns.map(([key, label, format = 'text', currencyKey]) => ({
      key, label, format, ...(currencyKey && { currencyKey }),
    })),
  };
}

const reports = [
  report('license-utilization', 'License Utilization Report', 'snapshot', [
    ...identity, ['licenseTypeName', 'License type'],
    ['buhName', 'Owning BUH'], ['divisionName', 'Owning division'], ['departmentName', 'Owning department'],
    ['allocationOrganizationSummary', 'Assigned seats by organization', 'multiline'], ...seatCounts, demo,
  ], 'subscriptionName'),
  report('unused-licenses', 'Unused License Report', 'snapshot', [
    ...identity, ...organization, ...seatCounts,
    ['monthlyUnusedCost', 'Estimated monthly unused cost', 'money'], demo,
  ], 'unusedSeats', 'desc'),
  report('employee-allocations', 'Employee-wise License Allocation Report', 'assignments', [
    ['employeeId', 'Employee ID', 'integer'], ['employeeName', 'Employee'], ...identity,
    ['licenseTypeName', 'License type'], ...organization, ['seatNumber', 'Seat', 'integer'],
    ['allocationStatus', 'Allocation status'], ['effectiveDate', 'Effective date', 'date'],
    ['allocatedDate', 'Allocation date', 'date'], ['expiryDate', 'Expiry date', 'date'],
    ['revokedDate', 'Revocation date', 'date'], ['pendingDeallocation', 'Pending deallocation', 'boolean'], demo,
  ], 'employeeName'),
  report('license-movements', 'License Movement History Report', 'events', [
    ['occurredAt', 'Event time (UTC)', 'datetime'], ['eventType', 'Event'], ['employeeName', 'Employee'],
    ...identity, ...organization, ['seatNumber', 'Seat', 'integer'], ['previousStatus', 'Previous status'],
    ['newStatus', 'New status'], ['relatedAllocationId', 'Related allocation', 'integer'], demo,
  ], 'occurredAt', 'desc'),
  report('department-expenditure', 'Department-wise Expenditure', 'periods', [
    ...organization, ...monthlyExpenditure,
  ], 'amount', 'desc'),
  report('division-expenditure', 'Division-wise Expenditure', 'periods', [
    ...organization.slice(0, 2), ['departmentCount', 'Department count', 'integer'], ...monthlyExpenditure,
  ], 'amount', 'desc'),
  report('buh-expenditure', 'BUH-wise Expenditure', 'periods', [
    organization[0], ['divisionCount', 'Division count', 'integer'], ['departmentCount', 'Department count', 'integer'],
    ...monthlyExpenditure,
  ], 'amount', 'desc'),
  ...[
    ['vendor-expenditure', 'Vendor-wise Expenditure', 'vendorName', 'Vendor'],
    ['category-expenditure', 'Product Category-wise Expenditure', 'categoryName', 'Product category'],
    ['monthly-cost-trends', 'Monthly Subscription Cost Trends', 'month', 'Month'],
  ].map(([type, label, key, group]) => report(type, label, 'periods', [
    [key, group, key === 'month' ? 'month' : 'text'], ['currency', 'Currency'], ['amount', 'Approved expenditure', 'money'],
  ], key === 'month' ? 'month' : 'amount', key === 'month' ? 'asc' : 'desc')),
  report('subscription-master', 'Subscription Master Report', 'starts', [
    ['subscriptionName', 'Subscription'], ['vendorName', 'Vendor'], ['productName', 'Product'], ['planName', 'Plan'],
    ['startDate', 'Start date', 'date'], ['renewalDate', 'Renewal date', 'date'], ['billingCycle', 'Billing cycle'],
    ['purchasedSeats', 'Purchased seats', 'integer'], ['allocatedSeats', 'Allocated seats', 'integer'],
    ['pendingSeats', 'Pending reservations', 'integer'], ['availableSeats', 'Available seats', 'integer'],
    ['subscriptionStatus', 'Subscription status'], demo,
  ], 'subscriptionName', 'asc', 'subscriptions'),
  report('subscription-change-history', 'Subscription Change History Report', 'events', [
    ['subscriptionName', 'Subscription'], ['vendorName', 'Vendor'], ['productName', 'Product'],
    ['changeType', 'Change type'], ['previousPrice', 'Previous price', 'money', 'previousCurrency'], ['revisedPrice', 'Revised price', 'money'],
    ['previousQuantity', 'Previous quantity', 'integer'], ['revisedQuantity', 'Revised quantity', 'integer'],
    ['previousPlan', 'Previous plan'], ['revisedPlan', 'Revised plan'], ['contractChanges', 'Contract changes'],
    ['effectiveFrom', 'Effective date', 'date'], ['changedBy', 'Changed by'], ['reason', 'Reason'],
    ['previousCurrency', 'Previous currency'], ['currency', 'Currency'], demo,
  ], 'effectiveFrom', 'desc', 'subscriptions'),
  report('renewal-report', 'Renewal Report', 'renewals', [
    ['subscriptionName', 'Subscription'], ['vendorName', 'Vendor'], ['productName', 'Product'], ['planName', 'Current plan'],
    ['renewalDate', 'Renewal date', 'date'], ['endDate', 'Term expiry date', 'date'],
    ['previousCost', 'Previous recorded cost', 'money'], ['expectedRenewalCost', 'Expected renewal cost', 'money', 'renewalCurrency'],
    ['purchasedSeats', 'Current purchased seats', 'integer'], ['renewalOwnerName', 'Renewal owner'], ['renewalStatus', 'Renewal status'],
    ['subscriptionStatus', 'Subscription status'], ['autoRenewal', 'Auto-renewal', 'boolean'], demo,
  ], 'renewalDate', 'asc', 'renewals'),
];

const reportTypes = new Map(reports.map(item => [item.type, item]));

function getReportDefinition(type) {
  const definition = reportTypes.get(type);
  if (!definition) throw new AuthError(404, 'REPORT_NOT_FOUND', 'The report could not be found.');
  return definition;
}

function publicReportDefinition({ type, label, dateMode, columns, defaultSort, direction }) {
  return { type, label, dateMode, columns, defaultSort, direction };
}

module.exports = { getReportDefinition, publicReportDefinition, reports, renewalStatuses, statuses };
