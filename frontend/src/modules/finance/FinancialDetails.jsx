import { SampleBadge, SampleNotice } from './SampleBadge.jsx';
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

const priceHistoryFields = [
    ['planName', 'Plan'], ['pricingModel', 'Pricing model'], ['billingCycle', 'Billing cycle'],
    ['billingMonths', 'Billing months'], ['currency', 'Currency'], ['quantity', 'Purchased quantity'],
    ['unitPrice', 'Recorded unit or fixed price', 'money'], ['discountAmount', 'Discount', 'money'],
    ['taxPercentage', 'Tax percentage'], ['taxAmount', 'Tax amount', 'money'],
    ['totalAmount', 'Posted total', 'money'], ['monthlyEquivalent', 'Monthly equivalent', 'money'],
    ['exchangeCurrency', 'Exchange currency'], ['exchangeRate', 'Exchange rate'],
];

function FinancialChanges({ previous, next, display }) {
    if (!previous || !next) return null;
    function render(values, key, format) {
        const value = values[key];
        if (value == null) return display.missing;
        if (format === 'money') return display.money(values.currency, value) ?? display.missing;
        if (key === 'billingCycle') return display.billingLabel(value) ?? display.missing;
        if (key === 'pricingModel') return { per_seat: 'Per seat', fixed: 'Fixed price' }[value] ?? display.missing;
        return key === 'taxPercentage' ? value + '%' : String(value);
    }
    const changes = priceHistoryFields
        .filter(([key]) => !display.hideSubscriptionFields || key !== 'planName')
        .map(([key, label, format]) => [label, render(previous, key, format), render(next, key, format)])
        .filter(([, before, after]) => before !== after);
    if (!changes.length) return null;
    return <section aria-label="Previous and new financial values">
        <h4>Previous and new financial values</h4>
        <DetailList values={changes.map(([label, before, after]) => [label, 'Previous ' + before, 'New ' + after])}/>
    </section>;
}

function recordedPrice(period, display) {
    const label = { per_seat: 'Unit price', fixed: 'Fixed price' }[period.pricingModel] ?? 'Recorded price';
    const value = period.pricingModel === 'fixed' ? period.fixedPrice ?? period.unitPrice : period.unitPrice;
    return [label, display.money(period.currency, value, period.billingCycle, period.billingMonths) ?? display.missing];
}

