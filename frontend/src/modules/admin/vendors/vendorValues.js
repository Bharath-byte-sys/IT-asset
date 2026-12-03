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

// Confirmed monthly cost comes only from verified financial periods; a vendor whose subscriptions are all Drafts has none yet.
export function monthlyCostState(vendor) {
    if (vendor.monthlyCost?.length) return { text: monthlyCostText(vendor.monthlyCost) };
    if (vendor.subscriptionCount > 0 && vendor.draftSubscriptionCount === vendor.subscriptionCount) {
        return { text: '—', note: notActivatedNote };
    }
    return { text: 'Not provided' };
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
