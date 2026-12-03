import { PackagePlus } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useId } from 'react';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { displayedValue, statusLabel } from '../admin/records/subscriptionPresentation.js';

const columns = ['Subscription ID', 'Subscription Name', 'Vendor', 'Product', 'Status', 'Classification',
    'Existing type and pool', 'Verified purchased quantity', 'Setup status', 'Missing information'];
const actionColumns = [...columns, 'Actions'];

export const candidateClassification = {
    combined_service_review: 'Combined Service Review',
    service_review: 'Service Review',
    domain: 'Domain',
    website: 'Website',
    rental: 'Rental',
    spare: 'Spare',
    usage: 'Usage review',
    general: 'General',
};

export function availablePoolTypes(types, candidate) {
    return types.filter(type => type.status === 'active' &&
        !candidate.existingPools.some(pool => String(pool.licenseTypeId) === String(type.id)));
}

export function PoolMissingInformation({ candidate }) {
    return candidate.missingInformation.length ? <ul className="license-setup-list">
        {candidate.missingInformation.map(reason => <li key={reason}>{reason}</li>)}
    </ul> : null;
}

export function LicensePoolCandidates({ candidates, choices, types, canCreate, onSelect, paginationKey }) {
    const heading = useId();
    const eligibleIds = new Set(choices.map(choice => String(choice.id)));
    return <section className="admin-records-card" aria-labelledby={heading}>
        <header className="admin-records-header">
            <h2 id={heading}>License pool candidates</h2>
        </header>
        <AdminDataTable headingId={heading} columns={canCreate ? actionColumns : columns}
            className="license-setup-candidates-table" paginationKey={paginationKey}>
            {candidates.length ? candidates.map(item => <tr key={item.id}>
                <td>{item.id}</td>
                <td>{item.name}</td>
                <td>{displayedValue(item.vendorName)}</td>
                <td>{displayedValue(item.productName)}</td>
                <td>{statusLabel(item.status)}</td>
                <td>{candidateClassification[item.classification]}</td>
                <td>{item.existingPools.length ? <ul className="license-setup-list">
                    {item.existingPools.map(pool => <li key={pool.id}>
                        {pool.licenseTypeName} (pool #{pool.id}, {pool.purchasedQuantity} purchased)
                        {typeof pool.isExclusive === 'boolean' && <small className="license-setup-detail">
                            {pool.isExclusive ? 'Exclusive' : 'Non-exclusive'}
                        </small>}
                    </li>)}
                </ul> : 'None'}</td>
                <td aria-label={item.verifiedPurchasedQuantity == null
                    ? (item.existingPools.length > 1 ? 'See individual pool quantities' : 'Unverified') : undefined}>
                    {item.verifiedPurchasedQuantity}
                </td>
                <td>
                    {item.setupStatus === 'configured' ? 'Configured' : 'Needs evidence'}
                    {item.sourceVerificationStatus === 'unverified' &&
                        <small className="license-setup-detail">Source unverified for seats</small>}
                </td>
                <td><PoolMissingInformation candidate={item}/></td>
                {canCreate && <td>
                    {eligibleIds.has(String(item.id)) && availablePoolTypes(types, item).length > 0 &&
                        <ActionIconButton icon={PackagePlus} label="Prepare pool" aria-haspopup="dialog"
                            aria-label={'Prepare pool for subscription ' + item.id}
                            onClick={event => onSelect(event, item.id)}/>}
                </td>}
            </tr>) : <tr><td colSpan={canCreate ? actionColumns.length : columns.length}>No license pool candidates found.</td></tr>}
        </AdminDataTable>
    </section>;
}
