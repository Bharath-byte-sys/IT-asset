import {
    BadgeCheck, CalendarClock, ClipboardCheck, CreditCard, Package, TriangleAlert, Users,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceAmount, formatFinanceMoney } from '../finance/finance-presentation.js';
import { allocationMethods, subscriptionLabel } from './allocation-presentation.js';

const buckets = {
    allocated: 'Allocated',
    unused: 'Unallocated',
    pending: 'Pending reservation',
    unattributed: 'Attribution unavailable',
};
const columns = ['Department', 'Division', 'BUH', 'Allocation method', 'Cost component', 'Amount'];
const columnsWithCostCenters = [...columns.slice(0, 3), 'Cost Center', ...columns.slice(3)];
const demoColumns = ['BUH', 'Division', 'Department', 'Cost Center', 'Seats', 'Allocation percentage',
    'Allocation method', 'Cost component', 'Amount', 'Currency'];
const rollupColumns = ['Organization', 'Allocated expenditure'];
const demoRollupColumns = ['Organization', 'Simulated allocated cost'];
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
    ORGANIZATION_HISTORY_UNAVAILABLE: 'Review the effective department, division and BUH for the assigned employees.',
    DEDICATED_DEPARTMENT_UNAVAILABLE: 'Assign the owning department in All Subscriptions before using a dedicated rule.',
    INVALID_RULE_DEPARTMENTS: 'Review the saved rule targets and their department records.',
    INVALID_RULE_PERCENTAGES: 'Review the department percentages in Saved allocation rules.',
    MANUAL_ALLOCATION_MISMATCH: 'Compare the saved rule amounts with the recognized cost in the recorded source currency.',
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
        <p>{error.message || 'Could not load ' + subject + '.'}</p>
        <button type="button" className="admin-records-button" onClick={retry}>Retry</button>
    </div>;
}

function AllocationLines({ rows, headingId, caption, paginationKey, demo = false }) {
    const withCostCenters = !demo && rows.some(line => line.costCenterId != null || line.costCenterCode || line.costCenterName);
    const headings = demo ? demoColumns : withCostCenters ? columnsWithCostCenters : columns;
    return <AdminDataTable headingId={headingId} columns={headings}
        className={demo ? 'allocation-demo-line-table' : 'allocation-line-table'}
        caption={caption} paginationKey={paginationKey}>
        {rows.map((line, index) => {
            const department = optionalName(line.departmentName, line.departmentId, 'Department');
            const division = optionalName(line.divisionName, line.divisionId, 'Division');
            const buh = optionalName(line.buhName, line.buhId, 'BUH');
            const center = optionalName(
                [line.costCenterName, line.costCenterCode].filter(Boolean).join(' / '), line.costCenterId, 'Cost Center',
            );
            return <tr key={line.id ?? index}>
                {demo ? <>
                    <td>{buh}</td><td>{division}</td><td>{department}</td><td>{center}</td>
                    <td>{line.seatCount ?? unavailable}</td>
                    <td>{line.allocationPercentage != null ? line.allocationPercentage + '%' : unavailable}</td>
                </> : <>
                    <td>{department}</td><td>{division}</td><td>{buh}</td>
                    {withCostCenters && <td>{center}</td>}
                </>}
                <td>{allocationMethods[line.method] ?? unavailable}</td>
                <td>{buckets[line.bucket] ?? 'Unavailable'}</td>
                <td>{demo ? formatFinanceAmount(line.amount) ?? 'Unavailable' : money(line.currency, line.amount)}</td>
                {demo && <td>{line.currency ?? unavailable}</td>}
            </tr>;
        })}
    </AdminDataTable>;
}

function OrganizationRollup({ label, rows, period, demo }) {
    const heading = useId();
    return <details className="allocation-rollups">
        <summary id={heading}>{label} cost distribution</summary>
        {rows.length > 0 ? <AdminDataTable headingId={heading} columns={demo ? demoRollupColumns : rollupColumns}
            className="allocation-rollup-table" paginationKey={period}>
            {rows.map(({ id, name, currency, amount }) => <tr key={id + '-' + currency}>
                <td>{optionalName(name, id, label)}</td><td>{money(currency, amount)}</td>
            </tr>)}
        </AdminDataTable> : <p className="allocation-card-body">No simulated allocated cost for this level.</p>}
    </details>;
}

