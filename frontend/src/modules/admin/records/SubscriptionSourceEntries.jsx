import { useId } from 'react';
import { Pencil } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { displayedValue, formatSubscriptionMoney, subscriptionBillingLabel } from './subscriptionPresentation.js';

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

export function SubscriptionSourceEntries({ id, entries, scrollable = false, subscriptionFields = [], hideHeading = false, onEdit }) {
    const headingId = useId();
    const noteId = useId();
    const hasCorrections = entries.some(entry => entry.corrected === true);
    const entryColumns = hasCorrections ? columns.map(column => column.replace(/^Original /u, 'Source ')) : columns;
    const heading = <h3 id={headingId} className={hideHeading ? 'admin-sr-only' : undefined}>Source entries ({entries.length})</h3>;
    return <section className="subscription-source-entries" id={id} aria-labelledby={headingId}>
        {onEdit ? <div className="admin-records-actions">
            {heading}
            <button className="admin-records-button" type="button" aria-haspopup="dialog"
                onClick={event => onEdit(event.currentTarget)}>Edit All</button>
        </div> : heading}
        <p id={noteId}>{hasCorrections ? 'Unverified source amounts include saved corrections.' : 'Unverified source amounts. INR and USD are shown as recorded.'}
            {subscriptionFields.length > 0 && ' Subscription details and seats apply to the whole subscription.'}
        </p>
        <div className={scrollable ? 'admin-data-table-scroll' : undefined}
            role={scrollable ? 'region' : undefined} aria-label={scrollable ? 'Source entry columns' : undefined}
            tabIndex={scrollable ? 0 : undefined}>
            <table className="admin-data-table subscription-source-table" aria-labelledby={headingId} aria-describedby={noteId}>
                <thead><tr>{[...entryColumns, ...subscriptionFields.map(([label]) => label), ...(onEdit ? ['Actions'] : [])]
                    .map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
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
                    {subscriptionFields.map(([label, value]) => <td key={label}>{displayedValue(value)}</td>)}
                    {onEdit && <td><ActionIconButton icon={Pencil} label="Edit"
                        aria-label={'Edit source entry ' + entry.sourceKey} aria-haspopup="dialog"
                        onClick={event => onEdit(event.currentTarget, entry)}/></td>}
                </tr>)}</tbody>
            </table>
        </div>
    </section>;
}
