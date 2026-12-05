import { BadgeCheck, Calculator, CircleDollarSign, Pencil, PieChart } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useId } from 'react';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { RecordedAt } from '../subscription-contract/ContractResource.jsx';
import { ruleStatuses } from './AllocationFilters.jsx';
import { allocationMethods, departmentLabel, subscriptionLabel } from './allocation-presentation.js';

const dash = '—';
const idOf = (items, id) => items.find(item => String(item.id) === String(id));
const estimateIssues = {
    SAMPLE_SUBSCRIPTION: 'Sample subscription excluded',
    PURCHASE_UNVERIFIED: 'Purchase verification required',
    NO_APPLICABLE_FINANCIAL_PERIOD: 'No applicable financial period',
    ONE_TIME_PURCHASE: 'One-time purchase',
    INCOMPLETE_FINANCIAL_PERIOD: 'Price, currency or billing cycle unavailable',
};

function missingPosting(item) {
    if (item?.isDemo) return 'Sample subscription excluded';
    if (item?.legacy) return 'Legacy entries without posting approval';
    if (item && item.monthStatus !== 'unposted') return 'No approved posting evidence';
    return 'No posted month';
}
export const monthStatuses = { unposted: 'Open', posted: 'Posted', closed: 'Locked' };

function lastDay(month) {
    const [year, number] = month.split('-').map(Number);
    return month + '-' + String(new Date(Date.UTC(year, number, 0)).getUTCDate()).padStart(2, '0');
}

export function ruleStatus(rule, month) {
    if (!/^\d{4}-\d{2}$/u.test(month ?? '')) return rule.effectiveTo == null ? 'active' : 'ended';
    if (rule.effectiveFrom > lastDay(month)) return 'scheduled';
    if (rule.effectiveTo && rule.effectiveTo < month + '-01') return 'ended';
    return 'active';
}

// Exact decimal addition for API money strings (two decimal places), avoiding floating-point drift.
function toCents(amount) {
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/u.exec(String(amount ?? ''));
    if (!match) return null;
    const cents = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0') || '0');
    return match[1] ? -cents : cents;
}

function fromCents(cents) {
    const negative = cents < 0n;
    const value = negative ? -cents : cents;
    return (negative ? '-' : '') + (value / 100n).toString() + '.' + (value % 100n).toString().padStart(2, '0');
}

export function sumByCurrency(entries) {
    const totals = new Map();
    for (const { currency, amount } of entries) {
        const cents = toCents(amount);
        if (!currency || cents == null) continue;
        totals.set(currency, (totals.get(currency) ?? 0n) + cents);
    }
    return [...totals.keys()].sort().map(currency => ({ currency, amount: fromCents(totals.get(currency)) }));
}

function MoneyLines({ totals, empty = dash }) {
    if (!totals.length) return empty;
    return totals.map(({ currency, amount }) => <span key={currency} className="allocation-money-line">
        {formatFinanceMoney(currency, amount) ?? dash}
    </span>);
}

export function ruleDepartmentIds(rule, subscription) {
    if (rule.targets.length) return rule.targets.map(target => target.departmentId);
    return subscription?.departmentId != null ? [subscription.departmentId] : [];
}

export function SavedRuleTargets({ rule, subscription, departments }) {
    const owner = idOf(departments, subscription.departmentId);
    if (rule.method === 'dedicated') return owner ? departmentLabel(owner)
        : subscription.departmentId == null ? 'Owning department required' : 'Department #' + subscription.departmentId;
    if (rule.method === 'seat_based') return 'Effective-dated seat usage';
    return <ul className="allocation-target-list">
        {rule.targets.map(target => {
            const department = idOf(departments, target.departmentId);
            const currency = rule.currency || subscription.currency;
            const amount = currency ? formatFinanceMoney(currency, target.amount) : target.amount;
            return <li key={target.departmentId}>
                {department ? departmentLabel(department) : 'Department #' + target.departmentId}
                {target.percentage != null && <small>{target.percentage}%</small>}
                {target.amount != null && <small>{amount}</small>}
                {target.financeClassification && <small>Finance classification {target.financeClassification}</small>}
            </li>;
        })}
    </ul>;
}

function SummaryCard({ label, icon: Icon, children, note }) {
    return <div className="allocation-stat allocation-summary-card">
        <dt><span className="allocation-stat-icon"><Icon size={20} strokeWidth={1.75} aria-hidden="true"/></span>{label}</dt>
        <dd>{children}</dd>
        {note && <dd className="allocation-summary-note">{note}</dd>}
    </div>;
}

