import { useId } from 'react';
import { ArrowRight, BarChart3, CalendarClock, CreditCard, PieChart } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { Pagination } from '../../components/common/Pagination.jsx';
import { usePagination } from '../../components/common/usePagination.js';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { licensePercentageLabel } from '../licenses/license-metric-presentation.js';
import { dashboardStatusLabel } from './StaffDashboardFilters.jsx';

const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const cardinal = new Intl.NumberFormat('en-IN');

export function formatDashboardCount(value) {
    return Number.isFinite(value) ? cardinal.format(value) : null;
}

export function formatDashboardDate(date) {
    const utc = Date.parse(date + 'T00:00:00Z');
    return Number.isFinite(utc) ? dateFormat.format(utc) : 'Unavailable';
}

export function formatDashboardPeriod({ from, to } = {}) {
    return from && to ? formatDashboardDate(from) + ' to ' + formatDashboardDate(to) : null;
}

function formatMonth(month) {
    const utc = Date.parse(month + '-01T00:00:00Z');
    return Number.isFinite(utc) ? monthFormat.format(utc) : month;
}

export function Panel({ title, description, to, linkLabel = 'View report', children, headingId }) {
    const generated = useId();
    const heading = headingId ?? generated;
    return <section className="admin-overview__panel" aria-labelledby={heading}>
        <header className="admin-overview__panel-header">
            <div>
                <h2 id={heading}>{title}</h2>
                {description && <p>{description}</p>}
            </div>
            {to && <Link to={to} className="admin-overview__panel-link">
                {linkLabel}<ArrowRight size={16} aria-hidden="true"/>
            </Link>}
        </header>
        {children}
    </section>;
}

function NoChartData({ icon: Icon, children }) {
    return <div className="admin-overview__empty">
        <span className="admin-overview__empty-icon"><Icon size={19} strokeWidth={1.65} aria-hidden="true"/></span>
        <p>{children}</p>
    </div>;
}

export function MoneyValues({ rows, amountKey = 'amount', empty = 'None recorded' }) {
    const values = (rows ?? []).flatMap(row => {
        const value = formatFinanceMoney(row.currency, row[amountKey]);
        return value ? [{ currency: row.currency, value }] : [];
    });
    return values.length ? <span className="admin-overview__money-values">
        {values.map(({ currency, value }) => <span key={currency}>{value}</span>)}
    </span> : empty;
}

function FinanceFigures({ financial, expenditure }) {
    const invoicePeriod = formatDashboardPeriod(financial.invoicePeriod);
    return <Panel title="Subscription costs and expenditure"
        description="Contract figures use current terms. Invoice and ledger figures use their recorded dates.">
        <dl className="admin-overview__breakdown admin-overview__financial-figures">
            <div>
                <dt>Recorded invoice expenditure{invoicePeriod && <small>{invoicePeriod}</small>}</dt>
                <dd><MoneyValues rows={financial.invoiceByCurrency}/></dd>
            </div>
            <div><dt>Current contractual recurring cost</dt>
                <dd><MoneyValues rows={financial.recurringByCurrency} amountKey="contractualRecurringCost"/></dd></div>
            <div><dt>Current one-time contract costs</dt><dd><MoneyValues rows={financial.oneTimeByCurrency}/></dd></div>
            <div><dt>Forecast cost for upcoming renewals</dt><dd><MoneyValues rows={financial.forecastByCurrency}/></dd></div>
            <div><dt>Estimated current unused license cost</dt><dd><MoneyValues rows={financial.unusedLicenseByCurrency}/></dd></div>
            {expenditure.status === 'forbidden' ? <div><dt>Approved expenditure</dt><dd>Access restricted</dd></div> : <>
                <div><dt>Total approved expenditure</dt><dd><MoneyValues rows={expenditure.byCurrency}/></dd></div>
                <div><dt>Allocated expenditure</dt><dd><MoneyValues rows={expenditure.byCurrency} amountKey="allocatedAmount"/></dd></div>
                <div><dt>Pending reservation expenditure</dt><dd><MoneyValues rows={expenditure.byCurrency} amountKey="pendingAmount"/></dd></div>
                <div><dt>Unused capacity expenditure</dt><dd><MoneyValues rows={expenditure.byCurrency} amountKey="unusedAmount"/></dd></div>
                <div><dt>Unattributed expenditure</dt><dd><MoneyValues rows={expenditure.byCurrency} amountKey="unattributedAmount"/></dd></div>
            </>}
        </dl>
        {financial.missingPeriodCount > 0 && <p className="admin-overview__data-status">
            {financial.missingPeriodCount} active subscriptions without a usable financial period
        </p>}
        {financial.excludedDemoCount > 0 && <p className="admin-overview__data-status">
            {financial.excludedDemoCount} demo purchases excluded
        </p>}
    </Panel>;
}

