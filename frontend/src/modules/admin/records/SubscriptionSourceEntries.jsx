import { useId } from 'react';

const columns = ['Domain ID or email', 'Billing cycle', 'Original INR', 'Original USD',
    'Division', 'Department', 'Source Head', 'Finance Terms'];
const noValue = '\u2014';

const hasValue = value => value != null && value !== '';
const sourceValue = value => hasValue(value) ? value : noValue;

function SourceAmounts({ yearly, monthly }) {
    if (!hasValue(yearly) && !hasValue(monthly)) return noValue;
    return <>
        {hasValue(yearly) && <span>{yearly} yearly</span>}
        {hasValue(monthly) && <span>{monthly} monthly</span>}
    </>;
}

export function SubscriptionSourceEntries({ id, entries, scrollable = false }) {
    const headingId = useId();
    const noteId = useId();
    return <section className="subscription-source-entries" id={id} aria-labelledby={headingId}>
        <h3 id={headingId}>Source entries ({entries.length})</h3>
        <p id={noteId}>Unverified source amounts. INR and USD are shown as recorded.</p>
        <div className={scrollable ? 'admin-data-table-scroll' : undefined}
            role={scrollable ? 'region' : undefined} aria-label={scrollable ? 'Source entry columns' : undefined}
            tabIndex={scrollable ? 0 : undefined}>
            <table className="admin-data-table subscription-source-table" aria-labelledby={headingId} aria-describedby={noteId}>
                <thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
                <tbody>{entries.map(entry => <tr key={entry.sourceKey}>
                    <td><span>{sourceValue(entry.identifier)}</span>
                        {entry.sourceKey && <small className="subscription-source-reference">{entry.sourceKey}</small>}
                    </td>
                    <td>{sourceValue(entry.billingCycle)}</td>
                    <td className="subscription-source-amounts"><SourceAmounts yearly={entry.yearlyInrAmount} monthly={entry.monthlyInrAmount}/></td>
                    <td className="subscription-source-amounts"><SourceAmounts yearly={entry.yearlyUsdAmount} monthly={entry.monthlyUsdAmount}/></td>
                    <td>{sourceValue(entry.division)}</td>
                    <td>{sourceValue(entry.department)}</td>
                    <td>{sourceValue(entry.sourceHead)}</td>
                    <td>{sourceValue(entry.financeTerms)}</td>
                </tr>)}</tbody>
            </table>
        </div>
    </section>;
}
