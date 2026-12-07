import { useId, useState } from 'react';
import { formatSubscriptionMoney } from './subscriptionPresentation.js';

export const subscriptionAmountInputPattern = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/u;

export function SubscriptionMoneyInput({ label, currency, billingCycle, billingMonths, value, onValueChange, error, ...props }) {
    const [entered, setEntered] = useState(() => String(props.defaultValue ?? ''));
    const description = useId();
    const errorId = description + '-error';
    const amount = (value ?? entered).trim();
    const formatted = subscriptionAmountInputPattern.test(amount) ? formatSubscriptionMoney(currency, amount, billingCycle, billingMonths) : null;
    return <div>
        <label>{label}
            <input {...props} inputMode="decimal" maxLength={15} value={value}
                onChange={event => (onValueChange ?? setEntered)(event.target.value)}
                aria-invalid={error ? true : props['aria-invalid']}
                aria-describedby={[props['aria-describedby'], formatted && description, error && errorId].filter(Boolean).join(' ') || undefined}/>
        </label>
        {formatted && <small id={description}>{formatted}</small>}
        {error && <p className="subscription-form-error" role="alert" id={errorId}>{error}</p>}
    </div>;
}
