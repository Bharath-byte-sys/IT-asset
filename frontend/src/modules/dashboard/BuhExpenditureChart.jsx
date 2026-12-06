import { useId } from 'react';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceAmount, formatFinanceMoney } from '../finance/finance-presentation.js';

const missing = '\u2014';
const empty = 'No approved expenditure for this selection.';

function chartMagnitude(amount) {
    const match = /^-?(\d+)(?:\.(\d{1,2}))?$/u.exec(String(amount));
    return match ? BigInt(match[1] + (match[2] ?? '').padEnd(2, '0')) : 0n;
}

function rowLabel(row) {
    return row.month ?? row.name ?? missing;
}

// Sample sections pass their own wording so fictional figures are never described as approved expenditure.
export function BuhExpenditureChart({ title, label, rows, unavailable, amountLabel = 'Approved posted amount', emptyText = empty }) {
    const heading = useId();
    const groups = new Map();
    for (const item of rows ?? []) {
        if (!groups.has(item.currency)) groups.set(item.currency, []);
        groups.get(item.currency).push({ item, magnitude: chartMagnitude(item.amount) });
    }

    return <section className="dashboard-card buh-chart" aria-labelledby={heading}>
        <h3 id={heading}>{title}</h3>
        {unavailable ? <p>Unavailable</p> : !groups.size ? <p>{emptyText}</p> : <>
            <div className="buh-chart-series" role="group" aria-label={title + ' chart'}>
                {[...groups].map(([currency, entries]) => {
                    const maximum = entries.reduce((max, entry) => entry.magnitude > max ? entry.magnitude : max, 0n);
                    return <div key={currency}>
                        <h4>{currency}</h4>
                        <ol aria-label={currency + ' expenditure'}>
                            {entries.map(({ item, magnitude }, index) => {
                                const width = maximum === 0n ? 0 : Number(magnitude * 10_000n / maximum) / 100;
                                return <li key={index}>
                                    <div className="buh-chart-label">
                                        <span>{rowLabel(item)}</span>
                                        <strong>{formatFinanceMoney(currency, item.amount) ?? missing}</strong>
                                    </div>
                                    <div className="buh-chart-track" aria-hidden="true">
                                        <span className="buh-chart-bar" style={{ width: width + '%' }}/>
                                    </div>
                                </li>;
                            })}
                        </ol>
                    </div>;
                })}
            </div>
            <details className="buh-chart-data">
                <summary>View data table</summary>
                <AdminDataTable headingId={heading} columns={[label, 'Currency', amountLabel]}
                    className="buh-breakdown-table" paginationKey={rows}>
                    {rows.map((row, index) => <tr key={index}>
                        <td>{rowLabel(row)}</td><td>{row.currency}</td><td>{formatFinanceAmount(row.amount) ?? missing}</td>
                    </tr>)}
                </AdminDataTable>
            </details>
        </>}
    </section>;
}
