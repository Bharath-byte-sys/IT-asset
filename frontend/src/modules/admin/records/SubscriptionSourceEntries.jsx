import { useId } from 'react';
import { formatSubscriptionMoney, subscriptionBillingLabel } from './subscriptionPresentation.js';

const columns = ['Domain ID or email', 'Billing cycle', 'Original INR', 'Original USD',
    'Division', 'Department', 'Source Head', 'Finance Terms'];
const noValue = '\u2014';

const hasValue = value => value != null && value !== '';
const sourceValue = value => hasValue(value) ? value : noValue;

function SourceAmounts({ currency, amounts }) {
    const formatted = amounts.flatMap(([cycle, amount]) => {
        const value = formatSubscriptionMoney(currency, amount, cycle);
        return value == null ? [] : [<span key={cycle}>{value}</span>];
    });
    return formatted.length ? formatted : noValue;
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
                    <td>{subscriptionBillingLabel(entry.billingCycle) ?? noValue}</td>
                    <td className="subscription-source-amounts">
                        <SourceAmounts currency="INR" amounts={[
                            ['two_year', entry.twoYear], ['three_year', entry.threeYear],
                            ['yearly', entry.yearlyInrAmount], ['monthly', entry.monthlyInrAmount],
                        ]}/>
                    </td>
                    <td className="subscription-source-amounts">
                        <SourceAmounts currency="USD" amounts={[
                            ['yearly', entry.yearlyUsdAmount], ['monthly', entry.monthlyUsdAmount],
                        ]}/>
                    </td>
                    <td>{sourceValue(entry.division)}</td>
                    <td>{sourceValue(entry.department)}</td>
                    <td>{sourceValue(entry.sourceHead)}</td>
                    <td>{sourceValue(entry.financeTerms)}</td>
                </tr>)}</tbody>
            </table>
        </div>
    </section>;
}