function PostedHistory({ history, currentId, onOpenPeriodDocuments, display, title = 'Subscription Financial History' }) {
    return <section aria-label={title}>
        <h3>{title}</h3>
        {!history.length && <p>No posted financial periods.</p>}
        {history.map(period => <details className="financial-details-period" key={period.id}>
            <summary>
                <span>{period.effectiveFrom}{period.effectiveTo ? ' to ' + period.effectiveTo : ' onward'}</span>
                <span>{display.money(period.currency, period.totalAmount, period.billingCycle, period.billingMonths) ?? display.missingTotal}</span>
                {period.id === currentId && <span>Current</span>}
            </summary>
            <DetailList values={[
                ['Financial period ID', period.id],
                ...(period.termId != null ? [['Contract term ID', period.termId]] : []),
                ['Currency', period.currency],
                ...(!display.hideSubscriptionFields ? [['Plan', period.planName]] : []),
                ['Billing cycle', display.billingLabel(period.billingCycle)],
                ['Pricing model', { per_seat: 'Per seat', fixed: 'Fixed price' }[period.pricingModel]],
                ...(period.billingMonths != null ? [['Billing months', period.billingMonths]] : []),
                ...(!display.hideSubscriptionFields ? [
                    ['Service start', period.serviceStart],
                    ...(period.serviceEnd != null ? [['Service end', period.serviceEnd]] : []),
                ] : []),
                ['Purchased quantity', period.quantity],
                recordedPrice(period, display),
                ['Discount', display.money(period.currency, period.discountAmount) ?? display.missing],
                ['Tax percentage', period.taxPercentage != null ? period.taxPercentage + '%' : null],
                ['Tax amount', display.money(period.currency, period.taxAmount) ?? display.missing],
                ...(!display.hideSubscriptionFields ? [
                    ...(period.purchaseOrderNumber ? [['Purchase order number', period.purchaseOrderNumber]] : []),
                    ...(period.maximumAllowedUsers != null ? [['Maximum allowed users', period.maximumAllowedUsers]] : []),
                ] : []),
                ['Posted total', display.money(period.currency, period.totalAmount, period.billingCycle, period.billingMonths) ?? display.missing],
                ...(period.exchangeRate && period.exchangeCurrency ? [['Recorded exchange rate',
                    '1 ' + period.currency + ' = ' + period.exchangeRate + ' ' + period.exchangeCurrency]] : []),
                ['Changed by', period.changedBy ?? (period.changedById != null ? 'User ' + period.changedById : null)],
                ['Change timestamp', period.changedAt && <time dateTime={period.changedAt}>
                    {period.changedAt.replace('T', ' ').replace(/Z$/u, ' UTC')}
                </time>],
                ['Change reason', period.reason],
            ]}/>
            <FinancialChanges previous={period.previousValues} next={period.newValues} display={display}/>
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

function missingCurrentPeriodAction(data, subscriptionStatus) {
    if (data.currentPeriodIssue === 'overlapping_periods') {
        return 'More than one saved price covers this date. Finance must review the periods before a current amount can be shown.';
    }
    if (data.history.length) return 'Review the date ranges in the saved financial history and any applicable renewal.';
    if (subscriptionStatus === 'draft') return 'Verify the price and dates in Edit Draft, then use the purchase approval workflow.';
    if (subscriptionStatus === 'pending_approval') return 'Check Approval History for the purchase decision.';
    return 'Review the contract and verified purchase details to identify the missing financial history.';
}

// Labelled SAMPLE history and invoices: shown apart from the official figures above, never part of them.
function SampleFinancials({ sample, display }) {
    return <section className="sample-section" aria-label="Sample financial records" data-testid="sample-financials">
        <SampleNotice label={sample.label}/>
        {sample.terms?.length > 0 && <section aria-label="Sample contract terms">
            <h3>Sample contract terms</h3>
            {sample.terms.map(term => <details className="financial-details-period" key={term.id}>
                <summary>Term #{term.id}{term.planName && <> &middot; {term.planName}</>}</summary>
                <DetailList values={[
                    ['Billing cycle', display.billingLabel(term.billingCycle)],
                    ['Service start', term.startDate], ['Billing start', term.billingStartDate],
                    ['Service end', term.endDate], ['Renewal date', term.renewalDate],
                    ['Auto renewal', term.autoRenewal == null ? null : term.autoRenewal ? 'Yes' : 'No'],
                    ['Renewal notice (days)', term.renewalNoticeDays],
                ]}/>
            </details>)}
        </section>}
        <PostedHistory history={sample.history} display={display} title="Sample financial history"/>
        <h3>Sample invoices</h3>
        {sample.invoices.length ? <ul className="financial-details-invoices">{sample.invoices.map(invoice => <li key={invoice.id}>
            <SampleBadge/> {invoice.invoiceNumber ?? 'Invoice'} · {invoice.invoiceDate ?? 'No date'} · {display.money(invoice.currency, invoice.amount) ?? display.missing}
            {invoice.paymentStatus ? ' · ' + invoice.paymentStatus : ''}</li>)}</ul> : <p>No sample invoices.</p>}
    </section>;
}

function LoadedFinancialDetails({ data, subscriptionId, poolId, subscriptionStatus, handleSessionError,
    showHistory, showRecognitionPreview, onOpenPeriodDocuments, display }) {
    const { current, history, invoiceTotals, renewalForecast, seatUsage } = data;
    return <>
        {data.isDemo && <p className="financial-details-demo">Demo purchase</p>}
        {data.asOf && <p className="financial-details-note">Financial records as of <time dateTime={data.asOf}>{data.asOf}</time></p>}
        {poolId != null && <p className="financial-details-note">Invoice, contract, and renewal figures cover the linked subscription. Seat costs use this pool's seats when confirmed pricing supports them.</p>}
        <DetailList values={[
            ['Actual invoice expenditure', invoiceTotals.length
                ? <ul className="financial-details-invoices">{invoiceTotals.map(invoice =>
                    <li key={invoice.currency}>{display.money(invoice.currency, invoice.amount) ?? display.missing}</li>
                )}</ul> : 'No invoices recorded.'],
            ['Forecast renewal cost', renewalForecast
                ? (display.money(renewalForecast.currency, renewalForecast.amount) ?? display.missing)
                : current?.billingCycle === 'one_time' ? 'One-time purchases do not renew.'
                    : 'No renewal forecast recorded. Open Renewals to review the term.',
                renewalForecast?.renewalDate],
            ...(seatUsage ? [
                ['Purchased seats in scope', seatUsage.purchasedSeats], ['Allocated seats in scope', seatUsage.allocatedSeats],
                ['Available seats in scope', seatUsage.availableSeats], ['Pending seats', seatUsage.pendingSeats],
            ] : []),
        ]}/>
        {current ? <section className="financial-details-current" aria-label="Current posted financial period">
            <h3>Current posted financial period</h3>
            <DetailList values={[
                ['Currency', current.currency],
                ...(!display.hideSubscriptionFields ? [['Plan', current.planName]] : []),
                ['Billing cycle', display.billingLabel(current.billingCycle)],
                ['Effective from', current.effectiveFrom],
                ['Effective to', current.effectiveTo ?? 'Open-ended'],
                recordedPrice(current, display),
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
        </section> : <div className="financial-details-note">
            <p>No current posted financial period.</p>
            <p>{missingCurrentPeriodAction(data, subscriptionStatus)}</p>
        </div>}
        {showHistory && <PostedHistory history={history} currentId={current?.id} onOpenPeriodDocuments={onOpenPeriodDocuments} display={display}/>}
        {showHistory && data.sample && <SampleFinancials sample={data.sample} display={display}/>}
        {showRecognitionPreview && history.length > 0 && <RecognitionPreview subscriptionId={subscriptionId}
            poolId={poolId} handleSessionError={handleSessionError} display={display}/>}
    </>;
}

function RequestedFinancialDetails({ subscriptionId, poolId, subscriptionStatus, handleSessionError, showHistory, showRecognitionPreview, onOpenPeriodDocuments, display }) {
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
        subscriptionStatus={subscriptionStatus} handleSessionError={handleSessionError} showHistory={showHistory} showRecognitionPreview={showRecognitionPreview}
        onOpenPeriodDocuments={onOpenPeriodDocuments} display={display}/>;
}

export function FinancialDetails({
    subscriptionId, poolId, subscriptionStatus, handleSessionError, label = 'Financial details', showHistory = true, showRecognitionPreview = true,
    onOpenPeriodDocuments, subscriptionCurrency = false, hideSubscriptionFields = false,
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
                subscriptionId={subscriptionId} poolId={poolId} subscriptionStatus={subscriptionStatus} handleSessionError={handleSessionError}
                showHistory={showHistory} showRecognitionPreview={showRecognitionPreview} onOpenPeriodDocuments={onOpenPeriodDocuments}
                display={{ ...(subscriptionCurrency ? subscriptionDisplay : sharedDisplay), hideSubscriptionFields }}/>}
        </div>
    </section>;
}
