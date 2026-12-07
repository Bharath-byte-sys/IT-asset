import { formatBuhLabel } from '../organization/organizationPages.js';
const decimal = /^-?\d+(?:\.\d+)?$/u;
const fractionDigits = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
const inrFormat = new Intl.NumberFormat('en-IN', { ...fractionDigits, style: 'currency', currency: 'INR' });
const usdFormat = new Intl.NumberFormat('en-US', { ...fractionDigits, style: 'currency', currency: 'USD' });
const amountFormat = new Intl.NumberFormat('en-US', fractionDigits);

export const subscriptionCycles = [
    ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['half_yearly', 'Half yearly'],
    ['yearly', 'Yearly'], ['two_year', 'Two year'], ['three_year', 'Three year'],
    ['other_multi_year', 'Other multi-year'], ['one_time', 'One time'],
];

const cycleLabels = new Map([
    ...subscriptionCycles,
    ['half_yearly', 'Half-yearly'], ['two_year', '2 years'], ['three_year', '3 years'], ['one_time', 'One-time'],
]);
export const subscriptionBillingOptions = [...cycleLabels];
const cycleAliases = new Map([
    ['annual', 'yearly'], ['annually', 'yearly'], ['halfyearly', 'half_yearly'],
    ['2year', 'two_year'], ['2_year', 'two_year'], ['2_years', 'two_year'],
    ['3year', 'three_year'], ['3_year', 'three_year'], ['3_years', 'three_year'],
]);
const periodLabels = new Map([
    ['monthly', 'month'], ['quarterly', 'quarter'], ['half_yearly', '6 months'],
    ['yearly', 'year'], ['two_year', '2 years'], ['three_year', '3 years'],
]);

function cycleKey(cycle) {
    const key = typeof cycle === 'string' ? cycle.trim().toLowerCase().replace(/[\s-]+/gu, '_') : null;
    return cycleAliases.get(key) ?? key;
}

export function subscriptionBillingLabel(cycle) {
    const label = typeof cycle === 'string' ? cycle.trim() : null;
    return cycleLabels.get(cycleKey(label)) ?? (label || null);
}

export function productBillingCycle(product) {
    const cycle = cycleKey(product?.defaultBillingType);
    return cycleLabels.has(cycle) ? cycle : '';
}

export function formatSubscriptionMoney(currency, amount, billingCycle, billingMonths) {
    const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
    const value = typeof amount === 'number' || typeof amount === 'string' ? String(amount).trim() : '';
    if (!/^[A-Z]{3}$/u.test(code) || !decimal.test(value)) return null;

    const formatted = code === 'INR' ? inrFormat.format(value)
        : code === 'USD' ? usdFormat.format(value) : code + ' ' + amountFormat.format(value);
    const cycle = cycleKey(billingCycle);
    if (cycle === 'one_time') return formatted + ' \u00b7 One-time';

    const months = Number(billingMonths);
    const custom = cycle === 'other_multi_year' && Number.isInteger(months) && months > 12
        ? (months % 12 === 0 ? months / 12 + ' years' : months + ' months') : null;
    const period = periodLabels.get(cycle) ?? custom;
    return period ? formatted + ' / ' + period : formatted;
}

export const statusLabel = status => status ? status[0].toUpperCase() + status.slice(1).replaceAll('_', ' ') : '';
export const displayedValue = value => value === 0 ? '0' : value || '\u2014';

export function costCenterLabel({ id, costCenterName, costCenterCode, status, archived }) {
    const name = costCenterName || 'Cost Center #' + id;
    const state = archived ? 'archived' : status?.toLowerCase();
    return (costCenterCode ? costCenterCode + ' \u2014 ' + name : name)
        + (['archived', 'inactive'].includes(state) ? ' (' + statusLabel(state) + ')' : '');
}

function subscriptionCost({ cost, sourceCost, billingCycle, sourceEntries = [] }) {
    const total = formatSubscriptionMoney(cost?.currency, cost?.totalAmount,
        billingCycle, cost?.billingMonths);
    const monthly = formatSubscriptionMoney(cost?.currency, cost?.monthlyEquivalent, 'monthly');
    if (total) return monthly && monthly !== total ? total + ' (' + monthly + ' equivalent)' : total;
    if (monthly) return monthly + ' (monthly equivalent)';

    const primary = formatSubscriptionMoney(sourceCost?.currency, sourceCost?.monthlyAmount, 'monthly');
    if (primary) {
        const qualifier = billingCycle && cycleKey(billingCycle) !== 'monthly' ? ' (monthly equivalent)' : '';
        const equivalent = formatSubscriptionMoney(sourceCost.equivalentCurrency, sourceCost.equivalentAmount, 'monthly');
        return primary + qualifier + (equivalent ? ' (' + equivalent + ' equivalent)' : '') + ' \u00b7 Unverified source';
    }
    const hasSourceAmount = sourceEntries.some(entry =>
        [entry.twoYear, entry.threeYear, entry.yearlyInrAmount, entry.monthlyInrAmount, entry.yearlyUsdAmount, entry.monthlyUsdAmount]
            .some(amount => amount != null && amount !== ''));
    return hasSourceAmount ? 'See source entries' : 'Not available';
}

