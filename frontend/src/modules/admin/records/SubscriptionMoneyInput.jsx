import { useId, useState } from 'react';
import { formatSubscriptionMoney } from './subscriptionPresentation.js';

export const subscriptionAmountInputPattern = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/u;

export function SubscriptionMoneyInput({ label, currency, billingCycle, billingMonths, value, onValueChange, ...props }) {
    const [entered, setEntered] = useState(() => String(props.defaultValue ?? ''));
    const description = useId();
    const amount = (value ?? entered).trim();
    const formatted = subscriptionAmountInputPattern.test(amount) ? formatSubscriptionMoney(currency, amount, billingCycle, billingMonths) : null;
    return <div>
        <label>{label}
            <input {...props} inputMode="decimal" maxLength={15} value={value}
                onChange={event => (onValueChange ?? setEntered)(event.target.value)}
                aria-describedby={formatted ? description : undefined}/>
        </label>
        {formatted && <small id={description}>{formatted}</small>}
    </div>;
}
