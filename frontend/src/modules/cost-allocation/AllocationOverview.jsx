import { Calculator, CircleDollarSign, Pencil, PieChart } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useId } from 'react';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { RecordedAt } from '../subscription-contract/ContractResource.jsx';
import { ruleStatuses } from './AllocationFilters.jsx';
import { allocationMethods, departmentLabel, hasSeatAllocation, hasUserAllocation, ruleMethod, seatAllocationSummary, subscriptionLabel, userAllocationSummary } from './allocation-presentation.js';

const dash = '—';
const estimateIssues = {
    PURCHASE_UNVERIFIED: 'Purchase verification required',
    NO_APPLICABLE_FINANCIAL_PERIOD: 'No applicable financial period',
    ONE_TIME_PURCHASE: 'One-time purchase',
    INCOMPLETE_FINANCIAL_PERIOD: 'Price, currency or billing cycle unavailable',
};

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

// A real subscription with a recorded cost for the month is never described by SAMPLE amounts.
export function hasRecordedCost(item) {
    return Boolean(item && !item.isDemo && (item.isOfficial || item.financialPeriods?.length));
}

export function summarizeSampleAllocations(items, month) {
    const samples = items.filter(item => !hasRecordedCost(item)).map(item => savedMonthPostings(item, month).illustrative).filter(Boolean);
    return allocationBreakdown(samples.flatMap(sample => sample.amounts), samples.flatMap(sample => sample.departments));
}

function allocationBreakdown(amounts, departmentRows) {
    const totals = sumByCurrency(amounts);
    const bucketTotals = entries => {
        const byCurrency = new Map(sumByCurrency(entries).map(total => [total.currency, total]));
        return totals.map(({ currency }) => byCurrency.get(currency) ?? { currency, amount: '0.00' });
    };
    const departments = new Map();
    for (const row of departmentRows) {
        const key = row.id + '|' + row.currency;
        if (!departments.has(key)) departments.set(key, []);
        departments.get(key).push(row);
    }
    return {
        totals,
        allocated: bucketTotals(amounts.filter(row => row.bucket === 'allocated')),
        unallocated: bucketTotals(amounts.filter(row => row.bucket !== 'allocated')),
        departments: [...departments.values()].map(rows => ({ ...rows[0], amount: sumByCurrency(rows)[0].amount })),
    };
}

function allocatedDepartments(lines) {
    return lines.filter(line => line.bucket === 'allocated' && line.departmentId != null)
        .map(line => ({ id: line.departmentId, name: line.departmentName, currency: line.currency, amount: line.amount }));
}

export function scopePostedAllocations(item, month, matchesLine) {
    const { illustrative } = savedMonthPostings(item, month);
    const sampleItems = (illustrative?.items ?? []).filter(matchesLine);
    const postedItems = item.isOfficial && !item.isDemo ? (item.postedItems ?? []).filter(matchesLine) : [];
    const official = allocationBreakdown(postedItems, []);
    return {
        ...item,
        sample: sampleItems.length ? { ...illustrative, items: sampleItems, amounts: sampleItems,
            departments: allocatedDepartments(sampleItems) } : null,
        postedItems, isOfficial: postedItems.length > 0, posted: official.totals, unallocated: official.unallocated,
        ...(!postedItems.length && { postedAt: null, legacy: false, monthStatus: 'unposted' }),
    };
}

