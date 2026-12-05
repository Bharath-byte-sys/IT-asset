import { useState } from 'react';
import {
  Bell, Building2, Check, Clock3, Download, FileSpreadsheet, LockKeyhole,
  Settings2, ShieldCheck, UserRound, UsersRound,
} from 'lucide-react';
import type { Role } from '../../../types/auth';
import { AdminDataTable } from '../records/AdminDataTable';
import './admin-tools.css';

const reports = {
  subscriptions: {
    label: 'Subscription Reports',
    columns: ['Subscription', 'Vendor', 'Start Date', 'Renewal Date', 'Status'],
  },
  licenses: {
    label: 'License Reports',
    columns: ['Product', 'License Type', 'Total Seats', 'Allocated Seats', 'Available Seats'],
  },
  buh: {
    label: 'BUH Reports',
    columns: ['BUH', 'BUH Head', 'Subscriptions', 'Allocated Seats'],
  },
  divisions: {
    label: 'Division Reports',
    columns: ['Division', 'BUH', 'Subscriptions', 'Allocated Seats'],
  },
  departments: {
    label: 'Department Reports',
    columns: ['Department', 'Division', 'Subscriptions', 'Allocated Seats'],
  },
  expenses: {
    label: 'Expense Reports',
    columns: ['Expense Category', 'Vendor', 'Period', 'Currency', 'Amount'],
  },
};

type ReportType = keyof typeof reports;

