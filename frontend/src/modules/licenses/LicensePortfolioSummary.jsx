import { ChartPie, KeyRound, Layers3, Package, Percent, UsersRound } from 'lucide-react';
import { useId } from 'react';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
import { licensePercentageLabel } from './license-metric-presentation.js';
import './license-portfolio-summary.css';

const metrics = [
    { key: 'activePools', label: 'Active License Pools', icon: Layers3 },
    { key: 'totalPurchased', label: 'Purchased Seats', icon: KeyRound },
    { key: 'totalAllocated', label: 'Occupied Seats', icon: UsersRound },
    { key: 'totalAvailable', label: 'Available Seats', icon: Package },
    { key: 'utilizationPercentage', label: 'License Utilization Percentage', icon: ChartPie, percentage: true },
    { key: 'unallocatedPercentage', label: 'Unallocated License Percentage', icon: Percent, percentage: true },
];

export function LicensePortfolioSummary({ summary, poolRegister, dashboardScoped }) {
    const noteId = useId();

    return <div className="license-portfolio-summary">
        <p id={noteId}>
            {dashboardScoped ? 'Operational portfolio within your dashboard selection.' : 'Complete operational portfolio.'}
            {poolRegister && ' Totals cover all pages and are independent of register filters.'}
            {' Occupied seats include pending reservations and allocated seats.'}
        </p>
        <dl className="admin-overview__metrics" aria-label="Operational license portfolio" aria-describedby={noteId}>
            {metrics.map(({ key, label, icon, percentage }) => <DashboardStatCard key={key} label={label}
                icon={icon} value={percentage ? licensePercentageLabel(summary?.[key], summary?.totalPurchased) : summary?.[key]}/>)}
        </dl>
    </div>;
}