function OrganizationRollups({ rollups, period, demo }) {
    return organizationLevels.map(([key, label]) => {
        const rows = rollups?.[key] ?? [];
        if (!rows.length && (!demo || key === 'costCenters')) return null;
        return <OrganizationRollup key={key} label={label} rows={rows} period={period} demo={demo}/>;
    });
}

function AllocationStat({ label, value, icon: Icon }) {
    return <div className="allocation-stat">
        <dt><span className="allocation-stat-icon"><Icon size={20} strokeWidth={1.75} aria-hidden="true"/></span>{label}</dt>
        <dd>{value}</dd>
    </div>;
}

function SeatSummary({ snapshot, demo }) {
    const metrics = { ...snapshot, assigned: snapshot?.allocated };
    return <dl className="allocation-stats allocation-seats"
        aria-label={demo ? 'Current license snapshot' : 'Recorded license snapshot'}>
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
        <div className="admin-records-header"><h3 id={heading}>{label} Expenditure</h3></div>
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
        }) : <p className="allocation-card-body">No allocated expenditure for this level.</p>}
    </section>;
}

function ExpenditureCharts({ rollups }) {
    return <div className="allocation-charts" role="group" aria-label="Organizational Expenditure">
        {organizationLevels.slice(0, 3).map(([key, label]) =>
            <ExpenditureChart key={key} label={label} rows={rollups?.[key] ?? []}/>)}
    </div>;
}

function DemoFinancialMetrics({ data }) {
    const currency = data.totals[0]?.currency;
    return <dl className="admin-records-details allocation-totals" aria-label="Simulated cost details">
        {data.metrics.monthlyCostPerSeat != null && <div>
            <dt>Monthly cost per purchased seat</dt><dd>{money(currency, data.metrics.monthlyCostPerSeat)}</dd>
        </div>}
        <div><dt>Annualized recurring cost</dt><dd>{money(currency, data.metrics.annualizedRecurringCost)}</dd></div>
    </dl>;
}

