import { useEffect, useId, useState } from 'react';
import { getFinancialDetails } from '../../api/financial.api.js';
import { formatSubscriptionMoney, subscriptionBillingLabel, subscriptionCycles } from '../admin/records/subscriptionPresentation.js';
import { formatFinanceMoney } from './finance-presentation.js';
import './financial-details.css';

const cycleNames = Object.fromEntries(subscriptionCycles);
const sharedDisplay = { money: formatFinanceMoney, missing: 'Unavailable', missingTotal: 'Amount unavailable',
    billingLabel: cycle => cycleNames[cycle] };
const subscriptionDisplay = { money: formatSubscriptionMoney, missing: '\u2014', missingTotal: '\u2014',
    billingLabel: subscriptionBillingLabel };
const periodCosts = [
    ['contractualRecurringCost', 'Contractual recurring cost'],
    ['monthlyEquivalentCost', 'Monthly equivalent cost', 'monthly'],
    ['annualizedRecurringCost', 'Annualized recurring cost', 'yearly'],
];
const perSeatCost = ['monthlyCostPerSeat', 'Monthly cost per purchased seat', 'monthly'];
const seatCosts = [
    perSeatCost,
    ['allocatedLicenseCost', 'Allocated license cost', 'monthly'],
    ['unusedLicenseCost', 'Unused license cost', 'monthly'],
];

function DetailList({ values }) {
    return <dl className="admin-records-details financial-details-values">
        {values.map(([label, value, alternate]) => <div key={label}>
            <dt>{label}</dt><dd>{value ?? 'Unavailable'}{alternate && <small>{alternate}</small>}</dd>
        </div>)}
    </dl>;
}

function PeriodCosts({ period, allowSeatCosts, display }) {
    const recurring = period.billingCycle !== 'one_time';
    const perSeat = recurring && period.pricingModel === 'per_seat' && period.quantity > 0;
    const fields = recurring ? [...periodCosts] : [['oneTimeAmount', 'Posted one-time amount']];
    if (perSeat && allowSeatCosts) fields.push(...seatCosts);
    else if (perSeat && period.monthlyCostPerSeat != null) fields.push(perSeatCost);
    return <DetailList values={fields.map(([field, label, cycle = period.billingCycle]) => [
        label,
        display.money(period.currency, period[field], cycle, period.billingMonths) ?? display.missing,
        display.money(period.converted?.currency, period.converted?.[field], cycle, period.billingMonths),
    ])}/>;
}

function PostedHistory({ history, currentId, onOpenPeriodDocuments, display }) {
    return <section aria-label="Subscription Financial History">
        <h3>Subscription Financial History</h3>
        {!history.length && <p>No posted financial periods.</p>}
        {history.map(period => <details className="financial-details-period" key={period.id}>
            <summary>
                <span>{period.effectiveFrom}{period.effectiveTo ? ' to ' + period.effectiveTo : ' onward'}</span>
                <span>{display.money(period.currency, period.totalAmount, period.billingCycle, period.billingMonths) ?? display.missingTotal}</span>
                {period.id === currentId && <span>Current</span>}
            </summary>
            <DetailList values={[
                ['Plan', period.planName],
                ['Billing cycle', display.billingLabel(period.billingCycle)],
                ['Pricing model', { per_seat: 'Per seat', fixed: 'Fixed price' }[period.pricingModel]],
                ...(period.billingMonths != null ? [['Billing months', period.billingMonths]] : []),
                ['Service start', period.serviceStart],
                ...(period.serviceEnd != null ? [['Service end', period.serviceEnd]] : []),
                ['Purchased quantity', period.quantity],
                ...(period.pricingModel === 'per_seat'
                    ? [['Unit price', display.money(period.currency, period.unitPrice, period.billingCycle, period.billingMonths) ?? display.missing]]
                    : period.pricingModel === 'fixed'
                        ? [['Fixed price', display.money(period.currency, period.fixedPrice, period.billingCycle, period.billingMonths) ?? display.missing]]
                        : [['Recorded unit price', display.money(period.currency, period.unitPrice, period.billingCycle, period.billingMonths) ?? display.missing]]),
                ['Discount', display.money(period.currency, period.discountAmount) ?? display.missing],
                ['Tax percentage', period.taxPercentage != null ? period.taxPercentage + '%' : null],
                ['Tax amount', display.money(period.currency, period.taxAmount) ?? display.missing],
                ...(period.purchaseOrderNumber ? [['Purchase order number', period.purchaseOrderNumber]] : []),
                ...(period.maximumAllowedUsers != null ? [['Maximum allowed users', period.maximumAllowedUsers]] : []),
                ['Posted total', display.money(period.currency, period.totalAmount, period.billingCycle, period.billingMonths) ?? display.missing],
                ...(period.exchangeRate && period.exchangeCurrency ? [['Recorded exchange rate',
                    '1 ' + period.currency + ' = ' + period.exchangeRate + ' ' + period.exchangeCurrency]] : []),
                ...(period.reason ? [['Change reason', period.reason]] : []),
            ]}/>
            <PeriodCosts period={period} allowSeatCosts={false} display={display}/>
            {onOpenPeriodDocuments && <button type="button" className="admin-records-button"
                onClick={() => onOpenPeriodDocuments(period.id)}>Price revision documents</button>}
        </details>)}
    </section>;
}

