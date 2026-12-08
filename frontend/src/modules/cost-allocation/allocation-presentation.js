export const allocationMethods = {
    dedicated: 'Dedicated subscription',
    seat_based: 'Shared per-seat',
    equal: 'Fixed shared equal',
    license_based: 'Fixed shared license-based',
    percentage: 'Fixed shared percentage',
    manual: 'Fixed shared manual',
};

export const targetMethods = new Set(['equal', 'license_based', 'percentage', 'manual']);

export function subscriptionLabel(subscription) {
    return subscription.subscriptionName || subscription.subscriptionReferenceId || 'Subscription #' + subscription.id;
}

// Option labels that stay distinguishable when several subscriptions share a name: add the vendor,
// then the reference or record number, only where the plain name repeats.
export function distinctSubscriptionLabels(subscriptions, label = subscriptionLabel) {
    const count = (keyOf) => subscriptions.reduce((map, item) => map.set(keyOf(item), (map.get(keyOf(item)) ?? 0) + 1), new Map());
    const byName = count(item => label(item));
    const withVendor = item => label(item) + (byName.get(label(item)) > 1 && item.vendorName ? ' · ' + item.vendorName : '');
    const byVendor = count(withVendor);
    return new Map(subscriptions.map(item => {
        const text = withVendor(item);
        if (byVendor.get(text) < 2) return [String(item.id), text];
        const reference = item.subscriptionReferenceId && item.subscriptionReferenceId !== item.subscriptionName
            ? item.subscriptionReferenceId : '#' + item.id;
        return [String(item.id), text + ' · ' + reference];
    }));
}

// Why a subscription cannot take an allocation rule yet (no method applies).
export function setupGap(subscription) {
    return availableMethods(subscription).length ? null : 'set pricing model or owning department';
}

export function departmentLabel(department) {
    return [department.departmentName, department.divisionName, department.buhName].filter(Boolean).join(' / ');
}

export function availableMethods(subscription) {
    const { departmentId, pricingModel, seatlessPurchase } = subscription;
    const choices = departmentId != null ? ['dedicated'] : [];
    if (seatlessPurchase) return [...choices, 'equal', 'percentage', ...(pricingModel === 'fixed' ? ['manual'] : [])];
    if (pricingModel === 'per_seat') return [...choices, 'seat_based'];
    if (pricingModel === 'fixed') return [...choices, ...targetMethods];
    return choices;
}
