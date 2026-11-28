import { formatFinanceMoney } from '../../finance/finance-presentation.js';

const amountFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const subscriptionCycles = [
    ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['half_yearly', 'Half yearly'],
    ['yearly', 'Yearly'], ['two_year', 'Two year'], ['three_year', 'Three year'],
    ['other_multi_year', 'Other multi-year'], ['one_time', 'One time'],
];

export function productBillingCycle(product) {
    const value = product?.defaultBillingType?.trim().toLowerCase().replace(/[ -]+/gu, '_');
    const cycle = value === 'annual' || value === 'annually' ? 'yearly' : value;
    return subscriptionCycles.some(([supported]) => supported === cycle) ? cycle : '';
}

export const statusLabel = status => status ? status[0].toUpperCase() + status.slice(1).replaceAll('_', ' ') : '';
export const displayedValue = value => value === 0 ? '0' : value || '\u2014';

export function costCenterLabel({ id, costCenterName, costCenterCode, status }) {
    const name = costCenterName || 'Cost Center #' + id;
    return (costCenterCode ? costCenterCode + ' \u2014 ' + name : name)
        + (status?.toLowerCase() === 'inactive' ? ' (Inactive)' : '');
}

function subscriptionCost(cost, sourceCost, billingCycle, sourceEntries = []) {
    if (!cost) {
        if (!sourceCost) {
            const hasEntryAmount = sourceEntries.some(entry =>
                [entry.yearlyInrAmount, entry.monthlyInrAmount, entry.yearlyUsdAmount, entry.monthlyUsdAmount]
                    .some(amount => amount != null && amount !== ''));
            return hasEntryAmount ? 'See source entries' : 'Not available';
        }
        const { currency, monthlyAmount, equivalentCurrency, equivalentAmount } = sourceCost;
        const period = billingCycle && billingCycle !== 'monthly' ? ' monthly equivalent' : ' per month';
        const primary = currency + ' ' + amountFormat.format(monthlyAmount) + period;
        const equivalent = equivalentCurrency && equivalentAmount != null
            ? ' (' + equivalentCurrency + ' ' + amountFormat.format(equivalentAmount) + ' equivalent)' : '';
        return primary + equivalent + ' \u00b7 Unverified source';
    }
    const total = formatFinanceMoney(cost.currency, cost.totalAmount) ?? 'Not available';
    const monthly = formatFinanceMoney(cost.currency, cost.monthlyEquivalent);
    return monthly && monthly !== total ? total + ' (' + monthly + ' monthly equivalent)' : total;
}

function sharedValues(item) {
    const hasDivisionOrDepartment = item.divisionId != null || item.departmentId != null;
    const buh = item.buhId != null ? [item.buhHeadName, item.buhCode].filter(Boolean).join(' \u2014 ') || 'Head unavailable'
        : hasDivisionOrDepartment ? 'Pending ownership' : item.scopeType === 'organization' ? 'Organization-wide' : 'Not scoped';
    const cost = subscriptionCost(item.cost, item.sourceCost, item.billingCycle, item.sourceEntries);
    return [
        statusLabel(item.billingCycle) || 'Not available', buh,
        item.divisionName ?? 'Not scoped', item.departmentName ?? 'Not scoped',
        item.expenseClassification ?? 'Not provided', item.isDemoLicense ? cost + ' \u00b7 DEMO / NOT REAL PROCUREMENT' : cost,
        item.renewalDate ?? 'Not set',
    ];
}

export function subscriptionValues(item) {
    return [String(item.id), item.subscriptionName, item.vendorName, item.productName, ...sharedValues(item),
        item.planName, item.ownerName, item.purchasedSeats, item.allocatedSeats, item.availableSeats];
}

export function domainValues(item) {
    return [String(item.domainId ?? item.id), item.domainName ?? item.subscriptionName, item.vendorName, ...sharedValues(item)];
}
