import { expenseText } from '../finance/expense-text.js';
import { SampleNotice } from '../finance/SampleBadge.jsx';
import {
    BadgeCheck, CalendarClock, ClipboardCheck, CreditCard, Package, Users,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatSubscriptionMoney, subscriptionBillingLabel } from '../admin/records/subscriptionPresentation.js';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { RecordedAt } from '../subscription-contract/ContractResource.jsx';
import { allocationMethods, subscriptionLabel } from './allocation-presentation.js';

const buckets = {
    allocated: 'Allocated',
    unused: 'Unallocated',
    pending: 'Pending reservation',
    unattributed: 'Attribution unavailable',
};
const columns = ['Department', 'Division', 'BUH', 'Allocation method', 'Cost component', 'Amount'];
const columnsWithCostCenters = [...columns.slice(0, 3), 'Cost Center', ...columns.slice(3)];
const rollupColumns = ['Organization', 'Allocated expenses'];
const organizationLevels = [['departments', 'Department'], ['divisions', 'Division'], ['buhs', 'BUH'], ['costCenters', 'Cost Center']];
const ledgerStatuses = { unposted: 'Unposted', posted: 'Posted', closed: 'Closed and locked' };
const amountCards = [
    ['recognizedAmount', 'Monthly Recognized Cost', CreditCard],
    ['allocatedAmount', 'Allocated Cost', BadgeCheck],
    ['unusedAmount', 'Unused License Cost', Package],
];
const seatCards = [
    ['purchased', 'Purchased Seats', Package],
    ['assigned', 'Assigned Seats', Users],
    ['pending', 'Pending Reservations', CalendarClock],
    ['occupied', 'Occupied Seats', ClipboardCheck],
    ['available', 'Available Seats', BadgeCheck],
];
const poolColumns = [
    'License Pool ID', 'License Type', ...seatCards.map(([, label]) => label),
    'Utilization Percentage', 'Applicable Financial Information',
];
const issueGuidance = {
    ALLOCATION_RULE_UNAVAILABLE: 'Review Saved allocation rules. An IT Admin can add an effective-dated rule for the uncovered service days.',
    OVERLAPPING_RULES: 'Ask an IT Admin to review the effective dates in Saved allocation rules.',
    ALLOCATION_PRICING_MODEL_MISMATCH: 'Compare the pricing model in the subscription financial history with the method in Saved allocation rules.',
    SUBSCRIPTION_TERM_REQUIRED: 'Choose a month covered by a saved term, or review the contract term in All Subscriptions.',
    NO_FINANCIAL_PERIOD: 'Review the saved purchase and its effective dates in All Subscriptions.',
    UNRECOGNIZED_FINANCIAL_PERIOD: 'Review the billing cycle and recorded price in the subscription financial history.',
    OVERLAPPING_FINANCIAL_PERIODS: 'Review the effective dates in the subscription financial history.',
    LICENSE_POOL_REQUIRED: 'Review the subscription setup in License Pools.',
    INVALID_PRICED_QUANTITY: 'Review the confirmed purchased quantity for the saved financial period.',
    PRICED_POOL_SCOPE_UNVERIFIED: 'Compare the recorded priced quantity with the applicable pools in License Pools.',
    SEAT_HISTORY_UNAVAILABLE: 'Review the dated records in License Pools and Allocations.',
    ORGANIZATION_HISTORY_UNAVAILABLE: 'Review the department, division and BUH of the assigned employees and recorded holders in Licenses > Allocations.',
    DEDICATED_DEPARTMENT_UNAVAILABLE: 'Assign the owning department in All Subscriptions before using a dedicated rule.',
    INVALID_RULE_DEPARTMENTS: 'Review the saved rule targets and their department records.',
    INVALID_RULE_PERCENTAGES: 'Review the department percentages in Saved allocation rules.',
    MANUAL_ALLOCATION_MISMATCH: 'Compare the saved rule amounts with the recognized cost in the recorded source currency.',
    PROJECTED_FROM_TODAY: 'The month is still in progress. The final split uses the seats actually held each day and can be posted after the month ends.',
    SOURCE_USERS_UNATTRIBUTED: 'Their share stays unattributed. Correct their division and department in the subscription’s Source entries.',
};
const unavailable = '\u2014';
const countFormat = new Intl.NumberFormat('en-IN');
const percentFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const seatNumber = (value, fallback = unavailable) => value == null ? fallback : countFormat.format(value);
const percent = value => value == null ? unavailable : percentFormat.format(value) + '%';
const optionalName = (name, id, label) => name || (id != null ? label + ' #' + id : unavailable);
const money = (currency, amount) => formatFinanceMoney(currency, amount) ?? 'Unavailable';