export function AllocationSummary({ month, asOf, items, estimateMissingCount }) {
    const genuine = items.filter(item => !item.isDemo);
    const estimated = sumByCurrency(genuine.map(item => item.estimate).filter(Boolean));
    const official = genuine.filter(item => item.isOfficial);
    const posted = sumByCurrency(official.flatMap(item => item.posted));
    const unallocated = sumByCurrency(official.flatMap(item => item.unallocated));
    const postedMonths = official.length;
    const sample = items.length - genuine.length;
    return <dl className="allocation-stats allocation-summary" aria-label="Cost allocation summary">
        <SummaryCard label="Estimated Monthly Cost" icon={Calculator}
            note={'Recorded monthly equivalent as of ' + asOf
                + (estimateMissingCount ? ' \u00b7 ' + estimateMissingCount + ' without a usable estimate' : '')}>
            <MoneyLines totals={estimated} empty={items.length === 1 && estimateIssues[items[0].estimateIssue]
                ? estimateIssues[items[0].estimateIssue] : 'No recorded estimate'}/>
        </SummaryCard>
        <SummaryCard label="Official Posted Cost" icon={BadgeCheck}
            note={postedMonths ? postedMonths + ' posted subscription month' + (postedMonths === 1 ? '' : 's')
                : 'No months posted for ' + month}>
            <MoneyLines totals={posted} empty={items.length === 1 ? missingPosting(items[0]) : 'No approved postings'}/>
        </SummaryCard>
        <SummaryCard label="Unallocated Cost" icon={CircleDollarSign}
            note={'Posted unused, pending and unattributed cost' + (sample ? ' · ' + sample + ' sample subscription'
                + (sample === 1 ? '' : 's') + ' excluded' : '')}>
            <MoneyLines totals={unallocated} empty="No posted allocation lines"/>
        </SummaryCard>
    </dl>;
}

const ruleColumns = ['Subscription', 'Vendor', 'Product', 'Method', 'Effective', 'Departments', 'Currency',
    'Estimated monthly', 'Posted', 'Status', 'Actions'];