export function summarizeOfficialAllocations(items) {
    const verified = items.filter(item => item.isOfficial && !item.isDemo && item.posted?.length);
    const lines = verified.flatMap(item => item.postedItems ?? []);
    const detail = allocationBreakdown(lines, allocatedDepartments(lines));
    return {
        totals: sumByCurrency(verified.flatMap(item => item.posted)),
        unallocated: sumByCurrency(verified.flatMap(item => item.unallocated ?? [])),
        subscriptionCount: verified.length,
        detail: detail.totals.length ? detail : null,
    };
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

function SummaryCard({ label, icon: Icon, children, note }) {
    return <div className="allocation-stat allocation-summary-card">
        <dt><span className="allocation-stat-icon"><Icon size={20} strokeWidth={1.75} aria-hidden="true"/></span>{label}</dt>
        <dd>{children}</dd>
        {note && <dd className="allocation-summary-note">{note}</dd>}
    </div>;
}

export function AllocationSummary({ asOf, items, sample, official, estimateMissingCount }) {
    const genuine = items.filter(item => !item.isDemo);
    const estimated = sumByCurrency(genuine.map(item => item.estimate).filter(Boolean));
    const planning = genuine.flatMap(item => item.unverifiedEstimate ? [item.unverifiedEstimate] : []);
    const unverified = sumByCurrency(planning.filter(item => !item.verified));
    const verifiedDraft = sumByCurrency(planning.filter(item => item.verified));
    const hasEstimate = estimated.length > 0 || planning.length > 0;
    const hasOfficial = official.totals.length > 0;
    const posted = hasOfficial ? official : sample;
    const estimateNote = estimateMissingCount ? estimateMissingCount + ' active subscriptions without a usable estimate'
        : estimated.length ? 'Recorded monthly equivalent as of ' + asOf
            : !hasEstimate && items.length === 1 ? estimateIssues[items[0].estimateIssue] : null;
    return <dl className="allocation-stats allocation-summary" aria-label="Cost allocation summary">
        <SummaryCard label="Estimated Monthly Cost" icon={Calculator} note={estimateNote}>
            <MoneyLines totals={estimated} empty={hasEstimate ? null : 'Not available'}/>
            {unverified.length > 0 && <><small className="allocation-sample-tag">UNVERIFIED monthly estimate</small>
                <MoneyLines totals={unverified}/></>}
            {verifiedDraft.length > 0 && <><small className="allocation-sample-tag">Verified planning estimate &middot; not posted</small>
                <MoneyLines totals={verifiedDraft}/></>}
        </SummaryCard>
        <SummaryCard label="Unallocated Cost" icon={CircleDollarSign} note="Posted unused, pending and unattributed cost">
            <MoneyLines totals={posted.unallocated} empty="Not available"/>
        </SummaryCard>
    </dl>;
}

export function owningOrganizationName(name, id) {
    return name ?? (id == null ? 'Not assigned' : 'Not available');
}

export function FinancialPeriodEffectiveDates({ periods, loading = false }) {
    const dates = [...new Set((periods ?? []).map(period => period.effectiveFrom).filter(Boolean))];
    if (!dates.length) return loading ? 'Loading…' : 'Not available';
    return dates.map((date, index) =>
        <span key={date}>{index > 0 && ', '}<time className="allocation-nowrap" dateTime={date}>{date}</time></span>);
}

export function AllocationConfigurationStatus({ rows, month }) {
    const statuses = [...new Set(rows.map(({ rule, automatic }) => rule ? ruleStatus(rule, month) : automatic ? 'automatic' : null))];
    if (!statuses.length) return null;
    const label = status => status === 'automatic' ? 'Allocated automatically' : status ? ruleStatuses[status] : 'Not configured';
    return <div className="admin-records-actions" role="group" aria-label="Allocation configuration status">
        {statuses.map(status => <span key={status ?? 'unconfigured'} className="admin-records-status-badge"
            data-rule-status={status ?? undefined}>{label(status)}</span>)}
    </div>;
}

// The split recorded on the subscription itself (its users' departments). No separate rule is needed.
export function SubscriptionUserAllocation({ allocation }) {
    const heading = useId();
    const unattributed = allocation.unattributedUsers;
    return <section className="allocation-card-body allocation-user-allocation" aria-labelledby={heading}
        data-testid="subscription-user-allocation">
        <h3 id={heading}>Already allocated from the subscription</h3>
        <p className="allocation-muted">
            The subscription records {userAllocationSummary(allocation)}. Its cost is split by these users, so no separate
            allocation rule is needed. To change the split, correct the users&apos; division and department in the
            subscription&apos;s Source entries.
        </p>
        <AdminDataTable headingId={heading} columns={['Department', 'Division', 'BUH', 'Users']}
            className="allocation-line-table" paginationKey={allocation}>
            {allocation.departments.map(row => <tr key={row.departmentId}>
                <td>{row.departmentName ?? 'Department #' + row.departmentId}</td>
                <td>{row.divisionName ?? dash}</td>
                <td>{row.buhName ?? (row.buhId != null ? 'BUH #' + row.buhId : dash)}</td>
                <td>{row.users}</td>
            </tr>)}
        </AdminDataTable>
        {unattributed > 0 && <p className="allocation-status">
            {unattributed} of {allocation.totalUsers} users have no matching department, so their share stays unattributed.
        </p>}
    </section>;
}

const ruleColumns = ['Subscription', 'Owning Department', 'Owning Division', 'Financial Period Effective Date',
    'Estimated Monthly', 'Method', 'Rule effective dates', 'Actions'];

function RuleEstimate({ item }) {
    const planning = item?.unverifiedEstimate;
    const estimate = item?.estimate ?? planning ?? item?.sampleEstimate;
    if (estimate) {
        const qualifier = item.estimate ? null : planning
            ? planning.verified ? 'Planning estimate' : 'UNVERIFIED' : 'Estimate';
        return <>
            {formatFinanceMoney(estimate.currency, estimate.amount) ?? 'Missing price'}
            {qualifier && <small className="allocation-sample-tag">{qualifier}</small>}
        </>;
    }
    const issue = item?.hasApplicableFinancialPeriod && item.estimateIssue === 'NO_APPLICABLE_FINANCIAL_PERIOD'
        ? 'No monthly estimate at the cutoff date' : estimateIssues[item?.estimateIssue];
    if (item?.estimateIssue === 'ONE_TIME_PURCHASE' || item?.sampleEstimateIssue === 'ONE_TIME_PURCHASE') {
        return 'One-time purchase';
    }
    return issue ?? 'Missing price';
}

export function savedMonthPostings(item, month) {
    const sample = item?.sample;
    const illustrative = sample?.dataClass === 'sample' && sample.month === month
        && (sample.subscriptionId == null || String(sample.subscriptionId) === String(item.subscriptionId))
        && ['posted', 'closed'].includes(sample.status) ? sample : null;
    const officialRecord = Boolean(item?.isOfficial || item?.postedAt || item?.legacy
        || ['posted', 'closed'].includes(item?.monthStatus));
    return { illustrative, officialRecord };
}

export function AllocationRulesTable({ headingId, rows, month, onPreview, onEdit, canEdit, emptyMessage, emptyAction }) {
    // Rows arrive in newest-first rule order for each subscription. A month total belongs to the subscription once.
    const monthlyRows = new Map();
    for (const row of rows) {
        const id = row.subscription.id;
        if (!monthlyRows.has(id) && (!row.rule || ruleStatus(row.rule, month) === 'active')) monthlyRows.set(id, row);
    }
    if (!rows.length) return <div className="allocation-card-body">
        <p>{emptyMessage}</p><p>{emptyAction}</p>
    </div>;
    return <AdminDataTable headingId={headingId} columns={ruleColumns} className="allocation-rules-table"
        paginationKey={rows}>
        {rows.map(row => {
            const { rule, ruleLabel, subscription, item } = row;
            const status = rule ? ruleStatus(rule, month) : null;
            const monthly = monthlyRows.get(subscription.id);
            const outside = rule && status !== 'active';
            const totalsNote = outside ? 'Outside selected period'
                : monthly !== row ? 'See monthly total on rule #' + monthly.rule.id : null;
            const name = subscriptionLabel(subscription);
            return <tr key={rule ? 'rule-' + rule.id : 'subscription-' + subscription.id}>
                <td>{name}</td>
                <td>{owningOrganizationName(subscription.departmentName, subscription.departmentId)}</td>
                <td>{owningOrganizationName(subscription.divisionName, subscription.divisionId)}</td>
                <td><FinancialPeriodEffectiveDates periods={item?.financialPeriods}/></td>
                <td>{totalsNote ?? <RuleEstimate item={item}/>}</td>
                <td>
                    {rule ? allocationMethods[ruleMethod(rule)] ?? 'Unavailable' : ruleLabel}
                    {!rule && row.automatic && hasSeatAllocation(subscription) &&
                        <small className="allocation-money-line">{seatAllocationSummary(subscription)}</small>}
                    {!rule && row.automatic && hasUserAllocation(subscription) &&
                        <small className="allocation-money-line">{userAllocationSummary(subscription.userAllocation)}</small>}
                    {rule && (rule.createdAt || rule.createdBy != null || rule.financeClassification) && <details className="allocation-rule-record">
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
                <td>{rule ? <><span className="allocation-nowrap">{rule.effectiveFrom}</span> to{' '}
                    <span className="allocation-nowrap">{rule.effectiveTo ?? 'Open'}</span></> : dash}</td>
                <td><div className="allocation-row-actions">
                    <ActionIconButton icon={Calculator} label="Preview calculation" aria-label={'Preview calculation for ' + name}
                        onClick={() => onPreview(subscription)}/>
                    {rule && canEdit(rule, subscription) && <ActionIconButton icon={Pencil} label="Edit Rule"
                        aria-haspopup="dialog" aria-label={'Edit rule for ' + name}
                        onClick={event => onEdit(rule, subscription, event.currentTarget)}/>}
                </div></td>
            </tr>;
        })}
    </AdminDataTable>;
}


function DepartmentBars({ departments, label = 'Department split in ' }) {
    const byCurrency = new Map();
    for (const row of departments) byCurrency.set(row.currency, [...(byCurrency.get(row.currency) ?? []), row]);
    if (!byCurrency.size) return <p className="allocation-muted">No department allocation for this month.</p>;
    return [...byCurrency].map(([currency, rows]) => {
        const scale = rows.reduce((sum, row) => sum + Math.abs(Number(row.amount)), 0);
        return <ul key={currency} className="allocation-chart-bars allocation-side-bars" aria-label={label + currency}>
            {rows.map(row => <li key={row.id}>
                <span>{row.name || 'Department #' + row.id}</span>
                <span className="allocation-chart-track" aria-hidden="true">
                    <span style={{ width: (scale > 0 ? Math.abs(Number(row.amount)) / scale * 100 : 0) + '%' }}/>
                </span>
                <strong>{formatFinanceMoney(currency, row.amount) ?? 'Not available'}</strong>
            </li>)}
        </ul>;
    });
}

function BreakdownTotals({ label, totals, allocated, unallocated }) {
    return <dl className="admin-records-details allocation-side-totals">
        <div><dt>{label}</dt><dd><MoneyLines totals={totals} empty="Not available"/></dd></div>
        <div><dt>Allocated</dt><dd><MoneyLines totals={allocated} empty="Not available"/></dd></div>
        <div><dt>Unallocated</dt><dd><MoneyLines totals={unallocated} empty="Not available"/></dd></div>
    </dl>;
}

function PlanningBreakdown({ estimate }) {
    const { currency, allocation } = estimate;
    const departments = allocation.lines.map(line => ({
        id: line.departmentId, name: departmentLabel(line), currency, amount: line.amount,
    }));
    const allocated = sumByCurrency(departments);
    return <>
        <span className="admin-records-status-badge">{estimate.label}</span>
        <BreakdownTotals label="Monthly estimate" totals={[{ currency, amount: estimate.monthlyAmount }]}
            allocated={allocated.length ? allocated : [{ currency, amount: '0.00' }]}
            unallocated={[{ currency, amount: allocation.unattributedAmount }]}/>
        <DepartmentBars departments={departments} label="Estimated department split in "/>
        {allocation.issue === 'ALLOCATION_RULE_UNAVAILABLE' && <p className="allocation-muted">Allocation rule not configured.</p>}
        {allocation.issue === 'NO_OWNING_DEPARTMENT' &&
            <p className="allocation-muted">The saved dedicated rule requires an owning department.</p>}
    </>;
}

export function AllocationPreviewPanel({ preview, subscription, month, official, sample, sampleMonth, samplePreview, sampleAction,
    portfolioSamplePreviews, sampleError, onMonthChange, onRetry, missingEstimate }) {
    const heading = useId();
    const data = preview?.data;
    const planning = !data?.isDemo ? data?.unverifiedEstimate : null;
    const hasSample = sample.totals.length > 0;
    const recognized = data?.totals ?? [];
    const projections = samplePreview ? [samplePreview] : portfolioSamplePreviews;
    const hasProjection = projections.length > 0;
    const projected = allocationBreakdown(projections.flatMap(entry => entry.items),
        projections.flatMap(entry => entry.rollups?.departments ?? []));
    const reasons = [...new Set(projections.map(entry => entry.reason).filter(Boolean))];
    const projectionReason = samplePreview?.reason ?? (reasons.length === 1 ? reasons[0] : null);
    return <aside className="admin-records-card allocation-panel allocation-side-panel" aria-labelledby={heading}
        aria-busy={Boolean(preview && !preview.data && !preview.error) || undefined}>
        <div className="admin-records-header">
            <h2 id={heading}><PieChart size={17} aria-hidden="true"/> Department Cost Breakdown</h2>
        </div>
        <div className="allocation-card-body">
            {official && <section className="allocation-card-body" aria-label="Posted allocation">
                <p className="allocation-side-period">Official posted for {month}</p>
                <BreakdownTotals label="Posted total" totals={official.totals}
                    allocated={official.allocated} unallocated={official.unallocated}/>
                <DepartmentBars departments={official.departments} label="Posted department split in "/>
            </section>}
            {hasSample && <section className="allocation-card-body" aria-label="Illustrative allocation">

                <p className="allocation-side-period">{month}</p>
                <BreakdownTotals label="Posted total" totals={sample.totals}
                    allocated={sample.allocated} unallocated={sample.unallocated}/>
                <DepartmentBars departments={sample.departments} label="Posted department split in "/>
            </section>}
            {hasProjection && <section className="allocation-card-body" aria-label="SAMPLE preview">
                <p className="allocation-sample-tag" role="note">Allocation preview</p>
                {projected.totals.length > 0 && <>
                    <BreakdownTotals label="Projected total" totals={projected.totals}
                        allocated={projected.allocated} unallocated={projected.unallocated}/>
                    <DepartmentBars departments={projected.departments} label="Preview department split in "/>
                </>}
                {projectionReason && <p className="allocation-muted">{projectionReason}</p>}
                {sampleAction}
            </section>}
            {sampleError && <p className="allocation-status" role="alert">{sampleError}</p>}
            {!hasSample && sampleMonth && <button className="admin-records-button" type="button" onClick={() => onMonthChange(sampleMonth)}>
                View {sampleMonth} illustrative allocations
            </button>}
            {!preview && !official && !hasSample && !hasProjection && (subscription || !sampleMonth) && <p className="allocation-muted">
                {missingEstimate ? 'Not available. No usable source estimate or department split is saved.'
                    : subscription ? 'Choose Preview Calculation to see how ' + subscriptionLabel(subscription) + ' splits across departments for ' + month + '.'
                        : 'Choose a subscription to see its department breakdown.'}
            </p>}
            {preview && !data && !preview.error && <p className="allocation-status" role="status">Calculating&hellip;</p>}
            {preview?.error && onRetry && <p className="allocation-status" role="alert">
                {preview.error.message} <button type="button" className="admin-records-button" onClick={onRetry}>Retry</button>
            </p>}
            {data && (planning || recognized.length > 0) && <>
                <p className="allocation-side-period"><strong>{subscriptionLabel(subscription)}</strong> &middot; {data.month}</p>
                {planning ? <PlanningBreakdown estimate={planning}/> : <>
                    <div className="allocation-side-badges">
                        <span className="admin-records-status-badge">Preview &middot; not posted</span>
                    </div>
                    <BreakdownTotals label="Recognized"
                        totals={recognized.map(total => ({ currency: total.currency, amount: total.recognizedAmount }))}
                        allocated={recognized.map(total => ({ currency: total.currency, amount: total.allocatedAmount }))}
                        unallocated={sumByCurrency(recognized.flatMap(total =>
                            [total.unusedAmount, total.unattributedAmount, total.pendingAmount]
                                .map(amount => ({ currency: total.currency, amount }))))}/>
                    <DepartmentBars departments={data.rollups?.departments ?? []}/>
                </>}
            </>}
            {data && !planning && !recognized.length && !hasSample && !hasProjection &&
                <p className="allocation-muted">Not available. No department allocation for this month.</p>}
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
                    <td>{subscriptionLabel(subscription)}</td>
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
