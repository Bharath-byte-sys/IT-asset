import { formatSubscriptionMoney } from '../records/subscriptionPresentation.js';

export const DEMO_RENEWAL_DAYS = 90;

const day = 86400000;
const demoLabel = ' \u00b7 DEMO';
const cycleMonths = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12, two_year: 24, three_year: 36 };
const tldPrices = [
    ['.com.au', 1899], ['.co.in', 699], ['.com', 1499], ['.net', 1299], ['.org', 1199], ['.ai', 7999],
    ['.app', 1599], ['.us', 999], ['.uk', 899], ['.in', 799],
];

export function simulateDomain(item, today) {
    if (item.status !== 'draft' || item.isDemo || item.isDemoLicense) return null;
    const id = Number(item.domainId ?? item.id) || 0;
    const months = cycleMonths[item.billingCycle];
    if (!months) return null;

    const daysLeft = 1 + ((id * 29) % Math.min(months * 28 - 3, 360));
    const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const renewalDate = new Date(start + daysLeft * day).toISOString().slice(0, 10);
    const source = item.sourceMonthlyEstimate;
    const sourceCost = formatSubscriptionMoney(source?.currency, source?.amount, 'monthly');
    const name = (item.domainName ?? item.subscriptionName ?? '').toLowerCase();
    const annual = tldPrices.find(([tld]) => name.endsWith(tld))?.[1] ?? 1199;
    const monthlyCost = sourceCost ?? formatSubscriptionMoney('INR', (annual / 12).toFixed(2), 'monthly');
    return { renewalDate: renewalDate + demoLabel, monthlyCost: monthlyCost + demoLabel, daysLeft };
}

export function countDemoRenewals(items, today) {
    return items.filter(item => {
        const daysLeft = simulateDomain(item, today)?.daysLeft;
        return daysLeft != null && daysLeft <= DEMO_RENEWAL_DAYS;
    }).length;
}
