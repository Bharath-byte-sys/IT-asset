import { Eye, X } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { licenseApi } from '../../api/license.api.js';
import { DEFAULT_PAGE_SIZE } from '../../components/common/usePagination.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { displayedValue, statusLabel } from '../admin/records/subscriptionPresentation.js';
import { FinancialDetails } from '../finance/FinancialDetails.jsx';
import { AllocationDetailDialog } from './LicenseAllocationsPage.jsx';
import { licensePercentageLabel } from './license-metric-presentation.js';

const allocationColumns = ['Allocation ID', 'Employee', 'Status', 'Effective date', 'Actions'];

function PoolAllocations({ poolId, handleSessionError }) {
    const heading = useId();
    const [request, setRequest] = useState({ page: 1 });
    const [result, setResult] = useState(null);
    const [allocation, setAllocation] = useState(null);

    useEffect(() => {
        const controller = new AbortController();
        void licenseApi.listAllocations(controller.signal, { poolId, page: request.page, pageSize: DEFAULT_PAGE_SIZE })
            .then(data => {
                if (!controller.signal.aborted) setResult({ request, data });
            }).catch(error => {
                if (!controller.signal.aborted && !handleSessionError(error)) setResult({ request, error });
            });
        return () => controller.abort();
    }, [handleSessionError, poolId, request]);

    const current = result?.request === request ? result : null;
    const data = current?.data;
    const pagination = data ? {
        page: data.page, totalPages: Math.max(1, Math.ceil(data.total / data.pageSize)), totalRecords: data.total,
        firstRecord: data.total ? (data.page - 1) * data.pageSize + 1 : 0,
        lastRecord: Math.min(data.page * data.pageSize, data.total),
        setPage: page => setRequest({ page }),
    } : undefined;

    function closeAllocation() {
        const trigger = allocation.trigger;
        setAllocation(null);
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
    }

    return <section className="license-pool-related" aria-labelledby={heading}>
        <h3 id={heading}>Related allocations</h3>
        {!current && <p role="status">Loading related allocations...</p>}
        {current?.error?.status === 403 && <p>You do not have permission to view allocation records.</p>}
        {current?.error && current.error.status !== 403 && <div role="alert">
            <p>{current.error.message || 'Could not load related allocations.'}</p>
            <button type="button" className="admin-records-button" onClick={() => setRequest({ ...request })}>Retry</button>
        </div>}
        {data && !data.items.length && <p>No related allocations found.</p>}
        {data?.items.length > 0 && <AdminDataTable headingId={heading} columns={allocationColumns}
            serverPagination={pagination}>
            {data.items.map(item => <tr key={item.id}>
                <td>{item.id}</td>
                <td>{displayedValue(item.employeeName)}</td>
                <td>{displayedValue(statusLabel(item.status))}</td>
                <td>{displayedValue(item.effectiveDate)}</td>
                <td><ActionIconButton icon={Eye} label="View" aria-haspopup="dialog"
                    aria-label={'View allocation ' + item.id}
                    onClick={event => setAllocation({ id: item.id, trigger: event.currentTarget })}/></td>
            </tr>)}
        </AdminDataTable>}
        {allocation && <AllocationDetailDialog id={allocation.id} onClose={closeAllocation}
            handleSessionError={handleSessionError}/>}
    </section>;
}

export function LicensePoolDetailDialog({ pool, onClose, handleSessionError }) {
    const dialog = useRef(null);
    const heading = useId();

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        dialog.current.close();
        onClose();
    }

    const details = [
        ['Pool ID', pool.id],
        ['Vendor', pool.vendorName],
        ['Product', pool.productName],
        ['Original Subscription', pool.subscriptionId == null
            ? pool.subscriptionName : pool.subscriptionName + ' (#' + pool.subscriptionId + ')'],
        ['License Type', pool.licenseTypeName],
        ['Purchased Seats', pool.purchasedQuantity],
        ['Assigned Seats', pool.assignedQuantity],
        ['Pending Reservations', pool.pendingQuantity],
        ['Occupied Seats', pool.reservedQuantity],
        ['Available Seats', pool.availableQuantity],
        ['Utilization Percentage', licensePercentageLabel(pool.utilizationPercentage, pool.purchasedQuantity)],
        ['Pool Status', statusLabel(pool.poolStatus)],
        ['Subscription Status', statusLabel(pool.subscriptionStatus)],
    ];

    return <dialog ref={dialog} className="admin-records-dialog license-pool-details-dialog" aria-labelledby={heading}
        onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close pool details"
                onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>License pool details</h2>
            <dl className="admin-records-details">
                {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{displayedValue(value)}</dd></div>)}
            </dl>
            <FinancialDetails poolId={pool.id} handleSessionError={handleSessionError}/>
            <PoolAllocations poolId={pool.id} handleSessionError={handleSessionError}/>
            <button type="button" className="admin-records-button" onClick={close}>Close</button>
        </div>
    </dialog>;
}
