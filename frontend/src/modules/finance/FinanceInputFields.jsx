const exchangeRatePattern = /^\d{1,12}(?:\.\d{1,12})?$/u;
const zeroAmount = /^0+(?:\.0+)?$/u;

export function readExchangeTerms(value, currency) {
    const exchangeCurrency = value('exchangeCurrency').toUpperCase();
    const exchangeRate = value('exchangeRate');
    if (!exchangeCurrency && !exchangeRate) return {};
    if (!/^[A-Z]{3}$/u.test(exchangeCurrency) || exchangeCurrency === currency
        || !exchangeRatePattern.test(exchangeRate) || zeroAmount.test(exchangeRate)) {
        throw new Error('Enter a different exchange currency and a positive recorded rate with up to 12 decimal places.');
    }
    return { exchangeCurrency, exchangeRate };
}

export function BillingMonthsField({ savedMonths }) {
    return <label>Billing duration in months
        <input type="number" name="billingMonths" inputMode="numeric" min="13" max="65535" step="1"
            defaultValue={savedMonths ?? ''} required/>
    </label>;
}

export function ExchangeTermsFields({ currency, period, draft }) {
    return <details className="financial-input-options">
        <summary>Recorded exchange rate (optional)</summary>
        {period?.exchangeRate && period.exchangeCurrency && <p>
            The previous period records 1 {currency} = {period.exchangeRate} {period.exchangeCurrency}. Enter the confirmed rate for the new period.
        </p>}
        <p>Enter the amount of exchange currency for one unit of {currency || 'the purchase currency'}.</p>
        <label>Exchange currency
            <input name="exchangeCurrency" autoCapitalize="characters" maxLength={3} pattern={draft ? undefined : '[A-Za-z]{3}'} defaultValue={draft?.exchangeCurrency ?? ''}/>
        </label>
        <label>Exchange rate
            <input name="exchangeRate" inputMode="decimal" maxLength={25} defaultValue={draft?.exchangeRate ?? ''}/>
        </label>
    </details>;
}
