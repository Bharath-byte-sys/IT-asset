import { useId } from 'react';
import { ArrowRight, BarChart3, CalendarClock, PieChart } from 'lucide-react';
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

function formatDashboardMonth(month) {
    const utc = Date.parse(month + '-01T00:00:00Z');
    return Number.isFinite(utc) ? monthFormat.format(utc) : month;
}

function Panel({ title, to, linkLabel = 'View report', children, headingId, className = '' }) {
    const generated = useId();
    const heading = headingId ?? generated;
    return <section className={'admin-overview__panel ' + className} aria-labelledby={heading}>
        <header className="admin-overview__panel-header">
            <h2 id={heading}>{title}</h2>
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

const expenditureDimensions = [
    { key: 'monthly', title: 'Monthly subscription expenses', report: 'monthly-cost-trends' },
    { key: 'buhs', title: 'BUH-wise expenses', report: 'buh-expenditure', scope: 'buhId' },
    { key: 'divisions', title: 'Division-wise expenses', report: 'division-expenditure', scope: 'divisionId' },
    { key: 'departments', title: 'Department-wise expenses', report: 'department-expenditure', scope: 'departmentId' },
    { key: 'vendors', title: 'Vendor-wise expenses', report: 'vendor-expenditure', scope: 'vendorId' },
    { key: 'categories', title: 'Subscription category-wise expenses', report: 'category-expenditure' },
];

function ExpenseBars({ currency, rows, rowLink }) {
    const amounts = rows.map(row => Number(row.amount));
    const largest = Math.max(0, ...amounts.filter(Number.isFinite).map(Math.abs));
    return <div className="admin-overview__bar-group">
        <h3>{currency}</h3>
        <ul className="admin-overview__bars">
            {rows.map((row, index) => {
                const label = row.month ? formatDashboardMonth(row.month) : row.name || 'Record #' + row.id;
                const to = rowLink?.(row);
                const amount = amounts[index];
                const width = largest && Number.isFinite(amount) ? Math.abs(amount) * 100 / largest : 0;
                return <li key={row.id ?? row.month ?? 'unassigned-' + index}>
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

function expenditureEmptyMessage(expenditure) {
    if (expenditure.source === 'sample') return 'Postings have no recorded attribution for this chart.';
    if (expenditure.status === 'ready') return 'Approved postings have no recorded attribution for this chart.';
    if (expenditure.emptyReason === 'no_financial_history') return 'No genuine financial history for this portfolio and date range.';
    if (expenditure.emptyReason === 'no_approved_postings') return 'No approved ledger postings for this selection.';
    return 'No approved expenses.';
}

function expenseGroups(rows = []) {
    const byCurrency = Map.groupBy(rows, row => row.currency);
    return [...byCurrency].sort(([left], [right]) => left.localeCompare(right));
}

function ExpenditurePanel({ definition, expenditure, destinations }) {
    const { key, title, report, scope } = definition;
    const postedGroups = expenseGroups(expenditure[key]);
    const directGroups = key === 'vendors' ? expenseGroups(expenditure.directVendors) : [];
    const restricted = expenditure.status === 'forbidden';
    const to = restricted || (directGroups.length > 0 && postedGroups.length === 0) ? null : destinations.report(report);
    const rowLink = scope ? row => row.id != null ? destinations.report(report, { [scope]: row.id }) : null : undefined;
    return <Panel title={title} to={to} className="admin-overview__expenditure">
        {restricted ? <NoChartData icon={BarChart3}>Your account does not have access to approved expenses.</NoChartData>
            : postedGroups.length || directGroups.length ? <>
                {postedGroups.map(([currency, rows]) =>
                    <ExpenseBars key={currency} currency={currency} rows={rows} rowLink={rowLink}/>)}
                {directGroups.length > 0 && <>
                    <p className="admin-overview__record-hint">Recorded vendor billing (monthly equivalents)</p>
                    {directGroups.map(([currency, rows]) =>
                        <ExpenseBars key={currency} currency={currency} rows={rows}/>)}
                </>}
            </> : <NoChartData icon={BarChart3}>{expenditureEmptyMessage(expenditure)}</NoChartData>}
    </Panel>;
}

function CapacityBar({ assigned, pending, available }) {
    return <div className="admin-overview__capacity-bar" aria-hidden="true">
        {[[assigned, 'assigned'], [pending, 'pending'], [available, 'available']].map(([seats, kind]) =>
            seats > 0 && <span key={kind} data-capacity={kind} style={{ flexGrow: seats }}/>)}
    </div>;
}

// Organization-wide subscriptions have no named users, so they show no percentage.
function recordNoteLabel({ recordNote }) {
    return recordNote === 'organization_wide' ? 'Organization-wide' : null;
}

// For seats counted from the subscription's recorded users (none assigned in Licenses yet).
function recordedUsersHint({ recordNote, recordedUsers, purchased }) {
    if (recordNote !== 'from_records') return null;
    return formatDashboardCount(recordedUsers) + (recordedUsers === 1 ? ' user' : ' users') + ' recorded on the subscription'
        + (recordedUsers > purchased ? ' for ' + formatDashboardCount(purchased) + ' seats' : '');
}

function LicenseUtilization({ license, destinations }) {
    const { assigned, pending, available, purchased, utilization, items = [] } = license ?? {};
    const restricted = license?.status === 'forbidden' || assigned == null;
    const rows = usePagination(items);
    return <Panel title="License utilization percentage" className="admin-overview__utilization"
        to={restricted ? null : destinations.pools} linkLabel="View license pools">
        {restricted ? <NoChartData icon={PieChart}>Your account does not have access to license metrics.</NoChartData> : <>
            <dl className="admin-overview__utilization-summary">
                <div>
                    <dt>Assigned utilization</dt>
                    <dd>{licensePercentageLabel(utilization, purchased) ?? 'Unavailable'}</dd>
                </div>
                {pending > 0 && <div className="admin-overview__pending">
                    <dt>Pending reservations</dt><dd>{formatDashboardCount(pending)}</dd>
                </div>}
            </dl>
            {purchased > 0 ? <CapacityBar assigned={assigned} pending={pending} available={available}/>
                : <NoChartData icon={PieChart}>No eligible purchased capacity matches this selection.</NoChartData>}
            {items.length > 0 && <div className="admin-overview__bar-group">
                <h3>By subscription</h3>
                <ul className="admin-overview__bars">
                    {rows.items.map(item => <li key={item.subscriptionId}>
                        <div className="admin-overview__bar-label">
                            <span>{item.subscriptionName}</span>
                            <strong>{recordNoteLabel(item) ?? licensePercentageLabel(item.utilization, item.purchased) ?? 'Unavailable'}</strong>
                        </div>
                        {recordedUsersHint(item) && <small className="admin-overview__record-hint">{recordedUsersHint(item)}</small>}
                        {item.recordNote !== 'organization_wide'
                            && <CapacityBar assigned={item.assigned} pending={item.pending} available={item.available}/>}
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
    return <Panel title="Upcoming renewal schedule" headingId={heading} className="admin-overview__renewals"
        to={renewals.status === 'forbidden' ? null : to} linkLabel="View renewals">
        {renewals.status === 'forbidden' ? <NoChartData icon={CalendarClock}>Your account does not have access to renewals.</NoChartData>
            : items.length ? <AdminDataTable columns={['Subscription', 'Vendor', 'Renewal date', 'Days left', 'Status']}
                headingId={heading} caption="Upcoming renewal schedule" className="admin-overview__renewal-table"
                scrollClassName="admin-overview__table-wrap"
                regionLabel="Renewal schedule" serverPagination={rows}>
                {rows.items.map((item) => <tr key={item.termId ?? item.subscriptionId}>
                    <th scope="row">{item.subscriptionName}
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
