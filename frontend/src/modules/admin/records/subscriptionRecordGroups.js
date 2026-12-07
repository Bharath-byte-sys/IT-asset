import { formatSubscriptionMoney } from './subscriptionPresentation.js';

export function groupSubscriptionRecords(records) {
    const groups = new Map();
    for (const record of records) {
        const { subscriptionName, vendorId, productId, sourceEntries, importedPurchase } = record.item;
        const name = subscriptionName?.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
        const key = name && vendorId != null && productId != null && !sourceEntries?.length && !importedPurchase
            ? JSON.stringify([name, String(vendorId), String(productId)]) : 'record:' + record.id;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(record);
    }
    return groups;
}

function primaryAmount(item) {
    const { billingCycle, verifiedMonthlyCost, cost, sourceMonthlyEstimate, sourceCost } = item;
    if (billingCycle === 'one_time') return { currency: cost?.currency, amount: cost?.totalAmount, cycle: 'one_time' };
    if (verifiedMonthlyCost) return { ...verifiedMonthlyCost, cycle: 'monthly' };
    if (cost?.monthlyEquivalent != null) return { currency: cost.currency, amount: cost.monthlyEquivalent, cycle: 'monthly' };
    const estimate = sourceMonthlyEstimate ?? { currency: sourceCost?.currency, amount: sourceCost?.monthlyAmount };
    return { ...estimate, cycle: 'monthly', estimated: true };
}

function toCents(value) {
    const parts = /^(-?)(\d+)(?:\.(\d{1,2}))?$/u.exec(String(value));
    return parts ? BigInt(parts[1] + parts[2] + (parts[3] ?? '').padEnd(2, '0')) : null;
}

function fromCents(amount) {
    const digits = String(amount < 0n ? -amount : amount).padStart(3, '0');
    return (amount < 0n ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
}

export function subscriptionGroupAmounts(records) {
    const totals = new Map();
    let missing = 0;
    for (const { item } of records) {
        const primary = primaryAmount(item);
        const cents = toCents(primary.amount);
        const currency = primary.currency?.trim().toUpperCase();
        if (cents == null || !/^[A-Z]{3}$/u.test(currency ?? '')) {
            missing++;
            continue;
        }
        const sample = item.costStatus === 'sample' || item.isDemoLicense === true || item.isDemo === true;
        const key = JSON.stringify([currency, primary.cycle, sample]);
        if (!totals.has(key)) totals.set(key, { currency, cycle: primary.cycle, sample, total: 0n, parts: [], estimated: false });
        const total = totals.get(key);
        total.total += cents;
        total.parts.push(primary.amount);
        total.estimated ||= primary.estimated === true;
    }

    const amounts = [...totals].map(([key, { currency, cycle, sample, total, parts, estimated }]) => ({
        key,
        sum: formatSubscriptionMoney(currency, fromCents(total), cycle),
        equation: parts.length === 2 ? parts.map(amount => formatSubscriptionMoney(currency, amount)).join(' + ') + ' = ' : '',
        note: [estimated && 'Includes unverified amounts', sample && 'Sample'].filter(Boolean).join(' \u00b7 '),
    }));
    return { amounts, missing };
}
