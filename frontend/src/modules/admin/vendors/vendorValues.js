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
    // No subscriptions, or only archived/cancelled ones with no open reason: nothing is billed this month.
    if (!vendor.subscriptionCount) return { text: amountText('INR', 0), note: 'No subscriptions' };
    if (!drafts && !samples) return { text: amountText('INR', 0), note: 'No active subscriptions' };
    if (drafts === vendor.subscriptionCount) notes.push(notActivatedNote);
    else {
        if (drafts) notes.push(plural(drafts, 'subscription') + ' not activated');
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

// Keep official, DEMO and estimated amounts separate; currencies stay grouped within each source.
export function monthlyCostState(vendor) {
    const verified = vendor.verifiedMonthlyCost ?? vendor.monthlyCost ?? [];
    const demo = vendor.demoMonthlyCost ?? [];
    const estimate = vendor.sourceMonthlyEstimate ?? [];
    const direct = vendor.directMonthlyCost;
    if (!verified.length && !demo.length && !estimate.length && !direct) return verifiedCostState(vendor);
    const costGroups = [];
    if (verified.length) costGroups.push({ key: 'official', text: monthlyCostText(verified) });
    if (direct) costGroups.push({
        badge: 'Direct billing', text: amountText(direct.currency, direct.amount),
        note: vendor.directBillingExcluded ? (vendor.status === 'inactive'
            ? 'The vendor is inactive.'
            : 'Subscription expenses take precedence in dashboard totals.') : undefined,
    });
    if (demo.length) costGroups.push({ key: 'demo', text: monthlyCostText(demo) });
    if (estimate.length) {
        const estimateState = sourceEstimateState(vendor);
        const count = vendor.sourceEstimateSubscriptionCount ?? 0;
        const missing = vendor.costUnavailableSubscriptionIds ?? [];
        const note = [
            (verified.length || demo.length ? 'Estimate from the unverified price saved on ' : 'From the unverified price saved on ')
                + plural(count, 'Draft subscription')
                + '; it becomes the confirmed cost once the purchase is approved and activated',
            missing.length ? 'No price saved for subscription ' + missing.map(id => '#' + id).join(', ') : '',
        ].filter(Boolean).join('. ');
        costGroups.push({
            badge: estimatedBadge, text: estimateState.text, note,
            reasons: (vendor.verifiedCostReasons ?? []).map(reason => reason.message).filter(Boolean),
            reasonsLabel: 'Why this is still an estimate',
        });
    }
    return {
        text: costGroups.map(({ badge, text }) => (badge ? badge + ': ' : '') + text).join('; '),
        costGroups,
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