function RecognitionPreview({ subscriptionId, poolId, handleSessionError, display }) {
    const [month, setMonth] = useState('');
    const [request, setRequest] = useState(null);
    const [result, setResult] = useState(null);
    const current = result?.request === request ? result : null;

    useEffect(() => {
        if (!request) return;
        const controller = new AbortController();
        void getFinancialDetails({ subscriptionId, poolId, month: request.month, signal: controller.signal }).then(data => {
            if (!data.recognitionPreview || !Array.isArray(data.recognitionPreview.amounts)) {
                throw new Error('The API did not return a calendar-day preview.');
            }
            if (!controller.signal.aborted) setResult({ request, preview: data.recognitionPreview });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError?.(error)) setResult({ request, error });
        });
        return () => controller.abort();
    }, [handleSessionError, poolId, request, subscriptionId]);

    return <details className="financial-details-period">
        <summary>Calendar-day recognition preview</summary>
        <form className="subscription-form financial-preview-form" onSubmit={event => {
            event.preventDefault();
            if (month) setRequest({ month });
        }}>
            <p>Preview a hypothetical amount for the selected month. This preview is read-only.</p>
            <label>Recognition month
                <input type="month" value={month} min="1000-01" max="9999-12" required
                    onChange={event => { setMonth(event.target.value); setRequest(null); }}/>
            </label>
            <button type="submit" className="admin-records-button" disabled={!month || Boolean(request && !current)}>
                Preview calendar-day recognition
            </button>
        </form>
        {request && !current && <p role="status">Loading calendar-day preview&hellip;</p>}
        {current?.error && <p role="alert">{current.error.message || 'Could not load the calendar-day preview.'}</p>}
        {current?.preview && <div className="financial-preview-result" role="status">
            <p>{current.preview.month} &middot; {current.preview.calendarDays} calendar days</p>
            {current.preview.amounts.length > 0 ? <ul className="financial-details-invoices">
                {current.preview.amounts.map(({ currency, amount }) =>
                    <li key={currency}>{display.money(currency, amount) ?? display.missing}</li>)}
            </ul> : <p>No eligible amount is available for this month.</p>}
            {current.preview.unrecognizedPeriodCount > 0 &&
                <p>Omitted periods &middot; {current.preview.unrecognizedPeriodCount}</p>}
        </div>}
    </details>;
}

