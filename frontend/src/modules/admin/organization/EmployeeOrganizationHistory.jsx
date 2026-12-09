import { useEffect, useId, useState } from 'react';
import { organizationApi } from '../../../api/organization.api.js';
import { buhLabel } from './organizationPages.js';

export function useEmployeeOrganizationHistory(employeeId, handleSessionError) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    useEffect(() => {
        if (employeeId == null) return undefined;
        const controller = new AbortController();
        void organizationApi.getEmployeeOrganizationHistory(employeeId, controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ attempt, employeeId, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResult({ attempt, employeeId, error: error.message || 'Could not load organization history.' });
            }
        });
        return () => controller.abort();
    }, [employeeId, handleSessionError, attempt]);
    const current = result?.attempt === attempt && result.employeeId === employeeId ? result : null;
    return { ...current, loading: employeeId != null && current == null, retry: () => setAttempt(value => value + 1) };
}

export function EmployeeOrganizationHistory({ data }) {
    const heading = useId();
    const hasBaseline = data.items.some(period => period.source === 'baseline');
    return <section className="organization-history" aria-labelledby={heading}>
        <h3 id={heading}>Organization History</h3>
        {data.items.length ? <>
            <p>Effective-to dates are exclusive. An open period has no end date.</p>
            {hasBaseline && <p>Organization history before the recorded baseline is unknown.</p>}
            <ol className="organization-history-periods">
                {data.items.map(period => <li key={period.id}>
                    <dl className="organization-buh-facts organization-history-facts">
                        <div><dt>BUH</dt><dd>{buhLabel(period.buh)}</dd></div>
                        <div><dt>Division</dt><dd>{period.division?.divisionName ?? '—'}</dd></div>
                        <div><dt>Department</dt><dd>{period.department?.departmentName ?? '—'}</dd></div>
                        <div><dt>Effective from</dt><dd>{period.effectiveFrom}</dd></div>
                        <div><dt>Effective to</dt><dd>{period.effectiveTo ?? 'Open'}</dd></div>
                        <div><dt>Status</dt><dd>{period.status === 'current' ? 'Current' : 'Closed'}</dd></div>
                        {period.actorName && <div><dt>Recorded by</dt><dd>{period.actorName}</dd></div>}
                        <div className="organization-history-reason"><dt>Reason</dt>
                            <dd>{period.reason ?? (period.source === 'baseline' ? 'Recorded baseline' : 'Not recorded')}</dd></div>
                    </dl>
                </li>)}
            </ol>
        </> : <p>No organization history is recorded for this employee.</p>}
    </section>;
}
