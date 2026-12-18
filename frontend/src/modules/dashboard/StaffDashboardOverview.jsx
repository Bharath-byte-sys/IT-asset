import { expenseText } from '../finance/expense-text.js';
import { useEffect, useId, useState } from 'react';
import { BadgeCheck, CalendarClock, CalendarX, CreditCard, KeyRound, Package, Percent, Store, UsersRound, Wallet } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client.js';
import { getStaffDashboardOverview } from '../../api/dashboard.api.js';
import { useDataRefresh } from '../../api/data-changes.js';
import { PageStatus } from '../../components/PageStatus.jsx';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import { useApiSessionError } from '../auth/useApiSessionError.js';
import { licensePercentageLabel } from '../licenses/license-metric-presentation.js';
import { StaffDashboardFilters } from './StaffDashboardFilters.jsx';
import { MoneyValues, StaffDashboardCharts, formatDashboardCount, formatDashboardDate, formatDashboardPeriod } from './StaffDashboardPanels.jsx';
import { dashboardQuery, getDashboardDestinations } from './staff-dashboard-filters.js';

function hasOnlyOneTimeContracts(financial) {
    return financial.eligibleActiveCount > 0 && financial.oneTimeCount === financial.eligibleActiveCount;
}

function DashboardStatCards({ operational, financial, destinations }) {
    const { activeVendors, activeSubscriptions, renewalsDue30, expiredSubscriptions, license } = operational;
    const canReadSeats = license && license.status !== 'forbidden';
    const seatCount = value => canReadSeats ? formatDashboardCount(value) : 'Restricted';
    const operationalCount = value => operational.status === 'forbidden' ? 'Restricted' : formatDashboardCount(value);
    const pricingUnavailable = !hasOnlyOneTimeContracts(financial)
        && (financial.missingPeriodCount > 0 || financial.excludedDemoCount > 0 || financial.draftCount > 0);
    const recurringEmpty = <span className="admin-overview__recurring-empty">
        {pricingUnavailable ? 'No genuine pricing recorded' : 'No recurring contracts'}
    </span>;
    const recurring = key => financial.status === 'forbidden' ? 'Restricted'
        : <MoneyValues rows={financial.recurringByCurrency} amountKey={key} empty={recurringEmpty}/>;
    const stats = [
        { label: 'Total Active Vendors', icon: Store, value: operationalCount(activeVendors),
            to: activeVendors == null ? null : destinations.vendors },
        { label: 'Total Active Subscriptions', icon: BadgeCheck, value: operationalCount(activeSubscriptions),
            description: undefined,
            to: activeSubscriptions == null ? null : destinations.subscriptions },
        { label: 'Total Purchased Seats', icon: KeyRound, value: seatCount(license?.purchased),
            to: license?.purchased == null ? null : destinations.pools },
        { label: 'Total Allocated Seats', icon: UsersRound, value: seatCount(license?.assigned),
            to: license?.assigned == null ? null : destinations.allocations },
        { label: 'Total Available Seats', icon: Package, value: seatCount(license?.available),
            to: license?.available == null ? null : destinations.pools },
        { label: 'Total Monthly Recurring Cost', icon: CreditCard, value: recurring('monthlyEquivalentCost') },
        { label: 'Total Annualized Cost', icon: Wallet, value: recurring('annualizedRecurringCost') },
        { label: 'Renewals Due in 30 Days', icon: CalendarClock, followUp: true, value: operationalCount(renewalsDue30),
            to: renewalsDue30 == null ? null : destinations.renewals },
        { label: 'Expired Subscriptions', icon: CalendarX, followUp: true, value: operationalCount(expiredSubscriptions),
            to: expiredSubscriptions == null ? null : destinations.expired },
        { label: 'Unallocated License Percentage', icon: Percent,
            value: canReadSeats ? licensePercentageLabel(license.unallocatedPercentage, license.purchased) : 'Restricted',
            to: license?.available == null ? null : destinations.pools },
    ];
    return <dl className="admin-overview__metrics" aria-label="Key performance indicators">
        {stats.map(stat => <DashboardStatCard key={stat.label} {...stat}/>)}
    </dl>;
}

