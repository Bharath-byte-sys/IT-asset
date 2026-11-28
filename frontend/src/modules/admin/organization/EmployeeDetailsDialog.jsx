import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { employeesApi } from '../../../api/employees.api.js';
import { statusLabel } from '../records/subscriptionPresentation.js';
import { EmployeeOrganizationHistory } from './EmployeeOrganizationHistory.jsx';
import { buhNameLabel, employeeCodeLabel } from './organizationPages.js';

function LicenseAllocations({ title, rows, empty }) {
    const heading = useId();
    return <section className="organization-history" aria-labelledby={heading}>
        <h3 id={heading}>{title}</h3>
        {rows.length ? <div className="admin-data-table-scroll employee-allocation-history" role="region"
            aria-labelledby={heading} tabIndex={0}>
            <table className="admin-data-table">
                <thead><tr>{['Subscription', 'Vendor', 'Product', 'License type', 'Seat', 'Status',
                    'Effective date', 'Allocated', 'Revoked', 'Expires'].map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
                <tbody>{rows.map(row => <tr key={row.id}>
                    <td>{row.subscriptionName}</td><td>{row.vendorName ?? '—'}</td><td>{row.productName ?? '—'}</td>
                    <td>{row.licenseTypeName ?? '—'}</td><td>{row.seatNumber ?? '—'}</td>
                    <td>{statusLabel(row.status)}{row.pendingDeallocation && <span className="employee-pending-deallocation">Pending deallocation</span>}</td>
                    <td>{row.effectiveDate ?? '—'}</td><td>{row.allocatedAt?.slice(0, 10) ?? '—'}</td>
                    <td>{row.revokedAt?.slice(0, 10) ?? '—'}</td><td>{row.expiryDate ?? '—'}</td>
                </tr>)}</tbody>
            </table>
        </div> : <p>{empty}</p>}
    </section>;
}

export function EmployeeDetailsDialog({ id, developmentPreview, employeeCodesHidden, handleSessionError, onClose }) {
    const dialogRef = useRef(null);
    const titleId = useId();
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void employeesApi.detail(id, controller.signal).then(employee => {
            if (!controller.signal.aborted) setResult({ attempt, employee });
        }).catch(failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) {
                setResult({ attempt, error: failure.message || 'Could not load employee details.' });
            }
        });
        return () => controller.abort();
    }, [id, attempt, handleSessionError]);

    const current = result?.attempt === attempt ? result : null;
    const employee = current?.employee;
    return <dialog className="admin-records-dialog organization-employee-dialog employee-details-dialog"
        ref={dialogRef} aria-labelledby={titleId} aria-busy={!current || undefined}
        onCancel={event => { event.preventDefault(); onClose(); }}>
        <div className="admin-records-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close employee details" onClick={onClose}>
                <X size={20} aria-hidden="true"/>
            </button>
            <div className="organization-form">
                <h2 id={titleId}>Employee details</h2>
                {!current && <p role="status">Loading employee details...</p>}
                {current?.error && <div>
                    <p className="organization-form-error" role="alert">{current.error}</p>
                    <button type="button" className="admin-records-button" onClick={() => setAttempt(value => value + 1)}>Retry details</button>
                </div>}
                {employee && <>
                    <dl className="organization-buh-facts">
                        <div><dt>Employee Name</dt><dd>{employee.fullName}</dd></div>
                        <div><dt>Employee ID</dt><dd>{employeeCodeLabel(employee.employeeCode, developmentPreview, employeeCodesHidden)}</dd></div>
                        <div><dt>Official Email</dt><dd>{employee.workEmail ?? '—'}</dd></div>
                        <div><dt>Designation</dt><dd>{employee.designation ?? '—'}</dd></div>
                        <div><dt>Reporting Manager</dt><dd>{employee.reportingManager?.fullName ?? 'Unassigned'}</dd></div>
                        <div><dt>Employment Status</dt><dd>{statusLabel(employee.employmentStatus)}</dd></div>
                        <div><dt>BUH</dt><dd>{buhNameLabel(employee.buh)}</dd></div>
                        <div><dt>Division</dt><dd>{employee.division?.divisionName ?? 'Unassigned'}</dd></div>
                        <div><dt>Department</dt><dd>{employee.department?.departmentName ?? 'Unassigned'}</dd></div>
                        {employee.exitDate && <div><dt>Exit Date</dt><dd>{employee.exitDate}</dd></div>}
                        {employee.exitRemarks && <div><dt>Exit Remarks</dt><dd>{employee.exitRemarks}</dd></div>}
                    </dl>
                    {employee.allocations && <>
                        <LicenseAllocations title="Active license allocations" rows={employee.allocations.active}
                            empty="No active license allocations."/>
                        <LicenseAllocations title="Historical license allocations" rows={employee.allocations.history}
                            empty="No historical license allocations."/>
                    </>}
                    {employee.organizationHistory && <EmployeeOrganizationHistory data={employee.organizationHistory}/>}
                </>}
            </div>
        </div>
    </dialog>;
}
