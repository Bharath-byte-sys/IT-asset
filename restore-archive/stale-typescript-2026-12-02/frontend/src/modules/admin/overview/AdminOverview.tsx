import { useId, type ReactNode } from 'react';
import {
  Activity, ArrowRight, BadgeCheck, BarChart3, CalendarClock, ClipboardList,
  CloudOff, CreditCard, KeyRound, Layers3, Package, UsersRound, type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { adminHome } from '../admin-navigation';
import './admin-overview.css';

const subscriptions = adminHome + '/subscriptions';
const renewals = subscriptions + '/renewals';
const approvals = subscriptions + '/approval-requests';
const allocations = adminHome + '/licenses/allocations';

interface DashboardMetric {
  label: string;
  icon: LucideIcon;
  followUp?: boolean;
}

const statistics: readonly DashboardMetric[] = [
  { label: 'Total Subscriptions', icon: Layers3 },
  { label: 'Active Subscriptions', icon: BadgeCheck },
  { label: 'Total License Seats', icon: KeyRound },
  { label: 'Allocated Licenses', icon: UsersRound },
  { label: 'Available Licenses', icon: Package },
  { label: 'Upcoming Renewals', icon: CalendarClock, followUp: true },
  { label: 'Pending Approval Requests', icon: ClipboardList, followUp: true },
  { label: 'Subscription Expenses', icon: CreditCard },
];

const quickActions = [
  { label: 'Browse subscriptions', icon: Layers3, to: subscriptions },
  { label: 'View license allocations', icon: KeyRound, to: allocations },
  { label: 'Find employees', icon: UsersRound, to: adminHome + '/organization/employees' },
  { label: 'Open reports', icon: BarChart3, to: adminHome + '/reports' },
];

function UnavailableValue() {
  return <><span aria-hidden="true">—</span><span className="admin-sr-only">Data unavailable</span></>;
}

function DashboardStatCard({ label, icon: Icon, followUp }: DashboardMetric) {
  return (
    <div className="admin-overview__metric">
      <dt>
        <span className={'admin-overview__metric-icon' + (followUp ? ' admin-overview__metric-icon--follow-up' : '')}>
          <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
        </span>
        <span>{label}</span>
      </dt>
      <dd><UnavailableValue /></dd>
    </div>
  );
}

interface OverviewPanelProps {
  title: string;
  description?: string;
  action?: { to: string; label: string };
  children: ReactNode;
}

function OverviewPanel({ title, description, action, children }: OverviewPanelProps) {
  const titleId = useId();
  return (
    <section className="admin-overview__panel" aria-labelledby={titleId}>
      <header className="admin-overview__panel-header">
        <div>
          <h2 id={titleId}>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {action && (
          <Link to={action.to} className="admin-overview__panel-link">
            {action.label}<ArrowRight size={16} aria-hidden="true" />
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

function EmptyPanel({ title, icon: Icon, id }: { title: string; icon: LucideIcon; id?: string }) {
  return (
    <div className="admin-overview__empty" id={id}>
      <span className="admin-overview__empty-icon"><Icon size={19} strokeWidth={1.65} aria-hidden="true" /></span>
      <p>{title}</p>
    </div>
  );
}

export function AdminOverview() {
  const renewalEmptyId = useId();
  const summaryTitleId = useId();

  return (
    <div className="admin-overview">
      <section aria-labelledby={summaryTitleId}>
        <header className="admin-overview__hero">
          <h2 id={summaryTitleId}>Dashboard summary</h2>
          <p className="admin-overview__data-status"><CloudOff size={17} aria-hidden="true" />No data connected yet</p>
        </header>
        <dl className="admin-overview__metrics" aria-labelledby={summaryTitleId}>
          {statistics.map((stat) => <DashboardStatCard key={stat.label} {...stat} />)}
        </dl>
      </section>

      <div className="admin-overview__panels">
        <OverviewPanel title="Upcoming Renewals" action={{ to: renewals, label: 'View renewals' }}>
          <div className="admin-overview__renewal-table">
            <div className="admin-overview__table-wrap" role="region" aria-label="Renewal schedule" tabIndex={0}>
              <table aria-describedby={renewalEmptyId}>
                <caption className="admin-sr-only">Upcoming renewal schedule</caption>
                <thead>
                  <tr>
                    <th scope="col">Subscription</th>
                    <th scope="col">Vendor</th>
                    <th scope="col">Renewal date</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody />
              </table>
            </div>
            <EmptyPanel id={renewalEmptyId} icon={CalendarClock} title="Renewal data unavailable" />
          </div>
        </OverviewPanel>

        <OverviewPanel title="Recent Activity">
          <EmptyPanel icon={Activity} title="Activity data unavailable" />
        </OverviewPanel>

        <OverviewPanel title="Subscription Overview" description="Subscriptions by status"
          action={{ to: subscriptions, label: 'View subscriptions' }}>
          <dl className="admin-overview__breakdown">
            <div><dt>Active subscriptions</dt><dd><UnavailableValue /></dd></div>
            <div><dt>Inactive subscriptions</dt><dd><UnavailableValue /></dd></div>
          </dl>
        </OverviewPanel>

        <OverviewPanel title="License Utilization" description="License seats by allocation status"
          action={{ to: allocations, label: 'View allocations' }}>
          <dl className="admin-overview__breakdown">
            <div><dt>Allocated seats</dt><dd><UnavailableValue /></dd></div>
            <div><dt>Available seats</dt><dd><UnavailableValue /></dd></div>
          </dl>
        </OverviewPanel>

        <OverviewPanel title="Pending Approval Requests" description="Requests awaiting an approver’s decision"
          action={{ to: approvals, label: 'View requests' }}>
          <EmptyPanel icon={ClipboardList} title="Request data unavailable" />
        </OverviewPanel>

        <OverviewPanel title="Quick Actions">
          <ul className="admin-overview__quick-actions">
            {quickActions.map(({ label, icon: Icon, to }) => (
              <li key={to}>
                <Link to={to}>
                  <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
                  <span>{label}</span>
                  <ArrowRight size={16} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </OverviewPanel>
      </div>
    </div>
  );
}