export function StaffDashboardFinancials({ financial, expenditure }) {
    return financial.status === 'forbidden'
        ? <Panel title="Subscription costs and expenditure"><NoChartData icon={CreditCard}>
            Your account does not have access to these financial measures.
        </NoChartData></Panel>
        : <FinanceFigures financial={financial} expenditure={expenditure}/>;
}

const expenditureDimensions = [
    { key: 'monthly', title: 'Monthly subscription expenditure', report: 'monthly-cost-trends' },
    { key: 'buhs', title: 'BUH-wise expenditure', report: 'buh-expenditure', scope: 'buhId' },
    { key: 'divisions', title: 'Division-wise expenditure', report: 'division-expenditure', scope: 'divisionId' },
    { key: 'departments', title: 'Department-wise expenditure', report: 'department-expenditure', scope: 'departmentId' },
    { key: 'vendors', title: 'Vendor-wise expenditure', report: 'vendor-expenditure', scope: 'vendorId' },
    { key: 'categories', title: 'Subscription category-wise expenditure', report: 'category-expenditure' },
];

function ExpenseBars({ currency, rows, rowLink }) {
    const amounts = rows.map(row => Number(row.amount));
    const largest = Math.max(0, ...amounts.filter(Number.isFinite).map(Math.abs));
    return <div className="admin-overview__bar-group">
        <h3>{currency}</h3>
        <ul className="admin-overview__bars">
            {rows.map((row, index) => {
                const label = row.month ? formatMonth(row.month) : row.name;
                const to = rowLink?.(row);
                const amount = amounts[index];
                const width = largest && Number.isFinite(amount) ? Math.abs(amount) * 100 / largest : 0;
                return <li key={row.id ?? row.month ?? index}>
                    <div className="admin-overview__bar-label">
                        {to ? <Link to={to}>{label}</Link> : <span>{label}</span>}
                        <strong>{formatFinanceMoney(currency, row.amount) ?? 'Unavailable'}</strong>
                    </div>
                    <div className="admin-overview__bar-track" aria-hidden="true">
                        <span data-direction={amount < 0 ? 'negative' : 'positive'} style={{ width: width + '%' }}/>
                    </div>
                </li>;
            })}
        </ul>
    </div>;
}

function ExpenditurePanel({ definition, expenditure, destinations }) {
    const { key, title, report, scope } = definition;
    const byCurrency = new Map();
    for (const row of expenditure[key] ?? []) {
        if (!byCurrency.has(row.currency)) byCurrency.set(row.currency, []);
        byCurrency.get(row.currency).push(row);
    }
    const currencies = [...byCurrency.keys()].sort();
    const restricted = expenditure.status === 'forbidden';
    const to = restricted ? null : destinations.report(report);
    const rowLink = scope ? row => row.id != null ? destinations.report(report, { [scope]: row.id }) : null : undefined;
    return <Panel title={title} to={to}>
        {restricted ? <NoChartData icon={BarChart3}>Your account does not have access to approved expenditure.</NoChartData>
            : currencies.length ? currencies.map(currency =>
                <ExpenseBars key={currency} currency={currency} rows={byCurrency.get(currency)} rowLink={rowLink}/>)
                : <NoChartData icon={BarChart3}>No approved expenditure postings match this selection.</NoChartData>}
    </Panel>;
}

function CapacityBar({ assigned, pending, available }) {
    return <div className="admin-overview__capacity-bar" aria-hidden="true">
        {[[assigned, 'assigned'], [pending, 'pending'], [available, 'available']].map(([seats, kind]) =>
            seats > 0 && <span key={kind} data-capacity={kind} style={{ flexGrow: seats }}/>)}
    </div>;
}