export function AdminReportsPage() {
  const [reportType, setReportType] = useState<ReportType>('subscriptions');
  const [dateRange, setDateRange] = useState('last-30-days');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const report = reports[reportType];
  const invalidRange = dateRange === 'custom' && Boolean(startDate && endDate && startDate > endDate);

  return (
    <div className="admin-tools">
      <section className="admin-tools__panel admin-tools__report-filters" aria-labelledby="admin-report-filters">
        <div className="admin-tools__panel-header">
          <h2 id="admin-report-filters">Report filters</h2>
        </div>
        <div className="admin-tools__filter-grid">
          <label className="admin-tools__field">
            <span>Report type</span>
            <select value={reportType} onChange={(event) => setReportType(event.target.value as ReportType)}>
              {Object.entries(reports).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="admin-tools__field">
            <span>Date range</span>
            <select value={dateRange} onChange={(event) => setDateRange(event.target.value)}>
              <option value="last-7-days">Last 7 days</option>
              <option value="last-30-days">Last 30 days</option>
              <option value="last-90-days">Last 90 days</option>
              <option value="this-year">This year</option>
              <option value="custom">Custom range</option>
            </select>
          </label>
          <div>
            <label className="admin-tools__field">
              <span>Organization</span>
              <select defaultValue="all" aria-describedby="admin-report-organization-note">
                <option value="all">All organizations</option>
                <option value="buh" disabled>BUH (coming soon)</option>
                <option value="division" disabled>Division (coming soon)</option>
                <option value="department" disabled>Department (coming soon)</option>
              </select>
            </label>
            <p className="admin-tools__field-note" id="admin-report-organization-note">
              Organization filters will be available when organization data is connected.
            </p>
          </div>
        </div>
        {dateRange === 'custom' && (
          <div className="admin-tools__custom-range">
            <label className="admin-tools__field">
              <span>Start date</span>
              <input type="date" value={startDate} max={endDate || undefined}
                aria-invalid={invalidRange || undefined}
                aria-describedby={invalidRange ? 'admin-report-date-error' : undefined}
                onChange={(event) => setStartDate(event.target.value)} />
            </label>
            <label className="admin-tools__field">
              <span>End date</span>
              <input type="date" value={endDate} min={startDate || undefined}
                aria-invalid={invalidRange || undefined}
                aria-describedby={invalidRange ? 'admin-report-date-error' : undefined}
                onChange={(event) => setEndDate(event.target.value)} />
            </label>
          </div>
        )}
        {invalidRange && (
          <p className="admin-tools__field-error" id="admin-report-date-error" role="alert">
            End date must be on or after the start date.
          </p>
        )}
      </section>

      <section className="admin-tools__panel" aria-labelledby="admin-report-results">
        <div className="admin-tools__panel-header">
          <h2 id="admin-report-results">{report.label}</h2>
          <button className="admin-tools__action" type="button" aria-expanded={exportOpen}
            aria-controls="admin-report-export" onClick={() => setExportOpen((open) => !open)}>
            <Download size={17} aria-hidden="true" />
            Export
          </button>
        </div>
        <div id="admin-report-export" role="status">
          {exportOpen && (
            <p className="admin-tools__inline-notice">
              <strong>Export coming soon.</strong> Reports will be downloadable when report data is connected.
            </p>
          )}
        </div>
        <AdminDataTable
          headingId="admin-report-results" columns={report.columns} descriptionId="admin-report-empty"
          className="admin-tools__table" scrollClassName="admin-tools__table-scroll" regionLabel="Report results table"
        />
        <div id="admin-report-empty" className="admin-tools__empty">
          <span className="admin-tools__icon"><FileSpreadsheet size={21} aria-hidden="true" /></span>
          <strong>No report data connected yet</strong>
        </div>
      </section>
    </div>
  );
}

type Permission = readonly [code: string, label: string];

// Read-only presentation of the application role definitions.
const roles = [
  {
    code: 'admin',
    name: 'IT Admin',
    description: 'User, role, and settings administration',
    icon: ShieldCheck,
    permissions: [
      ['dashboard.admin.view', 'Open the IT Admin Dashboard'],
      ['users.manage', 'Manage user accounts'],
      ['roles.manage', 'Manage roles'],
      ['settings.manage', 'Manage settings'],
      ['employees.view', 'View employee information'],
      ['requests.monitor', 'Monitor subscription approval requests'],
    ],
  },
  {
    code: 'it_manager',
    name: 'IT Manager',
    description: 'Authorized subscriptions and license allocations',
    icon: UsersRound,
    permissions: [
      ['dashboard.it_manager.view', 'Open the IT Manager Dashboard'],
      ['subscriptions.view', 'View authorized subscriptions'],
      ['subscriptions.create', 'Create authorized subscriptions'],
      ['subscriptions.update', 'Update authorized subscriptions'],
      ['requests.submit', 'Submit subscription approval requests'],
      ['licenses.view', 'View authorized license allocations'],
      ['licenses.allocate', 'Allocate authorized licenses'],
      ['licenses.revoke', 'Revoke authorized license allocations'],
      ['reports.view', 'View operational reports'],
    ],
  },
  {
    code: 'business_user',
    name: 'Business User',
    description: 'Basic dashboard access',
    icon: UserRound,
    permissions: [
      ['dashboard.business_user.view', 'Open the Business User Dashboard'],
    ],
  },
] as const satisfies readonly {
  code: Role;
  name: string;
  description: string;
  icon: typeof ShieldCheck;
  permissions: readonly Permission[];
}[];

const permissionColumns = ['Permission', 'Permission code'];

export function AdminRolesPage() {
  const [selectedRole, setSelectedRole] = useState<Role>('admin');
  const role = roles.find(({ code }) => code === selectedRole) ?? roles[0];

  return (
    <div className="admin-tools">
      <div className="admin-tools__role-grid" role="group" aria-label="Application roles">
        {roles.map(({ code, name, description, icon: Icon, permissions }) => (
          <button key={code} className="admin-tools__role-card" type="button"
            aria-label={name} aria-pressed={code === selectedRole}
            aria-describedby={'admin-role-description-' + code}
            aria-controls="admin-role-permissions" onClick={() => setSelectedRole(code)}>
            <span className="admin-tools__icon"><Icon size={20} aria-hidden="true" /></span>
            <span className="admin-tools__role-heading">
              <strong>{name}</strong>
              <code>{code}</code>
            </span>
            <span id={'admin-role-description-' + code} className="admin-tools__role-description">{description}</span>
            <span className="admin-tools__role-count">
              {permissions.length === 1 ? '1 permission' : permissions.length + ' permissions'}
              {code === selectedRole && <Check size={18} aria-hidden="true" />}
            </span>
          </button>
        ))}
      </div>

      <section className="admin-tools__panel" id="admin-role-permissions" aria-labelledby="admin-role-permissions-title">
        <div className="admin-tools__panel-header">
          <div>
            <h2 id="admin-role-permissions-title">{role.name} permissions</h2>
            <p>Read-only application role definition</p>
          </div>
        </div>
        <AdminDataTable
          headingId="admin-role-permissions-title" columns={permissionColumns}
          className="admin-tools__table" scrollClassName="admin-tools__table-scroll" regionLabel="Role permissions table"
        >
          {role.permissions.map(([permission, label]) => (
            <tr key={permission}>
              <td>{label}</td>
              <td><code>{permission}</code></td>
            </tr>
          ))}
        </AdminDataTable>
      </section>
    </div>
  );
}

const settings = [
  { title: 'General', icon: Settings2, items: ['Workspace name', 'Locale and date format'] },
  { title: 'Notifications', icon: Bell, items: ['Renewal reminders', 'Approval request reminders'] },
  { title: 'Security', icon: LockKeyhole, items: ['Session policy', 'Account password policy'] },
  { title: 'Organization', icon: Building2, items: ['Default division', 'Default cost center'] },
];

export function AdminSettingsPage() {
  return (
    <div className="admin-tools">
      <aside className="admin-tools__settings-notice" aria-labelledby="admin-settings-preview">
        <Clock3 size={20} aria-hidden="true" />
        <div>
          <strong id="admin-settings-preview">Coming soon</strong>
          <p>Settings controls will be available when system configuration is connected.</p>
        </div>
      </aside>

      <div className="admin-tools__settings-grid">
        {settings.map(({ title, icon: Icon, items }) => (
          <section key={title} className="admin-tools__panel admin-tools__settings-card" aria-label={title}>
            <div className="admin-tools__settings-heading">
              <span className="admin-tools__icon"><Icon size={20} aria-hidden="true" /></span>
              <h2>{title}</h2>
            </div>
            <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}