function LoadedFinancialDetails({ data, subscriptionId, poolId, handleSessionError, showHistory, showRecognitionPreview, onOpenPeriodDocuments, display }) {
    const { current, history, invoiceTotals, renewalForecast, seatUsage } = data;
    return <>
        {data.isDemo && <p className="financial-details-demo">Demo purchase</p>}
        {poolId != null && <p className="financial-details-note">Invoice, contract, and renewal figures cover the linked subscription. Seat costs use this pool's seats when confirmed pricing supports them.</p>}
        <DetailList values={[
            ['Actual invoice expenditure', invoiceTotals.length
                ? <ul className="financial-details-invoices">{invoiceTotals.map(invoice =>
                    <li key={invoice.currency}>{display.money(invoice.currency, invoice.amount) ?? display.missing}</li>
                )}</ul> : 'No invoices recorded'],
            ['Forecast renewal cost', renewalForecast
                ? (display.money(renewalForecast.currency, renewalForecast.amount) ?? display.missing) : 'No renewal forecast recorded',
                renewalForecast?.renewalDate],
            ...(seatUsage?.pendingSeats > 0 ? [['Pending seats', seatUsage.pendingSeats]] : []),
        ]}/>
        {current ? <section className="financial-details-current" aria-label="Current posted financial period">
            <h3>Current posted financial period</h3>
            <DetailList values={[
                ['Currency', current.currency],
                [current.pricingModel === 'fixed' ? 'Fixed price' : 'Unit price',
                    display.money(current.currency, current.pricingModel === 'fixed' ? current.fixedPrice : current.unitPrice,
                        current.billingCycle, current.billingMonths) ?? display.missing],
                ['Purchased quantity', current.quantity],
                ['Discount', display.money(current.currency, current.discountAmount) ?? display.missing],
                ['Tax percentage', current.taxPercentage != null ? current.taxPercentage + '%' : null],
                ['Tax amount', display.money(current.currency, current.taxAmount) ?? display.missing],
                ['Total amount', display.money(current.currency, current.totalAmount, current.billingCycle, current.billingMonths) ?? display.missing],
            ]}/>
            <PeriodCosts period={current} allowSeatCosts display={display}/>
            {current.exchangeRate && current.exchangeCurrency && <p className="financial-details-note">
                Recorded rate for the current period. 1 {current.currency} = {current.exchangeRate} {current.exchangeCurrency}
            </p>}
        </section> : <p>No current posted financial period.</p>}
        {showHistory && <PostedHistory history={history} currentId={current?.id} onOpenPeriodDocuments={onOpenPeriodDocuments} display={display}/>}
        {showRecognitionPreview && history.length > 0 && <RecognitionPreview subscriptionId={subscriptionId}
            poolId={poolId} handleSessionError={handleSessionError} display={display}/>}
    </>;
}

function RequestedFinancialDetails({ subscriptionId, poolId, handleSessionError, showHistory, showRecognitionPreview, onOpenPeriodDocuments, display }) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    const current = result?.attempt === attempt ? result : null;

    useEffect(() => {
        const controller = new AbortController();
        void getFinancialDetails({ subscriptionId, poolId, signal: controller.signal }).then(data => {
            if (!controller.signal.aborted) setResult({ attempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError?.(error)) setResult({ attempt, error });
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, poolId, subscriptionId]);

    if (!current) return <p role="status">Loading financial details&hellip;</p>;
    if (current.error?.status === 403) return <p>You do not have permission to view financial details.</p>;
    if (current.error) return <div role="alert">
        <p>{current.error.message || 'Could not load financial details.'}</p>
        <button type="button" className="admin-records-button"
            onClick={() => setAttempt(value => value + 1)}>Retry financial details</button>
    </div>;

    return <LoadedFinancialDetails data={current.data} subscriptionId={subscriptionId} poolId={poolId}
        handleSessionError={handleSessionError} showHistory={showHistory} showRecognitionPreview={showRecognitionPreview}
        onOpenPeriodDocuments={onOpenPeriodDocuments} display={display}/>;
}

export function FinancialDetails({
    subscriptionId, poolId, handleSessionError, label = 'Financial details', showHistory = true, showRecognitionPreview = true,
    onOpenPeriodDocuments, subscriptionCurrency = false,
}) {
    const id = useId();
    const [expanded, setExpanded] = useState(false);
    return <section className="financial-details" aria-label={label}>
        <button type="button" className="admin-records-button" aria-expanded={expanded} aria-controls={id}
            onClick={() => setExpanded(value => !value)}>
            {expanded ? 'Hide ' + label.toLowerCase() : label}
        </button>
        <div id={id} className="financial-details-content" hidden={!expanded}>
            {expanded && <RequestedFinancialDetails key={poolId ?? subscriptionId}
                subscriptionId={subscriptionId} poolId={poolId} handleSessionError={handleSessionError}
                showHistory={showHistory} showRecognitionPreview={showRecognitionPreview} onOpenPeriodDocuments={onOpenPeriodDocuments}
                display={subscriptionCurrency ? subscriptionDisplay : sharedDisplay}/>}
        </div>
    </section>;
}
