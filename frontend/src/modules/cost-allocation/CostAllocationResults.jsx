import { BadgeCheck, CalendarClock, CircleHelp, ClipboardCheck, CreditCard, Package } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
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
const rollupColumns = ['Organization level', 'Organization', 'Allocated expenditure'];
const demoRollupColumns = ['Organization', 'Simulated allocated cost'];
const organizationLevels = [['departments', 'Department'], ['divisions', 'Division'], ['buhs', 'BUH']];
const ledgerStatuses = { unposted: 'Unposted', posted: 'Posted', closed: 'Closed and locked' };
const amounts = [
    ['recognizedAmount', 'Monthly recognized cost', 'Monthly Subscription Cost', CreditCard],
    ['allocatedAmount', 'Allocated amount', 'Allocated Cost', BadgeCheck],
    ['unusedAmount', 'Unallocated amount', 'Unused License Cost', Package],
    ['pendingAmount', 'Pending reservation amount', 'Pending Reservation Cost', CalendarClock],
    ['unattributedAmount', 'Attribution unavailable', 'Unattributed Cost', CircleHelp],
];
const seats = [
    ['purchased', 'Purchased seats'], ['allocated', 'Allocated seats'], ['available', 'Available seats'],
    ['pending', 'Pending reservations'], ['unattributed', 'Unattributed assigned seats'],
];
const unavailable = '\u2014';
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
    const withCostCenters = !demo && rows.some(line => line.costCenterId != null);
    const headings = demo ? demoColumns : withCostCenters ? columnsWithCostCenters : columns;
    return <AdminDataTable headingId={headingId} columns={headings}
        className={demo ? 'allocation-demo-line-table' : 'allocation-line-table'}
        caption={caption} paginationKey={paginationKey}>
        {rows.map((line, index) => {
            const department = optionalName(line.departmentName, line.departmentId, 'Department');
            const division = optionalName(line.divisionName, line.divisionId, 'Division');
            const buh = optionalName(line.buhName, line.buhId, 'BUH');
            const center = line.costCenterId == null ? unavailable
                : optionalName([line.costCenterName, line.costCenterCode].filter(Boolean).join(' / '), line.costCenterId, 'Cost Center');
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

function DemoRollup({ label, rows, period }) {
    const heading = useId();
    return <details className="allocation-rollups">
        <summary id={heading}>{label} cost distribution</summary>
        {rows.length > 0 ? <AdminDataTable headingId={heading} columns={demoRollupColumns}
            className="allocation-rollup-table" paginationKey={period}>
            {rows.map(({ id, name, currency, amount }) => <tr key={id + '-' + currency}>
                <td>{optionalName(name, id, label)}</td><td>{money(currency, amount)}</td>
            </tr>)}
        </AdminDataTable> : <p className="allocation-card-body">No simulated allocated cost for this level.</p>}
    </details>;
}

function OrganizationRollups({ rollups, period, demo }) {
    const heading = useId();
    if (demo) return organizationLevels.map(([key, label]) =>
        <DemoRollup key={key} label={label} rows={rollups?.[key] ?? []} period={period}/>);
    const rows = organizationLevels.flatMap(([key, level]) =>
        (rollups?.[key] ?? []).map(row => ({ ...row, level })));
    if (!rows.length) return null;
    return <details className="allocation-rollups">
        <summary id={heading}>Department, division and BUH totals</summary>
        <AdminDataTable headingId={heading} columns={rollupColumns} className="allocation-rollup-table" paginationKey={period}>
            {rows.map(({ id, level, name, currency, amount }) => <tr key={level + '-' + id + '-' + currency}>
                <td>{level}</td><td>{optionalName(name, id, level)}</td><td>{money(currency, amount)}</td>
            </tr>)}
        </AdminDataTable>
    </details>;
}

function DemoMetrics({ data }) {
    const currency = data.totals[0]?.currency;
    return <dl className="admin-records-details allocation-totals" aria-label="Current license snapshot">
        {seats.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{data.seats[key] ?? unavailable}</dd></div>)}
        {data.metrics.monthlyCostPerSeat != null && <div>
            <dt>Monthly cost per purchased seat</dt><dd>{money(currency, data.metrics.monthlyCostPerSeat)}</dd>
        </div>}
        <div><dt>Annualized recurring cost</dt><dd>{money(currency, data.metrics.annualizedRecurringCost)}</dd></div>
    </dl>;
}

export function AllocationPreviewContent({ data, subscription, headingId }) {
    const linesId = useId();
    const demo = data.mode === 'demo_snapshot';
    return <>
        <div className="allocation-card-body allocation-preview-summary">
            <p>{subscriptionLabel(subscription)} &middot; {demo ? data.asOf + ' UTC' : data.month}</p>
            {demo ? <>
                <p>{allocationMethods[data.method]} &middot; Current seat snapshot applied to a hypothetical full month.</p>
                <DemoMetrics data={data}/>
            </> : <p>Preview only. Recurring charges use calendar days and pre-tax amounts in the recorded currency. Pending reservations are shown separately. One-time charges are excluded.</p>}
            {!demo && (data.isDemo || subscription.isDemo) && <p className="admin-records-status-badge">Demo purchase</p>}
            {data.totals.map(total => <section key={total.currency} className="allocation-currency" aria-label={total.currency + ' totals'}>
                <h3>{total.currency}</h3>
                {demo ? <dl className="admin-overview__metrics allocation-demo-metrics">
                    {amounts.map(([key, , label, Icon]) => <DashboardStatCard key={key} label={label}
                        icon={Icon} value={money(total.currency, total[key])}/>)}
                    <DashboardStatCard label="Reconciliation Status" icon={ClipboardCheck} value={reconciliationLabel(total)}/>
                </dl> : <dl className="admin-records-details allocation-totals">
                    {amounts.map(([key, label]) => <div key={key}>
                        <dt>{label}</dt><dd>{money(total.currency, total[key])}</dd>
                    </div>)}
                    <div><dt>Reconciliation status</dt><dd>{reconciliationLabel(total)}</dd></div>
                </dl>}
            </section>)}
            {!data.totals.length && <p>No recognized cost is available for this month.</p>}
            {data.issues.length > 0 && <div className="allocation-issues">
                <h3>Attribution issues</h3>
                <ul>{data.issues.map((issue, index) => <li key={issue.code + '-' + index}>{issue.message}</li>)}</ul>
            </div>}
        </div>
        {data.lines.length ? <>
            <h3 id={linesId} className="allocation-breakdown-heading">Allocation breakdown</h3>
            <AllocationLines rows={data.lines} headingId={linesId} paginationKey={data} demo={demo}
                caption={demo ? 'Simulated allocation by organization and cost component' : 'Preview allocation by organization and cost component'}/>
        </> : <p className="allocation-card-body" aria-describedby={headingId}>No allocation lines are available.</p>}
        <OrganizationRollups rollups={data.rollups} period={data} demo={demo}/>
    </>;
}

export function AllocationLedger({ query, handleSessionError, demo = false }) {
    const ledgerHeading = useId();
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);

    useEffect(() => {
        const controller = new AbortController();
        void costAllocationApi.ledger(query.id, query.month, controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ query, attempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ query, attempt, error });
        });
        return () => controller.abort();
    }, [handleSessionError, attempt, query]);

    const ledger = result?.query === query && result.attempt === attempt ? result : null;

    return <section className="admin-records-card" aria-labelledby={ledgerHeading} aria-busy={!ledger || undefined}>
        <div className="admin-records-header">
            <div>
                <h2 id={ledgerHeading}>{demo ? 'Actual monthly ledger' : 'Monthly ledger'}</h2>
                {demo && <p>Recorded ledger for the selected subscription and snapshot month.</p>}
            </div>
            {ledger?.data && <span className="admin-records-status-badge">{ledgerStatuses[ledger.data.status]}</span>}
        </div>
        {!ledger && <p className="allocation-status" role="status">Loading monthly ledger&hellip;</p>}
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
            </> : <p className="allocation-card-body">
                {ledger.data.status === 'unposted' ? 'No approved expenditure has been posted for ' : 'No expenditure entries for '}
                {query.month}.
            </p>)}
    </section>;
}

export function CostAllocationResults({ query, subscription, handleSessionError }) {
    const previewHeading = useId();
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);

    useEffect(() => {
        const controller = new AbortController();
        void costAllocationApi.preview(query.id, query.month, controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ query, attempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ query, attempt, error });
        });
        return () => controller.abort();
    }, [handleSessionError, attempt, query]);

    const preview = result?.query === query && result.attempt === attempt ? result : null;

    return <>
        <section className="admin-records-card" aria-labelledby={previewHeading} aria-busy={!preview || undefined}>
            <div className="admin-records-header"><h2 id={previewHeading}>Monthly allocation preview</h2></div>
            {!preview && <p className="allocation-status" role="status">Calculating allocation&hellip;</p>}
            {preview?.error && <AllocationRequestError error={preview.error} subject="the allocation preview"
                retry={() => setAttempt(value => value + 1)}/>}
            {preview?.data && <AllocationPreviewContent data={preview.data} subscription={subscription} headingId={previewHeading}/>}
        </section>
        <AllocationLedger query={query} handleSessionError={handleSessionError}/>
    </>;
}
