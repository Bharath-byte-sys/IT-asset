const moneyFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const vendorCategories = [
    'Software & SaaS', 'Cloud & Hosting', 'Domain Registration', 'Telecommunications',
    'IT Hardware', 'IT Services', 'Other',
];

export const vendorText = value => value == null || value === '' ? 'Not provided' : value;

export const statusLabel = status =>
    status ? status[0].toUpperCase() + status.slice(1).replaceAll('_', ' ') : 'Not provided';

export function preferredContact(contacts = []) {
    return contacts.find(contact => contact.status === 'active') ?? contacts[0] ?? null;
}

const inrFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const amountText = (currency, amount) =>
    currency === 'INR' ? inrFormat.format(amount) : currency + ' ' + moneyFormat.format(amount);

export const notActivatedNote = 'Subscription not activated';
export const unavailableText = 'Not available';
export const unverifiedBadge = 'Unverified';

const plural = (count, noun) => count + ' ' + noun + (count === 1 ? '' : 's');

// Verified Monthly Cost comes only from posted financial periods of Active, non-sample subscriptions.
export function verifiedCostState(vendor) {
    const cost = vendor.verifiedMonthlyCost ?? vendor.monthlyCost;
    if (cost?.length) return { text: monthlyCostText(cost) };
    // The API names each exact reason and the affected subscriptions.
    const reasons = (vendor.verifiedCostReasons ?? []).map(reason => reason.message).filter(Boolean);
    if (reasons.length) return { text: unavailableText, note: reasons.join(' '), reasons };
    const drafts = vendor.draftSubscriptionCount ?? 0;
    const samples = vendor.sampleSubscriptionCount ?? 0;
    const notes = [];
    if (!vendor.subscriptionCount) notes.push('No subscriptions');
    else if (drafts === vendor.subscriptionCount) notes.push(notActivatedNote);
    else {
        if (drafts) notes.push(plural(drafts, 'subscription') + ' not activated');
        if (samples) notes.push(plural(samples, 'sample subscription') + ' excluded from official reporting');
        if (!drafts && !samples) notes.push('No verified financial history');
    }
    return { text: unavailableText, note: notes.join('. ') };
}

// Source Monthly Estimate: unverified workbook or entered amounts of subscriptions not yet activated.
export function sourceEstimateState(vendor) {
    const missing = vendor.costUnavailableSubscriptionIds ?? [];
    const missingNote = missing.length
        ? 'No usable amount for subscription ' + missing.map(id => '#' + id).join(', ') : '';
    if (vendor.sourceMonthlyEstimate?.length) {
        const count = vendor.sourceEstimateSubscriptionCount ?? 0;
        return {
            text: monthlyCostText(vendor.sourceMonthlyEstimate), badge: unverifiedBadge,
            note: ['Unverified estimate from ' + plural(count, 'subscription') + ', not used in official reporting', missingNote]
                .filter(Boolean).join('. '),
        };
    }
    return { text: unavailableText, note: missingNote };
}

export const estimatedBadge = 'Estimated';

// Monthly Cost: the posted cost of Active subscriptions plus, until they are activated, the prices saved on Drafts.
// Currencies stay separate; an amount that includes Draft prices carries the Estimated badge.
export function monthlyCostState(vendor) {
    const verified = vendor.verifiedMonthlyCost ?? vendor.monthlyCost ?? [];
    const estimate = vendor.sourceMonthlyEstimate ?? [];
    if (!estimate.length) return verifiedCostState(vendor);
    const totals = new Map();
    for (const { currency, amount } of [...verified, ...estimate]) {
        const [whole, fraction = ''] = String(amount).split('.');
        totals.set(currency, (totals.get(currency) ?? 0n) + BigInt(whole + fraction.padEnd(2, '0').slice(0, 2)));
    }
    const combined = [...totals.keys()].sort().map(currency => {
        const cents = String(totals.get(currency)).padStart(3, '0');
        return { currency, amount: cents.slice(0, -2) + '.' + cents.slice(-2) };
    });
    const count = vendor.sourceEstimateSubscriptionCount ?? 0;
    const missing = vendor.costUnavailableSubscriptionIds ?? [];
    return {
        text: monthlyCostText(combined), badge: estimatedBadge,
        note: [
            (verified.length ? 'Includes ' : 'From ') + 'the unverified price saved on ' + plural(count, 'Draft subscription')
                + '; it becomes the confirmed cost once the purchase is approved and activated',
            missing.length ? 'No price saved for subscription ' + missing.map(id => '#' + id).join(', ') : '',
        ].filter(Boolean).join('. '),
        reasons: (vendor.verifiedCostReasons ?? []).map(reason => reason.message).filter(Boolean),
        reasonsLabel: 'Why this is still an estimate',
    };
}

export function monthlyCostText(monthlyCost) {
    return monthlyCost?.length
        ? monthlyCost.map(({ currency, amount }) => amountText(currency, amount)).join(' / ')
        : 'Not provided';
}

export function suggestVendorCode(name, vendors) {
    if (!name.trim()) return '';
    const base = name.trim().normalize('NFC').toUpperCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '') || 'VENDOR';
    const normalize = code => code?.trim().normalize('NFC').toUpperCase();
    const used = new Set(vendors.map(({ vendorCode }) => normalize(vendorCode)));
    const candidate = suffix => base.slice(0, 50 - suffix.length).replace(/[\uD800-\uDBFF-]+$/u, '') + suffix;

    let code = candidate('');
    for (let next = 2; used.has(normalize(code)); next += 1) {
        code = candidate('-' + next);
    }
    return code;
}
