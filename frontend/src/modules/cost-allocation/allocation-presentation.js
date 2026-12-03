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

export function departmentLabel(department) {
    return [department.departmentName, department.divisionName, department.buhName].filter(Boolean).join(' / ');
}

export function availableMethods(subscription) {
    const { departmentId, pricingModel, seatlessPurchase } = subscription;
    return Object.keys(allocationMethods).filter(method => {
        if (method === 'dedicated') return departmentId != null;
        if (seatlessPurchase) return method === 'equal' || method === 'percentage' || (method === 'manual' && pricingModel === 'fixed');
        if (!pricingModel) return false;
        if (method === 'seat_based') return pricingModel !== 'fixed';
        return pricingModel !== 'per_seat';
    });
}