function CostSummary({ total, demo }) {
    return <section className="allocation-currency" aria-label={total.currency ? total.currency + ' totals' : 'Cost totals'}>
        <dl className="allocation-stats allocation-costs">
            {amountCards.map(([key, label, icon]) => <AllocationStat key={key}
                label={demo && key === 'recognizedAmount' ? 'Simulated Monthly Cost' : label}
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

function PoolFinancialInfo({ financial, demo }) {
    if (!financial) return <span className="allocation-muted">No verified pool-level price</span>;
    return <div className="allocation-pool-finance">
        {financial.monthlyEquivalent != null && <strong>{money(financial.currency, financial.monthlyEquivalent)} monthly equivalent</strong>}
        {financial.monthlyCostPerSeat != null && <span>{money(financial.currency, financial.monthlyCostPerSeat)} per priced seat</span>}
        {financial.pricedQuantity != null && <span>{seatNumber(financial.pricedQuantity)} priced seats</span>}
        {demo ? <small>Simulated</small> : <small>
            {financial.periodId != null && <>Financial period #{financial.periodId}</>}
            {financial.periodId != null && financial.effectiveFrom && <> · </>}
            {financial.effectiveFrom}
            {financial.effectiveFrom && financial.effectiveTo && <> – {financial.effectiveTo}</>}
        </small>}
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

function PoolBreakdown({ snapshot, demo }) {
    const heading = useId();
    const evidence = useId();
    const pools = snapshot?.pools ?? [];
    const total = { ...snapshot, assigned: snapshot?.allocated };
    const unavailableMessage = demo ? 'Current pool capacity is unavailable.' : 'Recorded pool capacity for this date is unavailable.';
    const description = snapshot?.asOf
        ? (demo ? 'Current seat counts as of ' : 'Recorded seat counts as of ') + snapshot.asOf + ' UTC.'
        : unavailableMessage;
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
                    <td><PoolFinancialInfo financial={pool.financial} demo={demo}/></td>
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

export function AllocationPreviewContent({ data, subscription, headingId }) {
    const linesId = useId();
    const demo = data.mode === 'demo_snapshot';
    const month = data.month ?? data.asOf?.slice(0, 7);
    const snapshot = Array.isArray(data.seatSnapshot?.pools) ? data.seatSnapshot : null;
    const costTotals = data.totals.length ? data.totals : [{}];
    return <>
        <div className="allocation-preview-period">
            <p><strong>{subscriptionLabel(subscription)}</strong> &middot; <time dateTime={month}>{month}</time></p>
            <span className="admin-records-status-badge">{demo ? 'Simulated \u00b7 Demo Preview' : 'Recorded Data'}</span>
            {!demo && (data.isDemo || subscription.isDemo) && <span className="admin-records-status-badge">Demo purchase</span>}
        </div>
        <SeatSummary snapshot={snapshot} demo={demo}/>
        {costTotals.map(total => <CostSummary key={total.currency ?? 'unavailable'} total={total} demo={demo}/>)}
        {!data.totals.length && <p className="allocation-status">No recognized cost is available for this month.</p>}
        <PoolBreakdown snapshot={snapshot} demo={demo}/>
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
        <ExpenditureCharts rollups={data.rollups}/>
        <details className="admin-records-card allocation-rollups">
            <summary id={linesId}>Allocation breakdown</summary>
            <p className="allocation-card-body allocation-muted">{demo
                ? 'Current license assignments are applied to a hypothetical full month.'
                : 'Recurring costs use calendar days and pre-tax amounts in the recorded currency. One-time charges are excluded.'}</p>
            {demo && data.metrics && <DemoFinancialMetrics data={data}/>}
            {data.lines.length
                ? <AllocationLines rows={data.lines} headingId={linesId} paginationKey={data} demo={demo}
                    caption={demo ? 'Simulated allocation by organization and cost component' : 'Preview allocation by organization and cost component'}/>
                : <p className="allocation-card-body" aria-describedby={headingId}>No allocation lines are available.</p>}
            {(data.rollups?.costCenters?.length ?? 0) > 0 && <OrganizationRollup label="Cost Center"
                rows={data.rollups.costCenters} period={data} demo={demo}/>}
        </details>
    </>;
}

function ApprovalNotice({ month }) {
    return <div className="allocation-approval" role="note">
        <TriangleAlert size={19} aria-hidden="true"/>
        <div>
            <strong>Accounting approval pending</strong>
            <p>{month ? 'No ledger entries have been posted for ' + month + '.' : 'Posting and month closing are unavailable.'}</p>
        </div>
    </div>;
}

export function AllocationLedger({ query, handleSessionError, demo = false }) {
    const ledgerHeading = useId();
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);

    useEffect(() => {
        if (!query) return;
        const controller = new AbortController();
        void costAllocationApi.ledger(query.id, query.month, controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ query, attempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ query, attempt, error });
        });
        return () => controller.abort();
    }, [handleSessionError, attempt, query]);

    const ledger = result?.query === query && result.attempt === attempt ? result : null;

    return <section className="admin-records-card allocation-panel" aria-labelledby={ledgerHeading}
        aria-busy={Boolean(query && !ledger) || undefined}>
        <div className="admin-records-header">
            <h2 id={ledgerHeading}>Official Ledger</h2>
            {ledger?.data && <span className="admin-records-status-badge">{ledgerStatuses[ledger.data.status]}</span>}
        </div>
        {!query && <ApprovalNotice/>}
        {demo && query && <p className="allocation-card-body allocation-muted">Recorded entries for the selected month.</p>}
        {query && !ledger && <p className="allocation-status" role="status">Loading official ledger&hellip;</p>}
        {ledger?.error && <AllocationRequestError error={ledger.error} subject="the monthly ledger"
            retry={() => setAttempt(value => value + 1)}/>}
        {ledger?.data && (ledger.data.items.length
            ? <>
                <dl className="admin-records-details allocation-card-body allocation-ledger-metadata">
                    <div><dt>Allocation month</dt><dd>{query.month}</dd></div>
                    {ledger.data.approvalReference && <div><dt>Approval reference</dt><dd>{ledger.data.approvalReference}</dd></div>}
                    {ledger.data.postedAt && <div><dt>Posted date</dt><dd>
                        <time dateTime={ledger.data.postedAt}>{ledger.data.postedAt.slice(0, 10)}</time>
                    </dd></div>}
                    {ledger.data.closedAt && <div><dt>Closed date</dt><dd>
                        <time dateTime={ledger.data.closedAt}>{ledger.data.closedAt.slice(0, 10)}</time>
                    </dd></div>}
                </dl>
                <AllocationLines rows={ledger.data.items} headingId={ledgerHeading} caption={'Ledger entries for ' + query.month}
                    paginationKey={ledger.data}/>
                <OrganizationRollups rollups={ledger.data.rollups} period={ledger.data}/>
            </> : ledger.data.status === 'unposted'
                ? <ApprovalNotice month={query.month}/>
                : <p className="allocation-card-body">No expenditure entries for {query.month}.</p>)}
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
