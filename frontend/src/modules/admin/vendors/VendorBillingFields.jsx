import { useId } from 'react';
import { SearchableSelect } from '../../../components/common/SearchableSelect.jsx';
import { amountText } from './vendorValues.js';

const cycles = {
    monthly: { label: 'Monthly', months: 1n },
    every_two_months: { label: 'Every 2 Months', months: 2n },
    quarterly: { label: 'Quarterly', months: 3n },
    half_yearly: { label: 'Half-Yearly', months: 6n },
    yearly: { label: 'Yearly', months: 12n },
};
const primaryCurrencies = [
    { id: 'INR', name: 'INR – Indian Rupee (₹)', symbol: '₹' },
    { id: 'USD', name: 'USD – US Dollar ($)', symbol: '$' },
];
const otherCurrencies = [
    { id: 'GBP', name: 'GBP – British Pound (£)', symbol: '£' },
    { id: 'EUR', name: 'EUR – Euro (€)', symbol: '€' },
    { id: 'AED', name: 'AED – UAE Dirham' },
    { id: 'AUD', name: 'AUD – Australian Dollar' },
    { id: 'CAD', name: 'CAD – Canadian Dollar' },
    { id: 'SGD', name: 'SGD – Singapore Dollar' },
    { id: 'JPY', name: 'JPY – Japanese Yen' },
];
const amountPattern = '[0-9]{1,12}(\\.[0-9]{1,2})?';
const validAmount = new RegExp('^' + amountPattern + '$', 'u');

export const vendorBillingCycleLabel = cycle => cycles[cycle]?.label;

async function loadCurrencies(_signal, { q }) {
    const term = q.toLowerCase();
    return { items: otherCurrencies.filter(currency => currency.name.toLowerCase().includes(term)) };
}

export function initialBillingFields(saved) {
    const code = saved?.currency ?? '';
    const other = code && !primaryCurrencies.some(currency => currency.id === code);
    return {
        enabled: Boolean(saved), billingCycle: saved?.billingCycle ?? '',
        currency: other ? 'other' : code, otherCurrency: other ? code : '', amount: saved?.amount ?? '',
    };
}

export function vendorBillingDetails(fields, saved) {
    if (!fields.enabled) return saved ? null : undefined;
    const { billingCycle, amount } = fields;
    const currency = fields.currency === 'other' ? fields.otherCurrency : fields.currency;
    if (saved?.billingCycle === billingCycle && saved.currency === currency && Number(saved.amount) === Number(amount)) return undefined;
    return { billingCycle, currency, amount };
}

function costPreview(cycle, amount) {
    const months = cycles[cycle]?.months;
    if (!months || !validAmount.test(amount)) return null;
    const [whole, fractional = ''] = amount.split('.');
    const cents = BigInt(whole + fractional.padEnd(2, '0'));
    const monthly = (cents + months / 2n) / months;
    const decimal = value => (value / 100n) + '.' + String(value % 100n).padStart(2, '0');
    return { monthly: decimal(monthly), annual: decimal(monthly * 12n) };
}

export function VendorBillingFields({ fields, onChange, disabled }) {
    const amountId = useId();
    const other = fields.currency === 'other';
    const selected = other
        ? otherCurrencies.find(currency => currency.id === fields.otherCurrency)
        : primaryCurrencies.find(currency => currency.id === fields.currency);
    const preview = selected && costPreview(fields.billingCycle, fields.amount);
    const update = ({ target }) => onChange({ [target.name]: target.value });
    return <fieldset className="vendor-billing-fields vendor-editor-wide">
        <label className="vendor-billing-toggle vendor-editor-wide">
            <input type="checkbox" checked={fields.enabled} onChange={event => onChange({ enabled: event.target.checked })}/>
            Add Billing Details
        </label>
        {fields.enabled && <>
            <label>Billing Cycle
                <select name="billingCycle" value={fields.billingCycle} onChange={update} required>
                    <option value="">Select a billing cycle</option>
                    {Object.entries(cycles).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
                </select>
            </label>
            <label>Currency
                <select name="currency" value={fields.currency} onChange={update} required>
                    <option value="">Select a currency</option>
                    {primaryCurrencies.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                    <option value="other">Other</option>
                </select>
            </label>
            {other && <SearchableSelect label="Other Currency" placeholder="Search currencies" load={loadCurrencies}
                selected={selected} onChange={currency => onChange({ otherCurrency: currency.id })} disabled={disabled} required/>}
            <div className="vendor-billing-amount-field">
                <label htmlFor={amountId}>Amount</label>
                <span className="vendor-billing-amount" data-currency={selected?.id}>
                    {selected && <span aria-hidden="true">{selected.symbol ?? selected.id}</span>}
                    <input id={amountId} name="amount" value={fields.amount} onChange={update} required inputMode="decimal"
                        maxLength={15} pattern={amountPattern}/>
                </span>
            </div>
            <dl className="vendor-billing-preview vendor-editor-wide" aria-live="polite">
                <div><dt>Monthly Equivalent Cost</dt><dd>{preview ? amountText(selected.id, preview.monthly) : '—'}</dd></div>
                <div><dt>Annual Equivalent Cost</dt><dd>{preview ? amountText(selected.id, preview.annual) : '—'}</dd></div>
            </dl>
        </>}
    </fieldset>;
}