function reconciliationLabel(total) {
    if (total.reconciled === true) {
        return /[1-9]/u.test(total.unattributedAmount ?? '') ? 'Reconciled with unattributed cost' : 'Reconciled';
    }
    return total.reconciled === false ? 'Does not reconcile' : 'Unavailable';
}

export function AllocationRequestError({ error, retry, subject }) {
    if (error.status === 403) return <p className="allocation-status" role="alert">You do not have permission to access {subject}.</p>;
    return <div className="allocation-status" role="alert">
        <p>{expenseText(error.message || 'Could not load ' + subject + '.')}</p>
        <button type="button" className="admin-records-button" onClick={retry}>Retry</button>
    </div>;
}

function AllocationLines({ rows, headingId, caption, paginationKey, ledger = false }) {
    const withCostCenters = rows.some(line => line.costCenterId != null || line.costCenterCode || line.costCenterName);
    const headings = withCostCenters ? columnsWithCostCenters : columns;
    return <AdminDataTable headingId={ledger ? undefined : headingId} regionLabel={caption} columns={ledger ? [...headings, 'Ledger record'] : headings}
        className="allocation-line-table" caption={caption} paginationKey={paginationKey}>
        {rows.map((line, index) => {
            const department = optionalName(line.departmentName, line.departmentId, 'Department');
            const division = optionalName(line.divisionName, line.divisionId, 'Division');
            const buh = optionalName(line.buhName, line.buhId, 'BUH');
            const center = optionalName(
                [line.costCenterName, line.costCenterCode].filter(Boolean).join(' / '), line.costCenterId, 'Cost Center',
            );
            return <tr key={line.id ?? index}>
                <td>{department}</td><td>{division}</td><td>{buh}</td>
                {withCostCenters && <td>{center}</td>}
                <td className="allocation-record-meta">
                    <span>{allocationMethods[line.method] ?? line.method ?? unavailable}</span>
                    {!ledger && line.financialPeriodId != null && <small>Financial period #{line.financialPeriodId}</small>}
                </td>
                <td>{buckets[line.bucket] ?? 'Unavailable'}</td>
                <td>{ledger && !line.currency && line.amount != null
                    ? <>{line.amount} <small>(currency not recorded)</small></> : money(line.currency, line.amount)}</td>
                {ledger && <td className="allocation-record-meta">
                    <span>Entry #{line.id}</span>
                    {line.financialPeriodId != null && <small>Financial period #{line.financialPeriodId}</small>}
                    {line.isLocked != null && <small>{line.isLocked ? 'Locked' : 'Open'}</small>}
                    {line.calculatedAt && <small>Calculated <RecordedAt value={line.calculatedAt}/></small>}
                    {line.financeClassification && <small>Finance classification {line.financeClassification}</small>}
                </td>}
            </tr>;
        })}
    </AdminDataTable>;
}

function OrganizationRollup({ label, rows, period }) {
    const heading = useId();
    return <details className="allocation-rollups">
        <summary id={heading}>{label} cost distribution</summary>
        <AdminDataTable headingId={heading} columns={rollupColumns}
            className="allocation-rollup-table" paginationKey={period}>
            {rows.map(({ id, name, currency, amount }) => <tr key={id + '-' + currency}>
                <td>{optionalName(name, id, label)}</td><td>{money(currency, amount)}</td>
            </tr>)}
        </AdminDataTable>
    </details>;
}

function OrganizationRollups({ rollups, period }) {
    return organizationLevels.map(([key, label]) => {
        const rows = rollups?.[key] ?? [];
        return rows.length > 0 ? <OrganizationRollup key={key} label={label} rows={rows} period={period}/> : null;
    });
}

function AllocationStat({ label, value, icon: Icon }) {
    return <div className="allocation-stat">
        <dt><span className="allocation-stat-icon"><Icon size={20} strokeWidth={1.75} aria-hidden="true"/></span>{label}</dt>
        <dd>{value}</dd>
    </div>;
}

function SeatSummary({ snapshot }) {
    const metrics = { ...snapshot, assigned: snapshot?.allocated };
    return <dl className="allocation-stats allocation-seats" aria-label="Recorded license snapshot">
        {seatCards.map(([key, label, icon]) => <AllocationStat key={key} label={label} icon={icon}
            value={seatNumber(metrics[key], 'Unavailable')}/>)}
    </dl>;
}

function ExpenditureChart({ label, rows }) {
    const heading = useId();
    const byCurrency = new Map();
    for (const row of rows) {
        const entries = byCurrency.get(row.currency) ?? [];
        entries.push(row);
        byCurrency.set(row.currency, entries);
    }

    return <section className="admin-records-card allocation-panel allocation-chart" aria-labelledby={heading}>
        <div className="admin-records-header"><h3 id={heading}>{label} Expenses</h3></div>
        {byCurrency.size ? Array.from(byCurrency, ([currency, entries]) => {
            const scale = entries.reduce((sum, entry) => sum + Math.abs(Number(entry.amount)), 0);
            return <ul key={currency} className="allocation-chart-bars" aria-label={currency ? 'Allocated cost in ' + currency : 'Allocated cost'}>
                {entries.map(({ id, name, amount }) => <li key={id}>
                    <span>{optionalName(name, id, label)}</span>
                    <span className="allocation-chart-track" aria-hidden="true">
                        <span style={{ width: (scale > 0 ? Math.abs(Number(amount)) / scale * 100 : 0) + '%' }}/>
                    </span>
                    <strong>{money(currency, amount)}</strong>
                </li>)}
            </ul>;
        }) : <p className="allocation-card-body">No allocated expenses for this level.</p>}
    </section>;
}

// For the month in progress the charts show the full month at today's seats (projection), so a seat assigned
// today counts for the whole month. Posting still uses the seats actually held each day.
function ExpenditureCharts({ rollups, projection }) {
    const shown = projection?.rollups ?? rollups;
    return <>
        {projection?.rollups && <p className="allocation-card-body allocation-muted">
            Expense charts show the full month at today&apos;s seats (projection).
        </p>}
        <div className="allocation-charts" role="group" aria-label="Organizational Expenses">
            {organizationLevels.slice(0, 3).map(([key, label]) =>
                <ExpenditureChart key={key} label={label} rows={shown?.[key] ?? []}/>)}
        </div>
    </>;
}

function CostSummary({ total }) {
    return <section className="allocation-currency" aria-label={total.currency ? total.currency + ' totals' : 'Cost totals'}>
        <dl className="allocation-stats allocation-costs">
            {amountCards.map(([key, label, icon]) => <AllocationStat key={key}
                label={label}
                icon={icon} value={money(total.currency, total[key])}/>)}
        </dl>
        <dl className="allocation-cost-status">
            <div><dt>Reconciliation Status</dt><dd className="admin-records-status-badge" data-reconciled={total.reconciled}>
                {reconciliationLabel(total)}
            </dd></div>
            {total.pendingAmount != null && <div>
                <dt>Pending Reservation Cost</dt><dd>{money(total.currency, total.pendingAmount)}</dd>
            </div>}
            {total.unattributedAmount != null && <div>
                <dt>Unattributed Cost</dt><dd>{money(total.currency, total.unattributedAmount)}</dd>
            </div>}
        </dl>
    </section>;
}

function PoolSeatCells({ metrics }) {
    return <>
        {seatCards.map(([key]) => <td key={key}>{seatNumber(metrics?.[key])}</td>)}
        <td>{percent(metrics?.utilizationPercentage)}</td>
    </>;
}

function PoolFinancialInfo({ financial }) {
    if (!financial) return <span className="allocation-muted">No verified pool-level price</span>;
    return <div className="allocation-pool-finance">
        {financial.monthlyEquivalent != null && <strong>{money(financial.currency, financial.monthlyEquivalent)} monthly equivalent</strong>}
        {financial.monthlyCostPerSeat != null && <span>{money(financial.currency, financial.monthlyCostPerSeat)} per priced seat</span>}
        {financial.pricedQuantity != null && <span>{seatNumber(financial.pricedQuantity)} priced seats</span>}
        <small>
            {financial.periodId != null && <>Financial period #{financial.periodId}</>}
            {financial.periodId != null && financial.effectiveFrom && <> · </>}
            {financial.effectiveFrom}
            {financial.effectiveFrom && financial.effectiveTo && <> – {financial.effectiveTo}</>}
        </small>
    </div>;
}

function seatReconciliation(snapshot, total, pools) {
    if (!pools.length || snapshot?.poolCount == null) return 'Reconciliation unavailable';
    const rows = [...pools, total];
    const keys = seatCards.map(([key]) => key);
    if (!rows.every(row => keys.every(key => Number.isSafeInteger(row[key])))) return 'Reconciliation unavailable';
    const reconciled = snapshot.poolCount === pools.length
        && rows.every(row => row.occupied === row.assigned + row.pending && row.available === row.purchased - row.occupied)
        && keys.every(key => total[key] === pools.reduce((sum, row) => sum + row[key], 0));
    return reconciled ? 'Reconciled' : 'Does not reconcile';
}

function PoolBreakdown({ snapshot }) {
    const heading = useId();
    const evidence = useId();
    const pools = snapshot?.pools ?? [];
    const total = { ...snapshot, assigned: snapshot?.allocated };
    const description = snapshot?.asOf ? 'Recorded seat counts as of ' + snapshot.asOf + ' UTC.'
        : 'Recorded pool capacity for this date is unavailable.';
    return <section className="allocation-pool-breakdown" aria-labelledby={heading}>
        <div className="allocation-pool-heading">
            <h3 id={heading}>License Pool Breakdown</h3>
            <p id={evidence}>{description}{snapshot?.message && <> {snapshot.message}</>}</p>
        </div>
        <div className="admin-data-table-scroll" role="region" aria-label="Scrollable license pool breakdown" tabIndex={0}>
            <table className="admin-data-table allocation-pool-table" aria-labelledby={heading} aria-describedby={evidence}>
                <thead><tr>{poolColumns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
                <tbody>{pools.length > 0 ? pools.map(pool => <tr key={pool.poolId}>
                    <th scope="row">#{pool.poolId}</th>
                    <td>{pool.licenseType ?? unavailable}{pool.status === 'unverified' && <small>Pool status unverified</small>}</td>
                    <PoolSeatCells metrics={pool}/>
                    <td><PoolFinancialInfo financial={pool.financial}/></td>
                </tr>) : <tr><td colSpan={poolColumns.length}>
                    {snapshot?.poolCount === 0 ? 'No license pools apply on this date.' : 'No pool details are available.'}
                </td></tr>}</tbody>
                <tfoot><tr>
                    <th scope="row">Total</th>
                    <td>{snapshot?.poolCount == null ? unavailable
                        : seatNumber(snapshot.poolCount) + (snapshot.poolCount === 1 ? ' pool' : ' pools')}</td>
                    <PoolSeatCells metrics={total}/>
                    <td>{seatReconciliation(snapshot, total, pools)}</td>
                </tr></tfoot>
            </table>
        </div>
    </section>;
}

// Month in progress: the full month if today's assigned seats stay as they are. Never posted.
function ProjectedMonth({ projection }) {
    const heading = useId();
    const rows = projection.rollups?.departments ?? [];
    return <section className="admin-records-card allocation-panel" aria-labelledby={heading}>
        <div className="admin-records-header"><h3 id={heading}>Full month at today&apos;s seats</h3>
            <span className="admin-records-status-badge">Projection</span></div>
        <p className="allocation-card-body allocation-muted">
            The figures above count only the days up to {projection.asOf ?? 'today'}. If the seats assigned today stay
            as they are, the whole month divides as follows. The month is posted from the seats actually held each day.
        </p>
        {rows.length ? <AdminDataTable headingId={heading} columns={['Department', 'Expected cost']} className="allocation-rollup-table"
            paginationKey={projection}>
            {rows.map(({ id, name, currency, amount }) => <tr key={id + '-' + currency}>
                <td>{optionalName(name, id, 'Department')}</td><td>{money(currency, amount)}</td>
            </tr>)}
        </AdminDataTable> : <p className="allocation-card-body">No seats are assigned yet.</p>}
        {(projection.totals ?? []).filter(total => /[1-9]/u.test(total.unattributedAmount ?? '')).map(total =>
            <p key={total.currency} className="allocation-card-body allocation-muted">
                Unattributed: {money(total.currency, total.unattributedAmount)} (days before the license pool existed,
                or seats without a department).
            </p>)}
    </section>;
}

function AllocationPreviewContent({ data, subscription, headingId }) {
    const linesId = useId();
    const { month } = data;
    const snapshot = Array.isArray(data.seatSnapshot?.pools) ? data.seatSnapshot : null;
    const costTotals = data.totals.length ? data.totals : [{}];
    return <>
        <div className="allocation-preview-period">
            <p><strong>{subscriptionLabel(subscription)}</strong> &middot; <time dateTime={month}>{month}</time></p>
            <span className="admin-records-status-badge">Recorded Data</span>
        </div>
        {data.totals.length > 0 && <p className="allocation-muted">
            This preview covers eligible service days in the selected calendar month. The Official Ledger shows saved postings.
        </p>}
        <SeatSummary snapshot={snapshot}/>
        {costTotals.map(total => <CostSummary key={total.currency ?? 'unavailable'} total={total}/>)}
        {!data.totals.length && <p className="allocation-status">No recognized cost is available for this month.</p>}
        {data.projection && <ProjectedMonth projection={data.projection}/>}
        <PoolBreakdown snapshot={snapshot}/>
        {(snapshot?.unattributed > 0 || snapshot?.unverified > 0 || data.issues.length > 0) && <div className="allocation-issues">
            {snapshot?.unattributed > 0 && <p>Assigned seats without verified organization: {seatNumber(snapshot.unattributed)}.</p>}
            {snapshot?.unverified > 0 && <p>Unverified occupied seats: {seatNumber(snapshot.unverified)}.</p>}
            {data.issues.length > 0 && <>
                <h3>Attribution issues</h3>
                <ul>{data.issues.map((issue, index) => <li key={issue.code + '-' + index}>
                    {issue.message} {issueGuidance[issue.code]}
                </li>)}</ul>
            </>}
        </div>}
        <ExpenditureCharts rollups={data.rollups} projection={data.projection}/>
        <details className="admin-records-card allocation-rollups">
            <summary id={linesId}>Allocation breakdown</summary>
            <p className="allocation-card-body allocation-muted">
                Recurring costs use calendar days and pre-tax amounts in the recorded currency. One-time charges are excluded.
            </p>
            {data.lines.length
                ? <AllocationLines rows={data.lines} headingId={linesId} paginationKey={data}
                    caption="Preview allocation by organization and cost component"/>
                : <p className="allocation-card-body" aria-describedby={headingId}>No allocation lines are available.</p>}
            {(data.rollups?.costCenters?.length ?? 0) > 0 && <OrganizationRollup label="Cost Center"
                rows={data.rollups.costCenters} period={data}/>}
        </details>
    </>;
}

export function ImportedCostEstimate({ estimate }) {
    const heading = useId();
    return <section className="admin-records-card allocation-panel allocation-imported-estimate" aria-labelledby={heading}>
        <div className="admin-records-header">
            <h2 id={heading}>Imported cost estimate</h2>
            <span className="admin-records-status-badge">Unverified planning data</span>
        </div>
        <p className="allocation-card-body">
            These workbook amounts are for planning before adjustments. The monthly equivalent is independent of the selected
            month. The official ledger records amounts only after a month is approved and posted.
        </p>
        <dl className="admin-records-details allocation-card-body allocation-totals">
            <div><dt>Imported purchase amount</dt><dd>{formatSubscriptionMoney(estimate.currency, estimate.amount, estimate.billingCycle)}</dd></div>
            <div><dt>Billing cycle</dt><dd>{subscriptionBillingLabel(estimate.billingCycle)}</dd></div>
            <div><dt>Monthly equivalent estimate</dt><dd>{formatSubscriptionMoney(estimate.currency, estimate.monthlyEquivalent, 'monthly')}</dd></div>
            {(estimate.alternateAmounts ?? []).map(({ currency, amount, billingCycle }) =>
                <div key={currency + billingCycle}>
                    <dt>Original {currency} reference</dt><dd>{formatSubscriptionMoney(currency, amount, billingCycle)}</dd>
                </div>)}
        </dl>
    </section>;
}

const estimateIssues = {
    ALLOCATION_RULE_UNAVAILABLE: 'Allocation rule not configured.',
    NO_OWNING_DEPARTMENT: 'Organization-wide or unassigned: no department split until an owning department or allocation rule is saved.',
    SEAT_BASIS_UNAVAILABLE: 'The saved rule splits by seats, which do not exist before activation.',
    RULE_TARGETS_MISSING: 'The saved rule has no departments.',
    RULE_PERCENTAGE_INVALID: 'The saved rule percentages cannot be applied.',
    MANUAL_CURRENCY_MISMATCH: 'The saved manual amounts use another currency.',
    MANUAL_AMOUNT_UNRECONCILED: 'The saved manual amounts do not add up to this estimate.',
    RULE_METHOD_UNSUPPORTED: 'The saved rule method cannot be previewed from an estimate.',
};
const estimateBases = {
    imported_workbook: 'Imported workbook amount', draft_price: 'Saved draft price', entered: 'Entered source amount', workbook: 'Workbook amount',
};

// Planning-only split of the unverified monthly estimate. It is never posted and never part of official or BUH totals.
export function UnverifiedAllocationPreview({ estimate }) {
    const heading = useId();
    const { allocation, currency } = estimate;
    const money = amount => formatSubscriptionMoney(currency, amount, 'monthly') ?? currency + ' ' + amount;
    const basis = allocation.basis === 'rule'
        ? 'Saved allocation rule' + (allocation.method ? ' (' + (allocationMethods[allocation.method] ?? allocation.method) + ')' : '')
        : 'No saved allocation rule';
    return <section className="admin-records-card allocation-panel allocation-imported-estimate allocation-unverified-preview"
        aria-labelledby={heading} data-testid="unverified-allocation-preview">
        <div className="admin-records-header">
            <h2 id={heading}>Estimated department allocation</h2>
            <span className="admin-records-status-badge">{estimate.label}</span>
        </div>
        <p className="allocation-card-body">
            Planning preview for {estimate.month}. These amounts are not posted, are not company expenses and are excluded from
            official reports and the BUH Dashboard.
        </p>
        <dl className="admin-records-details allocation-card-body allocation-totals">
            <div><dt>Monthly estimate</dt><dd>{money(estimate.monthlyAmount)}</dd></div>
            <div><dt>Estimate source</dt><dd>{estimateBases[estimate.basis] ?? estimate.basis}</dd></div>
            <div><dt>Split basis</dt><dd>{basis}</dd></div>
            <div><dt>Unattributed</dt><dd>{money(allocation.unattributedAmount)}</dd></div>
        </dl>
        {allocation.lines.length > 0 && <AdminDataTable headingId={heading} className="allocation-line-table"
            columns={['Department', 'Division', 'BUH', 'Share', 'Estimated amount']} paginationKey={estimate}
            caption="Estimated department allocation, unverified and not posted">
            {allocation.lines.map(line => <tr key={line.departmentId}>
                <td>{line.departmentName ?? 'Department ' + line.departmentId}</td>
                <td>{line.divisionName ?? 'Not recorded'}</td>
                <td>{line.buhName ?? 'Not recorded'}</td>
                <td>{line.percentage == null ? 'Manual' : Number(line.percentage).toFixed(2) + '%'}</td>
                <td>{money(line.amount)}</td>
            </tr>)}
        </AdminDataTable>}
        {allocation.issue && <p className="allocation-status allocation-card-body">{estimateIssues[allocation.issue] ?? allocation.issue}</p>}
    </section>;
}

const monthActions = {
    post: {
        label: 'Post Month', confirm: 'Confirm posting', write: costAllocationApi.postMonth,
        description: 'Calculate and save official ledger entries using the approved policy and saved allocation rules.',
        success: 'Month posted.',
    },
    close: {
        label: 'Close Month', confirm: 'Confirm closing', write: costAllocationApi.closeMonth,
        description: 'Lock the posted entries for this month.',
        success: 'Month closed and locked.',
    },
};

// Labelled SAMPLE posting for the same month: display only, never part of the official ledger or its actions.
function SampleLedger({ sample, month, headingId }) {
    const statuses = { posted: 'Posted', closed: 'Posted and locked', unposted: 'No posting this month' };
    return <section className="sample-section" aria-label="Sample ledger" data-testid="sample-ledger">
        <SampleNotice label={sample.label}/>
        <dl className="admin-records-details allocation-card-body allocation-ledger-metadata">
            <div><dt>Months</dt><dd>{sample.months.join(', ')}</dd></div>
            <div><dt>{month}</dt><dd>{statuses[sample.status] ?? sample.status}</dd></div>
            {sample.approvalReference && <div><dt>Reference</dt><dd>{sample.approvalReference}</dd></div>}
        </dl>
        {sample.items.length > 0 && <>
            <AllocationLines ledger rows={sample.items} headingId={headingId} caption={'Ledger entries for ' + month}
                paginationKey={sample}/>
            <OrganizationRollups rollups={sample.rollups} period={sample}/>
        </>}
    </section>;
}

export function SamplePostingAction({ query, handleSessionError, onUpdated }) {
    const mutationLock = useRef(false);
    const [confirming, setConfirming] = useState(false);
    const [pending, setPending] = useState(false);

    async function submit() {
        if (mutationLock.current) return;
        mutationLock.current = true;
        setPending(true);
        try {
            await costAllocationApi.postSampleMonth(query.id, query.month);
            setConfirming(false);
            onUpdated(query);
        } catch (failure) {
            if (!handleSessionError(failure)) {
                setConfirming(false);
                onUpdated(query, failure.message || 'Could not confirm the posting. Check the ledger before retrying.');
            }
        } finally {
            mutationLock.current = false;
            setPending(false);
        }
    }

    return <>
        {confirming ? <>
            <p>Save the allocation for {query.month}.</p>
            <div className="allocation-row-actions">
                <button type="button" className="admin-records-button admin-records-primary" disabled={pending}
                    onClick={submit}>Confirm posting</button>
                <button type="button" className="admin-records-button" disabled={pending}
                    onClick={() => setConfirming(false)}>Cancel</button>
            </div>
        </> : <button type="button" className="admin-records-button admin-records-primary"
            onClick={() => setConfirming(true)}>Post Month</button>}
    </>;
}

export function LedgerDetails({ query, ledger, canManage, handleSessionError, onUpdated, onRetry }) {
    const ledgerHeading = useId();
    const mutationLock = useRef(false);
    const [operation, setOperation] = useState(null);
    const actions = ledger?.data?.actions;
    const availableAction = canManage && (actions?.post === true ? monthActions.post : actions?.close === true ? monthActions.close : null);
    const current = operation?.query === query ? operation : null;
    const confirming = current?.action === availableAction && !current.error;
    const canExplain = ledger?.data && !availableAction && ledger.data.status !== 'closed' && !ledger.data.legacy;
    let prerequisite;
    if (canExplain) {
        prerequisite = actions?.reason || (canManage
            ? 'Posting requires a completed month, verified costs, reconciled allocations and a Finance-approved policy.'
            : 'An IT Admin with settings access can post or close an eligible month.');
    }

    async function updateMonth() {
        if (!confirming || !availableAction || mutationLock.current) return;
        mutationLock.current = true;
        setOperation({ query, action: availableAction, pending: true });
        try {
            await availableAction.write(query.id, query.month);
            setOperation({ query, message: availableAction.success });
            onUpdated();
        } catch (error) {
            if (!handleSessionError(error)) {
                setOperation({ query, error: error.message || 'The month change could not be confirmed. Check the ledger before retrying.' });
                onRetry();
            }
        } finally {
            mutationLock.current = false;
        }
    }

    if (!query) return <p className="allocation-card-body">Choose a subscription and allocation month to review saved ledger entries and posting readiness.</p>;
    return <section className="allocation-ledger-details" aria-labelledby={ledgerHeading}
        aria-busy={Boolean(!ledger || current?.pending) || undefined}>
        <div className="admin-records-header">
            <h3 id={ledgerHeading}>Selected subscription</h3>
            {ledger?.data && <span className="admin-records-status-badge">{ledgerStatuses[ledger.data.status]}</span>}
        </div>
        {!ledger && <p className="allocation-status" role="status">Loading official ledger&hellip;</p>}
        {ledger?.error && <AllocationRequestError error={ledger.error} subject="the monthly ledger"
            retry={onRetry}/>}
        {ledger?.data && (ledger.data.items.length || ledger.data.postingId != null
            ? <>
                <dl className="admin-records-details allocation-card-body allocation-ledger-metadata">
                    <div><dt>Allocation month</dt><dd>{query.month}</dd></div>
                    {ledger.data.postingId != null && <div><dt>Posting ID</dt><dd>#{ledger.data.postingId}</dd></div>}
                    <div><dt>Approval reference</dt><dd>{ledger.data.approvalReference ?? 'Not recorded'}</dd></div>
                    {ledger.data.postedBy != null && <div><dt>Posted by</dt><dd>User #{ledger.data.postedBy}</dd></div>}
                    <div><dt>Posted at</dt><dd>{ledger.data.postedAt ? <RecordedAt value={ledger.data.postedAt}/> : 'Not recorded'}</dd></div>
                    {ledger.data.closedBy != null && <div><dt>Closed by</dt><dd>User #{ledger.data.closedBy}</dd></div>}
                    {ledger.data.closedAt && <div><dt>Closed at</dt><dd><RecordedAt value={ledger.data.closedAt}/></dd></div>}
                </dl>
                {ledger.data.legacy && <p className="allocation-card-body">These legacy entries have no recorded posting approval.
                    Ask Finance to review the original evidence.</p>}
                {ledger.data.isOfficial === false && !ledger.data.legacy && <p className="allocation-card-body">
                    {ledger.data.isDemo ? 'Ledger entries for this month.'
                        : 'This month has no verified official posting. Review its approval reference and saved ledger lines.'}
                </p>}
                {ledger.data.items.length > 0 && <AllocationLines ledger rows={ledger.data.items} headingId={ledgerHeading}
                    caption={'Ledger entries for ' + query.month} paginationKey={ledger.data}/>}
                {!ledger.data.items.length && <p className="allocation-card-body">This month record has no saved allocation lines.</p>}
                <OrganizationRollups rollups={ledger.data.rollups} period={ledger.data}/>
            </> : !prerequisite && <p className="allocation-card-body">No ledger entries have been posted for {query.month}.</p>)}
        {prerequisite && <p className="allocation-card-body allocation-prerequisite" role="note">{expenseText(prerequisite)}</p>}
        {ledger?.data?.sample && <SampleLedger sample={ledger.data.sample} month={query.month} headingId={ledgerHeading}/>}
        {current?.message && <p className="allocation-status" role="status">{expenseText(current.message)}</p>}
        {current?.error && <p className="allocation-status" role="alert">{expenseText(current.error)}</p>}
        {availableAction && <div className="allocation-card-body">
            {confirming ? <>
                <p>{availableAction.description} Month: {query.month}.</p>
                <div className="allocation-row-actions">
                    <button type="button" className="admin-records-button admin-records-primary" disabled={current.pending}
                        onClick={updateMonth}>{availableAction.confirm}</button>
                    <button type="button" className="admin-records-button" disabled={current.pending}
                        onClick={() => setOperation(null)}>Cancel</button>
                </div>
            </> : <button type="button" className="admin-records-button admin-records-primary" disabled={current?.pending}
                onClick={() => setOperation({ query, action: availableAction })}>{availableAction.label}</button>}
        </div>}
    </section>;
}

export function CostAllocationResults({ preview, subscription, retry }) {
    const previewHeading = useId();

    return <section className="allocation-preview" aria-labelledby={previewHeading} aria-busy={!preview || undefined}>
        <h2 id={previewHeading} className="admin-sr-only">Monthly allocation preview</h2>
        {!preview && <p className="allocation-status" role="status">Calculating allocation&hellip;</p>}
        {preview?.error && <AllocationRequestError error={preview.error} subject="the allocation preview" retry={retry}/>}
        {preview?.data && <AllocationPreviewContent data={preview.data} subscription={subscription} headingId={previewHeading}/>}
    </section>;
}