export const sampleCostNote = 'Sample data, excluded from official reporting';
export const unverifiedEstimateNote = 'Unverified estimate, not used in official reporting';

// Verified Monthly Cost: the posted financial history's monthly equivalent only.
export function verifiedMonthlyCostText(item) {
    const cost = item?.verifiedMonthlyCost;
    const text = cost && formatSubscriptionMoney(cost.currency, cost.amount, 'monthly');
    if (!text) return 'Not available';
    return item.costStatus === 'sample' ? text + ' \u00b7 ' + sampleCostNote : text;
}

// Source Monthly Estimate: the saved workbook or entered amount of a subscription that is not yet activated.
export function sourceMonthlyEstimateText(item) {
    const estimate = item?.sourceMonthlyEstimate;
    const primary = estimate && formatSubscriptionMoney(estimate.currency, estimate.amount, 'monthly');
    if (primary) {
        const equivalent = formatSubscriptionMoney(estimate.equivalentCurrency, estimate.equivalentAmount, 'monthly');
        return primary + (equivalent ? ' (' + equivalent + ' equivalent)' : '') + ' \u00b7 ' + unverifiedEstimateNote;
    }
    return item?.verifiedMonthlyCost ? 'Not used: a verified cost is recorded' : 'Not available';
}

function sharedValues(item) {
    const hasDivisionOrDepartment = item.divisionId != null || item.departmentId != null;
    const buh = item.buhId != null ? (item.buhHeadName || item.buhCode
        ? formatBuhLabel({ code: item.buhCode, headName: item.buhHeadName, id: item.buhId }) : 'Head unavailable')
        : hasDivisionOrDepartment ? 'Pending ownership' : item.scopeType === 'organization' ? 'Organization-wide' : 'Not scoped';
    const cost = subscriptionCost(item);
    return [
        subscriptionBillingLabel(item.billingCycle) ?? '\u2014', buh,
        item.divisionName ?? 'Not scoped', item.departmentName ?? 'Not scoped',
        item.expenseClassification ?? 'Not provided', item.isDemoLicense ? cost + ' \u00b7 DEMO / NOT REAL PROCUREMENT'
            : item.costStatus === 'sample' && item.cost ? cost + ' \u00b7 Sample data' : cost,
        item.renewalDate ?? 'Not set',
    ];
}

export function subscriptionValues(item) {
    const saved = value => typeof value === 'string' ? value.trim() || 'Not set' : value ?? 'Not set';
    return [saved(item.id), item.subscriptionName, item.vendorName, item.productName, ...sharedValues(item),
        ...[item.planName, item.ownerName, item.purchasedSeats, item.allocatedSeats, item.availableSeats].map(saved)];
}

export function monthlyEquivalentCostText(item) {
    const { verifiedMonthlyCost, sourceMonthlyEstimate } = item;
    const monthly = verifiedMonthlyCost ?? sourceMonthlyEstimate;
    const amount = formatSubscriptionMoney(monthly?.currency, monthly?.amount, 'monthly');
    if (!amount || cycleKey(item.billingCycle) === 'one_time') return 'Not set';
    if (item.costStatus === 'sample' || item.isDemoLicense || item.isDemo) return amount + ' \u00b7 Sample';
    if (verifiedMonthlyCost) return amount;
    return amount + (sourceMonthlyEstimate.verified ? ' \u00b7 Planning estimate' : ' \u00b7 Unverified estimate');
}

export function domainValues(item) {
    const [, buh, division, , financeTerms] = sharedValues(item);
    return [
        String(item.domainId ?? item.id), item.domainName ?? item.subscriptionName, item.vendorName,
        subscriptionBillingLabel(item.billingCycle) ?? 'Not set', buh, division, item.departmentName ?? 'Not set',
        financeTerms, monthlyEquivalentCostText(item), item.renewalDate ?? 'Not set',
    ];
}