export function AllocationRulesTable({ headingId, rows, month, departments, onPreview, onEdit, canEdit, emptyMessage, emptyAction }) {
    if (!rows.length) return <div className="allocation-card-body">
        <p>{emptyMessage}</p><p>{emptyAction}</p>
    </div>;
    return <AdminDataTable headingId={headingId} columns={ruleColumns} className="allocation-rules-table"
        paginationKey={rows}>
        {rows.map(({ rule, subscription, item }) => {
            const status = ruleStatus(rule, month);
            const inMonth = status === 'active';
            const currency = rule.currency || subscription.currency || item?.estimate?.currency;
            const name = subscriptionLabel(subscription);
            return <tr key={rule.id}>
                <td>{name}{subscription.isDemo && <small className="allocation-sample-tag">Sample</small>}</td>
                <td>{subscription.vendorName ?? dash}</td>
                <td>{subscription.productName ?? dash}</td>
                <td>
                    {allocationMethods[rule.method] ?? 'Unavailable'}
                    {(rule.createdAt || rule.createdBy != null || rule.financeClassification) && <details className="allocation-rule-record">
                        <summary>Rule record</summary>
                        <dl className="admin-records-details">
                            <div><dt>Rule version</dt><dd>{rule.id}</dd></div>
                            {rule.createdBy != null && <div><dt>Created by</dt><dd>User #{rule.createdBy}</dd></div>}
                            {rule.createdAt && <div><dt>Created at</dt><dd><RecordedAt value={rule.createdAt}/></dd></div>}
                            {rule.updatedAt && rule.updatedAt !== rule.createdAt &&
                                <div><dt>Updated at</dt><dd><RecordedAt value={rule.updatedAt}/></dd></div>}
                            {rule.financeClassification && <div><dt>Finance classification</dt><dd>{rule.financeClassification}</dd></div>}
                        </dl>
                    </details>}
                </td>
                <td><span className="allocation-nowrap">{rule.effectiveFrom}</span> to{' '}
                    <span className="allocation-nowrap">{rule.effectiveTo ?? 'Open'}</span></td>
                <td><SavedRuleTargets rule={rule} subscription={subscription} departments={departments}/></td>
                <td>{currency ?? 'Currency unavailable'}</td>
                <td>{!inMonth ? 'Rule outside selected month' : item?.estimate
                    ? formatFinanceMoney(item.estimate.currency, item.estimate.amount)
                    : estimateIssues[item?.estimateIssue] ?? 'No recorded estimate'}</td>
                <td>{!inMonth ? 'Rule outside selected month'
                    : <MoneyLines totals={item?.posted ?? []} empty={missingPosting(item)}/>}</td>
                <td><span className="admin-records-status-badge" data-rule-status={status}>{ruleStatuses[status]}</span></td>
                <td><div className="allocation-row-actions">
                    <ActionIconButton icon={Calculator} label="Preview calculation" aria-label={'Preview calculation for ' + name}
                        onClick={() => onPreview(subscription)}/>
                    {canEdit(rule, subscription) && <ActionIconButton icon={Pencil} label="Edit Rule"
                        aria-haspopup="dialog" aria-label={'Edit rule for ' + name}
                        onClick={event => onEdit(rule, subscription, event.currentTarget)}/>}
                </div></td>
            </tr>;
        })}
    </AdminDataTable>;
}

export function AllocationPreviewPanel({ preview, subscription, month }) {
    const heading = useId();
    const data = preview?.data;
    const departments = data?.rollups?.departments ?? [];
    const byCurrency = new Map();
    for (const row of departments) byCurrency.set(row.currency, [...(byCurrency.get(row.currency) ?? []), row]);
    return <aside className="admin-records-card allocation-panel allocation-side-panel" aria-labelledby={heading}
        aria-busy={Boolean(preview && !preview.data && !preview.error) || undefined}>
        <div className="admin-records-header">
            <h2 id={heading}><PieChart size={17} aria-hidden="true"/> Department Cost Breakdown</h2>
        </div>
        <div className="allocation-card-body">
            {!preview && <p className="allocation-muted">
                {subscription ? 'Choose Preview Calculation to see how ' + subscriptionLabel(subscription) + ' splits across departments for ' + month + '.'
                    : 'No department preview yet.'}
            </p>}
            {preview && !preview.data && !preview.error && <p className="allocation-status" role="status">Calculating&hellip;</p>}
            {data && <>
                <p className="allocation-side-period"><strong>{subscriptionLabel(subscription)}</strong> &middot; {data.month}</p>
                <div className="allocation-side-badges">
                    <span className="admin-records-status-badge">Preview &middot; not posted</span>
                    {(data.isDemo || subscription.isDemo) &&
                        <span className="admin-records-status-badge">Sample &middot; excluded from official expenditure</span>}
                </div>
                {data.totals.map(total => {
                    const unallocated = sumByCurrency([total.unusedAmount, total.unattributedAmount, total.pendingAmount]
                        .filter(value => value != null).map(amount => ({ currency: total.currency, amount })));
                    return <dl key={total.currency ?? 'none'} className="admin-records-details allocation-side-totals">
                        <div><dt>Recognized</dt><dd>{formatFinanceMoney(total.currency, total.recognizedAmount) ?? dash}</dd></div>
                        <div><dt>Allocated</dt><dd>{formatFinanceMoney(total.currency, total.allocatedAmount) ?? dash}</dd></div>
                        <div><dt>Unallocated</dt><dd><MoneyLines totals={unallocated}/></dd></div>
                    </dl>;
                })}
                {byCurrency.size ? [...byCurrency].map(([currency, rows]) => {
                    const scale = rows.reduce((sum, row) => sum + Math.abs(Number(row.amount)), 0);
                    return <ul key={currency} className="allocation-chart-bars allocation-side-bars"
                        aria-label={'Department split in ' + currency}>
                        {rows.map(row => <li key={row.id}>
                            <span>{row.name || 'Department #' + row.id}</span>
                            <span className="allocation-chart-track" aria-hidden="true">
                                <span style={{ width: (scale > 0 ? Math.abs(Number(row.amount)) / scale * 100 : 0) + '%' }}/>
                            </span>
                            <strong>{formatFinanceMoney(currency, row.amount) ?? dash}</strong>
                        </li>)}
                    </ul>;
                }) : <p className="allocation-muted">No department allocation for this month.</p>}
            </>}
        </div>
    </aside>;
}

const monthColumns = ['Subscription', 'Month status', 'Approval reference', 'Posted', 'Locked'];

export function OfficialLedger({ headingId, month, rows, selected, children }) {
    const countsId = useId();
    const counts = { unposted: 0, posted: 0, closed: 0 };
    for (const { item } of rows ?? []) {
        if (item) counts[item.monthStatus] += 1;
    }
    const history = selected ? [] : (rows ?? []).filter(({ item }) =>
        item && (item.monthStatus !== 'unposted' || item.approvalReference || item.postedAt || item.closedAt));
    return <section className="admin-records-card allocation-panel" aria-labelledby={headingId}>
        <details className="allocation-ledger">
            <summary aria-labelledby={headingId} aria-describedby={rows ? countsId : undefined}>
                <span id={headingId}>Official Ledger</span>
                {rows && <span className="allocation-ledger-counts" id={countsId}>
                    {Object.entries(monthStatuses).map(([key, label]) =>
                        <span key={key} data-month-status={key}>{label} {counts[key]}</span>)}
                </span>}
            </summary>
            {history.length > 0 && <AdminDataTable regionLabel={'Posting history for ' + month} columns={monthColumns}
                caption={'Posting history for ' + month} className="allocation-month-table" paginationKey={rows}>
                {history.map(({ subscription, item }) => <tr key={subscription.id}>
                    <td>{subscriptionLabel(subscription)}{subscription.isDemo && <small className="allocation-sample-tag">Sample</small>}</td>
                    <td><span className="admin-records-status-badge" data-month-status={item.monthStatus ?? 'unposted'}>
                        {monthStatuses[item.monthStatus ?? 'unposted']}</span>
                        {item.legacy && <small className="allocation-money-line">Legacy</small>}</td>
                    <td>{item.approvalReference ?? (item.legacy ? 'Approval not recorded' : 'No approval reference')}</td>
                    <td>{item.postedAt ? String(item.postedAt).slice(0, 10) : item.legacy ? 'Date not recorded' : 'Not posted'}</td>
                    <td>{item.closedAt ? String(item.closedAt).slice(0, 10) : item.monthStatus === 'closed'
                        ? 'Date not recorded' : 'Not locked'}</td>
                </tr>)}
            </AdminDataTable>}
            {children}
        </details>
    </section>;
}
