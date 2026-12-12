import { formatFinanceMoney } from '../finance/finance-presentation.js';

export const renewalStatuses = {
    upcoming: 'Upcoming', review_required: 'Review Required', renewal_approved: 'Renewal Approved',
    renewed: 'Renewed', renewal_rejected: 'Renewal Rejected', cancelled: 'Cancelled', expired: 'Expired',
};

export const renewalFields = [
    ['Current Plan', item => item.planName],
    ['Renewal Date', item => item.renewalDate],
    ['Previous Cost', item => formatFinanceMoney(item.currency, item.previousCost)],
    ['Expected Renewal Cost', item => formatFinanceMoney(item.renewalCurrency, item.expectedRenewalCost)],
    ['Current Seats', item => item.purchasedSeats],
    ['Renewal Owner', item => item.renewalOwnerName],
    ['Renewal Status', item => renewalStatuses[item.renewalStatus]],
];

export function renewalApprovedTotal(item) {
    return formatFinanceMoney(item.renewalCurrency, item.expectedRenewalCost);
}

export const renewalValue = value => value == null || value === '' ? '\u2014' : value;
