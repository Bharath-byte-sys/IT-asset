import { useId } from 'react';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { BuhExpenditureChart } from './BuhExpenditureChart.jsx';

// Phase 1 SAMPLE scenarios attached to existing subscriptions (read-only source until the classified financial
// records are migrated). Every figure carries a SAMPLE label and stays apart from the official totals above.
const missing = '\u2014';
const words = value => value == null ? missing : String(value).replaceAll('_', ' ').replace(/^\w/u, letter => letter.toUpperCase());

function cents(amount) {
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/u.exec(String(amount ?? ''));
    return match ? BigInt(match[1] + match[2] + (match[3] ?? '').padEnd(2, '0')) : 0n;
}
function amountText(value) {
    const sign = value < 0n ? '-' : '';
    const digits = (value < 0n ? -value : value).toString().padStart(3, '0');
    return sign + digits.slice(0, -2) + '.' + digits.slice(-2);
}
// Sum lines per (group, currency) into chart rows.
function grouped(lines, name) {
    const totals = new Map();
    for (const line of lines) {
        const key = name(line) + '\u0000' + line.currency;
        totals.set(key, (totals.get(key) ?? 0n) + cents(line.amount));
    }
    return [...totals].map(([key, value]) => {
        const [label, currency] = key.split('\u0000');
        return { name: label, currency, amount: amountText(value) };
    }).sort((a, b) => a.currency.localeCompare(b.currency) || (cents(b.amount) > cents(a.amount) ? 1 : -1));
}
const moneyList = rows => rows.length ? rows.map(row => formatFinanceMoney(row.currency, row.amount) ?? missing).join(' + ') : 'None';

export function SampleBadge() {
    return <span className="buh-sample-badge" title="Fictional sample data — not company expenditure">SAMPLE</span>;
}

// Applies the tab's Division / Department / Month selection to the already-authorized sample lines.
export function filterSample(data, { divisionId, departmentId, month } = {}) {
    const matches = row => (!divisionId || String(row.divisionId) === String(divisionId))
        && (!departmentId || String(row.departmentId) === String(departmentId));
    const lines = [];
    const scenarios = [];
    for (const scenario of data.scenarios) {
        const scenarioLines = scenario.lines.filter(line => matches(line)
            && (!month || Number(line.periodMonth.slice(5, 7)) === Number(month)));
        const ownerMatches = scenario.organization.departmentId != null && matches(scenario.organization) && !month;
        if (!scenarioLines.length && !ownerMatches && (divisionId || departmentId || month)) continue;
        lines.push(...scenarioLines);
        scenarios.push({ ...scenario, lines: scenarioLines });
    }
    return { lines, scenarios };
}

export function BuhSampleSubscriptions({ data, filters, showDivisionBreakdown }) {
    const heading = useId();
    const { lines, scenarios } = filterSample(data, filters);
    const months = [...new Set(lines.map(line => line.periodMonth))].sort();
    const chartProps = { amountLabel: 'Sample posted amount', emptyText: 'No sample allocation lines for this selection.' };
    const charts = [
        ['department', 'Sample cost by Department', 'Department', line => line.departmentName ?? 'Department ' + line.departmentId],
        ...(showDivisionBreakdown ? [['division', 'Sample cost by Division', 'Division', line => line.divisionName ?? missing]] : []),
        ['buh', 'Sample cost by BUH', 'BUH', line => line.buhName ?? missing],
        ['subscription', 'Sample cost by Subscription', 'Subscription',
            line => scenarios.find(item => item.scenarioRef === line.scenarioRef)?.subscription.name ?? line.scenarioRef],
    ];
    return <section className="buh-report-section buh-sample-subscriptions" aria-labelledby={heading} data-testid="buh-sample-subscriptions">
        <h2 id={heading}>Sample subscription scenarios <SampleBadge/></h2>
        <p className="buh-sample-note">Fictional Phase 1 scenarios on existing subscriptions. They are not company expenditure,
            approvals or invoices and are excluded from the official figures above.</p>
        {!scenarios.length ? <p>No sample scenarios for this selection.</p> : <>
            <dl className="buh-sample-counts">
                <div><dt>Sample posted <SampleBadge/></dt><dd data-testid="buh-sample-total">{moneyList(grouped(lines, () => 'total'))}</dd></div>
                <div><dt>Posting months</dt><dd>{months.join(', ') || 'None'}</dd></div>
                <div><dt>Allocation lines</dt><dd>{lines.length}</dd></div>
                <div><dt>Scenarios</dt><dd>{scenarios.length}</dd></div>
            </dl>
            <div className="buh-chart-grid">
                {charts.map(([key, title, label, name]) => <BuhExpenditureChart key={key} title={title} label={label}
                    rows={grouped(lines, name)} {...chartProps}/>)}
            </div>
            <section className="dashboard-card" aria-labelledby={heading + '-scenarios'}>
                <h3 id={heading + '-scenarios'}>Sample scenarios, approvals and postings</h3>
                <AdminDataTable headingId={heading + '-scenarios'} className="buh-sample-table" paginationKey={scenarios}
                    columns={['Subscription', 'Scenario', 'Department / Division / BUH', 'Scenario status', 'Approval', 'Posting', 'Sample posted']}>
                    {scenarios.map(item => <tr key={item.scenarioRef}>
                        <td>{item.subscription.name} <small>#{item.subscription.id} · {words(item.subscription.status)}</small></td>
                        <td>{item.scenarioRef} <SampleBadge/></td>
                        <td>{item.organization.departmentName ?? 'Organization-wide'}
                            {item.organization.divisionName && <small> {item.organization.divisionName} · {item.organization.buhName}</small>}</td>
                        <td>{words(item.scenarioStatus)}</td>
                        <td>{item.approvalStatus ? words(item.approvalStatus.status) + ' (sample, read-only)' : 'None'}</td>
                        <td>{item.months.map(month => month.periodMonth + ' ' + (month.status === 'closed' ? 'locked' : 'posted')).join(', ') || 'Not posted'}</td>
                        <td>{moneyList(grouped(item.lines, () => 'total'))}</td>
                    </tr>)}
                </AdminDataTable>
            </section>
            {lines.length > 0 && <details className="dashboard-card buh-sample-lines">
                <summary>Sample allocation lines ({lines.length})</summary>
                <AdminDataTable className="buh-sample-table" paginationKey={lines}
                    columns={['Month', 'Subscription', 'Department', 'Division', 'BUH', 'Basis', 'Sample amount', 'Status']}>
                    {lines.map(line => <tr key={line.key}>
                        <td>{line.periodMonth}</td>
                        <td>{scenarios.find(item => item.scenarioRef === line.scenarioRef)?.subscription.name ?? line.scenarioRef}</td>
                        <td>{line.departmentName ?? missing}</td><td>{line.divisionName ?? missing}</td><td>{line.buhName ?? missing}</td>
                        <td>{words(line.basis)}</td>
                        <td>{formatFinanceMoney(line.currency, line.amount) ?? missing} <SampleBadge/></td>
                        <td>{line.isLocked ? 'Locked' : 'Posted'}</td>
                    </tr>)}
                </AdminDataTable>
            </details>}
        </>}
    </section>;
}
