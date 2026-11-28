export function licensePercentageLabel(value, purchasedQuantity) {
    if (Number.isFinite(value)) return value.toFixed(2) + '%';
    return purchasedQuantity === 0 ? 'N/A' : null;
}