function LicenseUtilization({ license, destinations }) {
    const { assigned, pending, occupied, available, purchased, utilization, unallocatedPercentage, items = [] } = license ?? {};
    const restricted = license?.status === 'forbidden' || assigned == null;
    const rows = usePagination(items);
    return <Panel title="License utilization percentage" to={restricted ? null : destinations.pools} linkLabel="View license pools"
        description="Current eligible pools. Assigned licenses and pending reservations both occupy capacity.">
        {restricted ? <NoChartData icon={PieChart}>Your account does not have access to license metrics.</NoChartData> : <>
            {purchased > 0 ? <CapacityBar {...{ assigned, pending, available }}/>
                : <NoChartData icon={PieChart}>No eligible purchased capacity matches this selection.</NoChartData>}
            <dl className="admin-overview__breakdown">
                {[
                    ['Assigned seats', formatDashboardCount(assigned), 'assigned'],
                    ['Pending reservations', formatDashboardCount(pending), 'pending'],
                    ['Occupied seats', formatDashboardCount(occupied)],
                    ['Available seats', formatDashboardCount(available), 'available'],
                    ['Assigned utilization', licensePercentageLabel(utilization, purchased)],
                    ['Unallocated capacity', licensePercentageLabel(unallocatedPercentage, purchased)],
                ].map(([label, value, kind]) => <div key={label}>
                    <dt>{kind && <span className="admin-overview__capacity-dot" data-capacity={kind} aria-hidden="true"/>}{label}</dt>
                    <dd>{value ?? 'Unavailable'}</dd>
                </div>)}
            </dl>
            {items.length > 0 && <div className="admin-overview__bar-group">
                <h3>By subscription</h3>
                <ul className="admin-overview__bars">
                    {rows.items.map(item => <li key={item.subscriptionId}>
                        <div className="admin-overview__bar-label">
                            <span>{item.subscriptionName}</span>
                            <strong>{licensePercentageLabel(item.utilization, item.purchased) ?? 'Unavailable'}</strong>
                        </div>
                        <CapacityBar assigned={item.assigned} pending={item.pending} available={item.available}/>
                        <p className="admin-overview__data-status">
                            {item.assigned} assigned · {item.pending} pending · {item.available} available
                        </p>
                    </li>)}
                </ul>
                <Pagination pagination={rows} label="License utilization pages"/>
            </div>}
        </>}
    </Panel>;
}

function RenewalSchedule({ renewals, to }) {
    const heading = useId();
    const items = renewals.items ?? [];
    const rows = usePagination(items);
    return <Panel title="Upcoming renewal schedule" headingId={heading} description="Future dates recorded for the current portfolio selection."
        to={renewals.status === 'forbidden' ? null : to} linkLabel="View renewals">
        {renewals.status === 'forbidden' ? <NoChartData icon={CalendarClock}>Your account does not have access to renewals.</NoChartData>
            : items.length ? <AdminDataTable columns={['Subscription', 'Vendor', 'Renewal date', 'Days left', 'Status']}
                headingId={heading} caption="Upcoming renewal schedule" scrollClassName="admin-overview__table-wrap"
                regionLabel="Renewal schedule" serverPagination={rows}>
                {rows.items.map((item) => <tr key={item.termId ?? item.subscriptionId}>
                    <th scope="row">{item.subscriptionName}
                        {item.isDemo && <small className="admin-overview__renewal-demo">Demo</small>}
                    </th>
                    <td>{item.vendorName}</td>
                    <td><time dateTime={item.renewalDate}>{formatDashboardDate(item.renewalDate)}</time></td>
                    <td>{formatDashboardCount(item.daysUntilRenewal) ?? 'Unavailable'}</td>
                    <td>{dashboardStatusLabel(item.renewalStatus)}</td>
                </tr>)}
            </AdminDataTable> : <NoChartData icon={CalendarClock}>No upcoming renewal dates match this selection.</NoChartData>}
    </Panel>;
}

export function StaffDashboardCharts({ charts, destinations }) {
    return <div className="admin-overview__panels">
        {expenditureDimensions.map(definition => <ExpenditurePanel key={definition.key}
            definition={definition} expenditure={charts.expenditure} destinations={destinations}/>)}
        <LicenseUtilization license={charts.license} destinations={destinations}/>
        <RenewalSchedule renewals={charts.renewals} to={destinations.schedule}/>
    </div>;
}
