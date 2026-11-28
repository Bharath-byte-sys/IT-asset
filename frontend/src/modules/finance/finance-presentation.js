const groups = new Intl.NumberFormat('en-IN');
const decimalPattern = /^(-?)(\d+)(?:\.(\d+))?$/u;

export function formatFinanceAmount(amount) {
    if (amount == null) return null;
    const match = decimalPattern.exec(String(amount));
    if (!match) return null;
    const [, sign, whole, fraction = ''] = match;
    return sign + groups.format(BigInt(whole)) + '.' + fraction.padEnd(2, '0');
}

export function formatFinanceMoney(currency, amount) {
    const formatted = formatFinanceAmount(amount);
    return currency && formatted != null ? currency + ' ' + formatted : null;
}
