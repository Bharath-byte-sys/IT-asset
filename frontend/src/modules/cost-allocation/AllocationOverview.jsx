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

export function summarizeSampleAllocations(items, month) {
    const samples = items.map(item => savedMonthPostings(item, month).illustrative).filter(Boolean);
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

const illustrativeNotice = 'Illustrative \u2014 not officially posted';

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

export function AllocationSummary({ month, asOf, items, sample, official, estimateMissingCount }) {
    const genuine = items.filter(item => !item.isDemo);
    const estimated = sumByCurrency(genuine.map(item => item.estimate).filter(Boolean));
    const planning = genuine.flatMap(item => item.unverifiedEstimate ? [item.unverifiedEstimate] : []);
    const unverified = sumByCurrency(planning.filter(item => !item.verified));
    const verifiedDraft = sumByCurrency(planning.filter(item => item.verified));
    const hasEstimate = estimated.length > 0 || planning.length > 0;
    const hasOfficial = official.totals.length > 0;
    const hasSample = sample.totals.length > 0;
    const posted = hasOfficial ? official : sample;
    const source = hasOfficial ? 'OFFICIAL' : hasSample ? 'DEMO' : null;
    const postedNote = hasOfficial ? official.subscriptionCount + ' posted subscription month' + (official.subscriptionCount === 1 ? '' : 's')
        : hasSample ? 'Fictional SAMPLE allocations for ' + month : 'No months posted for ' + month;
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
        <SummaryCard label="Posted Cost" icon={BadgeCheck} note={postedNote}>
            {source && <small className="allocation-sample-tag">{source}</small>}
            <MoneyLines totals={posted.totals} empty="Not posted"/>
        </SummaryCard>
        <SummaryCard label="Unallocated Cost" icon={CircleDollarSign} note="Posted unused, pending and unattributed cost">
            {source && <small className="allocation-sample-tag">{source}</small>}
            <MoneyLines totals={posted.unallocated} empty="Not available"/>
        </SummaryCard>
    </dl>;
}

const ruleColumns = ['Subscription', 'Vendor', 'Product', 'Method', 'Effective', 'Departments', 'Currency',
    'Estimated monthly', 'Posted', 'Status', 'Actions'];

function RuleEstimate({ item }) {
    const planning = item?.unverifiedEstimate;
    const estimate = item?.estimate ?? planning ?? item?.sampleEstimate;
    if (estimate) {
        const qualifier = item.estimate ? null : planning
            ? planning.verified ? 'Planning estimate' : 'UNVERIFIED' : 'Illustrative estimate';
        return <>
            {formatFinanceMoney(estimate.currency, estimate.amount) ?? 'Missing price'}
            {qualifier && <small className="allocation-sample-tag">{qualifier}</small>}
        </>;
    }
    const issue = estimateIssues[item?.estimateIssue];
    if (item?.estimateIssue === 'ONE_TIME_PURCHASE' || item?.sampleEstimateIssue === 'ONE_TIME_PURCHASE') {
        return 'One-time purchase';
    }
    return <>Missing price{issue && <small className="allocation-sample-tag">{issue}</small>}</>;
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

function PostedAmounts({ label, totals }) {
    return <div role="group" aria-label={label}>
        <small className="allocation-sample-tag">{label}</small>
        <MoneyLines totals={totals} empty="Posted amount unavailable"/>
    </div>;
}

function RulePosting({ official, sample, illustrative, officialRecord }) {
    if (!illustrative && !officialRecord) return 'No posting';
    return <>
        {official.length > 0 ? <PostedAmounts label="Official posted" totals={official}/>
            : officialRecord && <span>Posted amount unavailable</span>}
        {illustrative && <PostedAmounts label="SAMPLE Posted" totals={sample}/>}
    </>;
}

export function AllocationRulesTable({ headingId, rows, month, departments, onPreview, onEdit, canEdit, emptyMessage, emptyAction }) {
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
            const estimate = item?.estimate ?? item?.unverifiedEstimate ?? item?.sampleEstimate;
            const isDemo = subscription.isDemo || item?.isDemo;
            const posted = item?.isOfficial && !isDemo ? item.posted ?? [] : [];
            const { illustrative, officialRecord } = savedMonthPostings(item, month);
            const sample = sumByCurrency(illustrative?.amounts ?? []);
            const currencies = [...new Set([rule?.currency ?? subscription.currency, estimate?.currency,
                ...posted.map(total => total.currency), ...sample.map(total => total.currency)].filter(Boolean))];
            const name = subscriptionLabel(subscription);
            return <tr key={rule ? 'rule-' + rule.id : 'subscription-' + subscription.id}>
                <td>{name}{subscription.isDemo && <small className="allocation-sample-tag">Sample</small>}</td>
                <td>{subscription.vendorName ?? dash}</td>
                <td>{subscription.productName ?? dash}</td>
                <td>
                    {rule ? allocationMethods[rule.method] ?? 'Unavailable' : ruleLabel}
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
                <td>{rule ? <SavedRuleTargets rule={rule} subscription={subscription} departments={departments}/> : 'No rule targets'}</td>
                <td>{currencies.join(', ') || 'Not available'}</td>
                <td>{totalsNote ?? <RuleEstimate item={item}/>}</td>
                <td>{totalsNote ?? <RulePosting official={posted} sample={sample}
                    illustrative={illustrative} officialRecord={officialRecord}/>}</td>
                <td><span className="admin-records-status-badge" data-rule-status={status ?? undefined}>
                    {status ? ruleStatuses[status] : 'Not configured'}</span></td>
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
        {allocation.issue === 'NO_OWNING_DEPARTMENT' &&
            <p className="allocation-muted">An owning department or an applicable allocation rule is required to split this estimate.</p>}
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
            {official && <section className="allocation-card-body" aria-label="Official posted allocation">
                <p className="allocation-side-period">Official posted for {month}</p>
                <BreakdownTotals label="Official posted total" totals={official.totals}
                    allocated={official.allocated} unallocated={official.unallocated}/>
                <DepartmentBars departments={official.departments} label="Official posted department split in "/>
            </section>}
            {hasSample && <section className="allocation-card-body" aria-label="Illustrative allocation">
                <p className="allocation-sample-tag" role="note">{illustrativeNotice}</p>
                <p className="allocation-side-period">{month}</p>
                <BreakdownTotals label="Illustrative total" totals={sample.totals}
                    allocated={sample.allocated} unallocated={sample.unallocated}/>
                <DepartmentBars departments={sample.departments} label="Illustrative department split in "/>
            </section>}
            {hasProjection && <section className="allocation-card-body" aria-label="SAMPLE preview">
                <p className="allocation-sample-tag" role="note">{samplePreview?.label ?? 'SAMPLE allocation preview'}</p>
                {projected.totals.length > 0 && <>
                    <BreakdownTotals label="SAMPLE projected total" totals={projected.totals}
                        allocated={projected.allocated} unallocated={projected.unallocated}/>
                    <DepartmentBars departments={projected.departments} label="SAMPLE preview department split in "/>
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
                        {(data.isDemo || subscription.isDemo) &&
                            <span className="admin-records-status-badge">{illustrativeNotice}</span>}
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
