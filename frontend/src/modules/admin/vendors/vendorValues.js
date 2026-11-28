const moneyFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const vendorText = value => value == null || value === '' ? 'Not provided' : value;

export const statusLabel = status =>
    status ? status[0].toUpperCase() + status.slice(1).replaceAll('_', ' ') : 'Not provided';

export function preferredContact(contacts = []) {
    return contacts.find(contact => contact.status === 'active') ?? contacts[0] ?? null;
}

export const amountText = (currency, amount) => currency + ' ' + moneyFormat.format(amount);

export function monthlyCostText(monthlyCost) {
    return monthlyCost?.length
        ? monthlyCost.map(({ currency, amount }) => amountText(currency, amount)).join(' / ')
        : 'Not provided';
}