function LiveOverview({ role, capabilities }) {
    const heading = useId();
    const [params, setParams] = useSearchParams();
    const search = dashboardQuery(params).toString();
    const applied = Object.fromEntries(new URLSearchParams(search));
    const [state, setState] = useState({ search: null, status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    const handleSessionError = useApiSessionError();
    const pending = state.search !== search || state.status === 'loading';
    const overview = pending || state.status !== 'ready' ? null : state.overview;
    useEffect(() => {
        const request = new AbortController();
        getStaffDashboardOverview(role, search, request.signal).then(result => {
            if (!request.signal.aborted) setState({ search, status: 'ready', overview: result });
        }).catch(error => {
            if (!request.signal.aborted && !handleSessionError(error)) {
                setState(previous => ({ search, status: 'error', error, overview: null,
                    filterOptions: error instanceof ApiError && error.status === 403 ? undefined
                        : previous.overview?.filterOptions ?? previous.filterOptions }));
            }
        });
        return () => request.abort();
    }, [role, search, attempt, handleSessionError]);
    useDataRefresh(() => setAttempt(value => value + 1));

    useEffect(() => {
        if (params.toString() !== search) setParams(search, { replace: true });
    }, [params, search, setParams]);

    function retry() {
        setState(previous => ({ ...previous, status: 'loading' }));
        setAttempt(value => value + 1);
    }
    function apply(draft) {
        const next = dashboardQuery(draft);
        if (next.toString() !== search) setParams(next);
    }

    return <section className="admin-overview staff-dashboard" aria-labelledby={heading}>
        <h2 id={heading} className="admin-sr-only">Dashboard summary</h2>
        {overview?.environmentNotice && <p className="admin-overview__fixture-notice" role="note">{expenseText(overview.environmentNotice)}</p>}
        <StaffDashboardFilters key={search} applied={applied}
            options={state.overview?.filterOptions ?? state.filterOptions} loading={pending}
            onApply={apply} onReset={() => { if (params.size) setParams({}); }}/>
        {pending && <PageStatus kind="loading" inline title="Loading dashboard figures"
            description="Retrieving portfolio figures and approved ledger expenses for the selected filters."/>}
        {!pending && state.status === 'error' && <PageStatus inline
            kind={state.error instanceof ApiError && state.error.status === 403 ? 'denied' : 'connection'}
            title="Unable to load dashboard figures" description={expenseText(state.error.message)}
            action={{ label: 'Try again', run: retry }}/>}
        {overview && <OverviewData overview={overview} role={role} capabilities={capabilities}/>}
    </section>;
}

function OverviewData({ overview, role, capabilities }) {
    const { asOf, filters, operational, financial, charts } = overview;
    const destinations = getDashboardDestinations(role, filters, capabilities);
    const period = formatDashboardPeriod(filters);
    const sampleExpenditure = charts.expenditure.source === 'sample';
    const expenditureLabel = sampleExpenditure ? 'Ledger postings'
        : overview.environmentNotice ? 'Persisted development ledger' : 'Approved ledger postings';
    const onlyOneTimeContracts = hasOnlyOneTimeContracts(financial);
    const showCostNotes = financial.status !== 'forbidden'
        && (financial.missingPeriodCount > 0 || financial.excludedDemoCount > 0 || financial.draftCount > 0
            || financial.directVendorCount > 0 || onlyOneTimeContracts);
    return <>
        <div className="admin-overview__hero admin-overview__period">
            <h2>Current operational snapshot</h2>
            <p className="admin-overview__data-status">As of <time dateTime={asOf}>{formatDashboardDate(asOf)}</time></p>
        </div>
        <DashboardStatCards operational={operational} financial={financial} destinations={destinations}/>
        {showCostNotes && <ul className="admin-overview__cost-notes" aria-label="Recurring cost data notes">
            {financial.directVendorCount > 0 && <li>Recurring totals include recorded vendor billing.</li>}
            {financial.missingPeriodCount > 0 && <li>
                {formatDashboardCount(financial.missingPeriodCount)} {financial.missingPeriodCount === 1
                    ? 'active subscription lacks' : 'active subscriptions lack'} a usable financial period
            </li>}
            {financial.excludedDemoCount > 0 && <li>
                {formatDashboardCount(financial.excludedDemoCount)} demo {financial.excludedDemoCount === 1 ? 'purchase' : 'purchases'} excluded from cost totals
            </li>}
            {onlyOneTimeContracts && <li>Recorded one-time charges are excluded from recurring costs.</li>}
            {financial.draftCount > 0 && <li>
                {formatDashboardCount(financial.draftCount)} {financial.draftCount === 1 ? 'draft subscription is' : 'draft subscriptions are'} excluded.
                {' '}{destinations.draftSubscriptions
                    ? <>In <Link to={destinations.draftSubscriptions}>All Subscriptions</Link>, open Edit to review verified pricing in the Opening purchase section and confirm the required approval before activation.</>
                    : 'Coordinate verified pricing with an IT Admin before submitting the opening purchase for approval from Edit Subscription.'}
            </li>}
        </ul>}
        <div className="admin-overview__hero admin-overview__period">
            <h2>Expenses and portfolio activity</h2>
            <p className="admin-overview__data-status" role={sampleExpenditure ? 'note' : undefined}>
                {expenditureLabel}{period ? ' · ' + period : ''}
            </p>
        </div>
        <StaffDashboardCharts charts={charts} destinations={destinations}/>
    </>;
}

export function StaffDashboardOverview({ role, capabilities = [] }) {
    const { session } = useAuth();
    return session?.developmentPreview
        ? <section className="admin-overview">
            <header className="admin-overview__hero"><h2>Dashboard summary</h2></header>
            <p className="admin-overview__data-status">Sign in with your permanent password to view the portfolio dashboard.</p>
        </section>
        : <LiveOverview role={role} capabilities={capabilities}/>;
}
