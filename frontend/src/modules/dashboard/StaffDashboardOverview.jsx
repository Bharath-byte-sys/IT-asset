import { useEffect, useId, useState } from 'react';
import { BadgeCheck, CalendarClock, CalendarX, CreditCard, KeyRound, Package, Percent, Store, UsersRound, Wallet } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client.js';
import { getStaffDashboardOverview } from '../../api/dashboard.api.js';
import { PageStatus } from '../../components/PageStatus.jsx';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import { useApiSessionError } from '../auth/useApiSessionError.js';
import { licensePercentageLabel } from '../licenses/license-metric-presentation.js';
import { StaffDashboardFilters } from './StaffDashboardFilters.jsx';
import { MoneyValues, StaffDashboardCharts, StaffDashboardFinancials, formatDashboardCount, formatDashboardDate, formatDashboardPeriod } from './StaffDashboardPanels.jsx';
import { dashboardQuery, getDashboardDestinations } from './staff-dashboard-filters.js';

function DashboardStatCards({ operational, financial, destinations }) {
    const { activeVendors, activeSubscriptions, activeDemoSubscriptions, renewalsDue30, expiredSubscriptions, license } = operational;
    const count = value => formatDashboardCount(value);
    const canReadSeats = license && license.status !== 'forbidden';
    const seatCount = value => canReadSeats ? count(value) : 'Restricted';
    const operationalCount = value => operational.status === 'forbidden' ? 'Restricted' : count(value);
    const recurring = (key) => financial.status === 'forbidden' ? 'Restricted'
        : <MoneyValues rows={financial.recurringByCurrency} amountKey={key} empty="None recorded"/>;
    const stats = [
        { label: 'Total Active Vendors', icon: Store, value: operationalCount(activeVendors),
            description: 'Current vendor status', to: activeVendors == null ? null : destinations.vendors },
        { label: 'Total Active Subscriptions', icon: BadgeCheck, value: operationalCount(activeSubscriptions),
            description: activeDemoSubscriptions > 0 ? 'Includes ' + count(activeDemoSubscriptions) + ' demo subscriptions'
                : 'Current subscription status', to: activeSubscriptions == null ? null : destinations.subscriptions },
        { label: 'Total Purchased Seats', icon: KeyRound, value: seatCount(license?.purchased),
            description: 'Eligible active pools', to: license?.purchased == null ? null : destinations.pools },
        { label: 'Total Allocated Seats', icon: UsersRound, value: seatCount(license?.assigned),
            description: 'Assigned licenses', to: license?.assigned == null ? null : destinations.allocations },
        { label: 'Total Available Seats', icon: Package, value: seatCount(license?.available),
            description: 'Purchased less occupied', to: license?.available == null ? null : destinations.pools },
        { label: 'Total Monthly Recurring Cost', icon: CreditCard, value: recurring('monthlyEquivalentCost'),
            description: 'Verified contract monthly equivalents' },
        { label: 'Total Annualized Cost', icon: Wallet, value: recurring('annualizedRecurringCost'),
            description: 'Recurring monthly equivalents × 12' },
        { label: 'Renewals Due in 30 Days', icon: CalendarClock, followUp: true, value: operationalCount(renewalsDue30),
            description: 'Active terms in the next 30 days', to: renewalsDue30 == null ? null : destinations.renewals },
        { label: 'Expired Subscriptions', icon: CalendarX, followUp: true, value: operationalCount(expiredSubscriptions),
            description: 'Recorded expired status', to: expiredSubscriptions == null ? null : destinations.expired },
        { label: 'Unallocated License Percentage', icon: Percent,
            value: canReadSeats ? licensePercentageLabel(license.unallocatedPercentage, license.purchased) : 'Restricted',
            description: 'Available share of purchased seats', to: license?.available == null ? null : destinations.pools },
    ];
    return <dl className="admin-overview__metrics">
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

    function retry() {
        setState(previous => ({ ...previous, status: 'loading' }));
        setAttempt(value => value + 1);
    }
    function apply(draft) {
        const next = dashboardQuery(draft);
        if (next.toString() !== search) setParams(next);
    }
    function reset() {
        if (params.size) setParams({});
    }

    return <section className="admin-overview" aria-labelledby={heading}>
        <header className="admin-overview__hero"><h2 id={heading}>Dashboard summary</h2></header>
        <StaffDashboardFilters key={search} applied={applied}
            options={state.overview?.filterOptions ?? state.filterOptions} loading={pending}
            onApply={apply} onReset={reset}/>
        {pending && <PageStatus kind="loading" inline title="Loading dashboard figures"
            description="Retrieving figures for the selected filters."/>}
        {!pending && state.status === 'error' && <PageStatus inline
            kind={state.error instanceof ApiError && state.error.status === 403 ? 'denied' : 'connection'}
            title="Unable to load dashboard figures" description={state.error.message}
            action={{ label: 'Try again', run: retry }}/>}
        {overview && <OverviewData overview={overview} role={role} capabilities={capabilities}/>}
    </section>;
}

function OverviewData({ overview, role, capabilities }) {
    const { asOf, filters, operational, financial, charts } = overview;
    const destinations = getDashboardDestinations(role, filters, capabilities);
    const period = formatDashboardPeriod(filters);
    return <>
        <div className="admin-overview__hero admin-overview__period">
            <div>
                <h2>Current operational snapshot</h2>
                <p className="admin-overview__data-status">As of <time dateTime={asOf}>{formatDashboardDate(asOf)}</time>.
                    Organization, vendor, and subscription status filters apply to the current portfolio.</p>
            </div>
        </div>
        <DashboardStatCards operational={operational} financial={financial} destinations={destinations}/>
        <div className="admin-overview__hero admin-overview__period">
            <div>
                <h2>Expenditure and portfolio activity</h2>
                <p className="admin-overview__data-status">Expenditure charts use approved ledger postings{period ? ' from ' + period : ''}.</p>
            </div>
        </div>
        <StaffDashboardCharts charts={charts} destinations={destinations}/>
        <div className="admin-overview__financial-panel">
            <StaffDashboardFinancials financial={financial} expenditure={charts.expenditure}/>
        </div>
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
