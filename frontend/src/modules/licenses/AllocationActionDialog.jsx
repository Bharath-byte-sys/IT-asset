import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client.js';
import { licenseApi } from '../../api/license.api.js';

const operations = {
    allocate: { title: 'Allocate License', action: 'Allocate License', target: 'Employee' },
    revoke: { title: 'Revoke License', action: 'Revoke License' },
    reassign: { title: 'Reassign License', action: 'Reassign License', target: 'New employee' },
    revokeAll: { title: 'Revoke All Licenses', action: 'Revoke All' },
};
const reasonLimit = 400;
const notesLimit = 500;
const utcDate = () => new Date().toISOString().slice(0, 10);

function poolIssue(pool) {
    if (!pool) return '';
    if (pool.eligibility && pool.eligibility.code !== 'eligible') {
        return pool.eligibility.message || 'This license pool is ineligible for allocation.';
    }
    return pool.availableQuantity <= 0 ? 'No available seats.' : '';
}

function employeeIssue(employee) {
    return employee?.eligibility && employee.eligibility.code !== 'eligible'
        ? employee.eligibility.message || 'This employee is ineligible.' : '';
}

function AllocationLookup({ kind, label, selected, onSelect, excludeId, handleSessionError }) {
    const id = useId();
    const [input, setInput] = useState('');
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const query = input.trim();
    const isPool = kind === 'pools';
    const matching = result?.query === query && result?.attempt === attempt ? result : null;
    const items = matching?.items?.filter(item => excludeId == null || String(item.id) !== String(excludeId)) ?? [];

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void licenseApi.lookupAllocations(kind, query, controller.signal).then(items => {
                if (!controller.signal.aborted) setResult({ query, attempt, items });
            }).catch(error => {
                if (!controller.signal.aborted && !handleSessionError(error)) {
                    setResult({ query, attempt, message: error.message || 'Could not load ' + kind + '.' });
                }
            });
        }, query ? 200 : 0);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [attempt, handleSessionError, kind, query]);

    function optionLabel(item) {
        const issue = isPool ? poolIssue(item) : employeeIssue(item);
        const label = isPool ? item.name + ' (' + item.availableQuantity + ' available)'
            : [item.name, item.email].filter(Boolean).join(' - ');
        return issue ? label + ' / ' + issue : label;
    }

    function changeSearch(event) {
        const value = event.target.value;
        setInput(value);
        if (value.trim() !== query) onSelect(null);
    }

    return <div className="license-action-lookup">
        <label>
            {isPool ? 'Search license pools' : 'Search active employees'}
            <input type="search" value={input} onChange={changeSearch} autoComplete="off" maxLength={100}
                placeholder={isPool ? 'Subscription or license type' : 'Name or email'}
                onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}/>
        </label>
        {matching?.message ? <div className="license-action-errors">
            <p role="alert">{matching.message}</p>
            <button type="button" className="admin-records-button"
                onClick={() => setAttempt(current => current + 1)}>Retry lookup</button>
        </div> : <div className="license-action-lookup-control">
            <label htmlFor={id}>{label}</label>
            <select id={id} value={selected ? String(selected.id) : ''} disabled={!items.length}
                onChange={event => onSelect(items.find(item => String(item.id) === event.target.value) ?? null)}>
                <option value="">{'Select ' + (isPool ? 'a license pool' : 'an employee')}</option>
                {items.map(item => <option key={item.id} value={item.id}
                    disabled={Boolean(isPool ? poolIssue(item) : employeeIssue(item))}>{optionLabel(item)}</option>)}
            </select>
        </div>}
        {!matching && <p role="status">{'Loading ' + (isPool ? 'license pools' : 'employees') + '\u2026'}</p>}
        {matching && !matching.message && !items.length && <p role="status">
            {isPool ? (query ? 'No license pools match this search.' : 'No license pool is configured.')
                : 'No eligible employees found.'}
        </p>}
        {isPool && items.length > 0 && items.every(item => poolIssue(item)) &&
            <ul className="license-action-issues">
                {Array.from(new Set(items.map(poolIssue))).map(issue => <li key={issue}>{issue}</li>)}
            </ul>}
        {selected && (isPool ? <dl className="admin-records-details license-action-selection">
            <div><dt>Subscription</dt><dd>{selected.subscriptionName || selected.name}</dd></div>
            {selected.licenseTypeName && <div><dt>License type</dt><dd>{selected.licenseTypeName}</dd></div>}
            <div><dt>Available capacity</dt><dd>{selected.availableQuantity} of {selected.purchasedQuantity} seats available</dd></div>
        </dl> : <dl className="admin-records-details license-action-selection">
            <div><dt>Employee Code</dt><dd>{selected.employeeCode || 'Unavailable'}</dd></div>
            <div><dt>Employee name</dt><dd>{selected.name}</dd></div>
            <div><dt>Official email</dt><dd>{selected.email || 'Unavailable'}</dd></div>
            <div><dt>BUH</dt><dd>{selected.buhName || 'Unassigned'}</dd></div>
            <div><dt>Division</dt><dd>{selected.divisionName || 'Unassigned'}</dd></div>
            <div><dt>Department</dt><dd>{selected.departmentName || 'Unassigned'}</dd></div>
        </dl>)}
    </div>;
}

export function AllocationActionDialog({ mode, item, onClose, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const pending = useRef(false);
    const headingId = useId();
    const reasonRef = useRef(null);
    const [pool, setPool] = useState(null);
    const [employee, setEmployee] = useState(null);
    const today = utcDate();
    const [allocationDate, setAllocationDate] = useState(utcDate);
    const [effectiveDate, setEffectiveDate] = useState(utcDate);
    const [expiryDate, setExpiryDate] = useState('');
    const [revocationDate, setRevocationDate] = useState(utcDate);
    const [reason, setReason] = useState(mode === 'revokeAll' ? 'Employee exit' : '');
    const [notes, setNotes] = useState('');
    const [error, setError] = useState('');
    const [blocked, setBlocked] = useState(false);
    const [saving, setSaving] = useState(false);
    const operation = operations[mode];
    const closing = mode === 'revoke' || mode === 'revokeAll';

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        if (!pending.current) onClose();
    }

    async function save(event) {
        event.preventDefault();
        if (pending.current || blocked) return;
        const justification = reason.trim();
        const optionalNotes = notes.trim();
        if (mode === 'allocate' && (!pool || poolIssue(pool))) {
            setError(poolIssue(pool) || 'Select a license pool with an available seat.');
            return;
        }
        if (operation.target && (!employee || employeeIssue(employee))) {
            setError(employeeIssue(employee) || 'Select an eligible employee.');
            return;
        }
        if (closing && (!revocationDate || revocationDate > today)) {
            setError('Enter a revocation date on or before today.');
            return;
        }
        if (mode === 'allocate' && (!allocationDate || allocationDate > today || !effectiveDate ||
            effectiveDate < allocationDate || (expiryDate && (expiryDate < effectiveDate || expiryDate < today)))) {
            setError('Use an allocation date on or before today, an effective date on or after allocation, and an expiry on or after both today and the effective date.');
            return;
        }
        if (mode === 'reassign' && (!effectiveDate || effectiveDate < today)) {
            setError('Enter a replacement effective date on or after today.');
            return;
        }
        if (!justification || [...justification].length > reasonLimit) {
            setError('Enter a reason of 1 to ' + reasonLimit + ' characters.');
            reasonRef.current?.focus();
            return;
        }
        if ([...optionalNotes].length > notesLimit) {
            setError('Enter up to ' + notesLimit + ' characters for notes.');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            const reasoned = { reason: justification };
            const dated = { ...reasoned, effectiveDate, ...(optionalNotes && { notes: optionalNotes }) };
            const revocation = { ...reasoned, revocationDate };
            const requests = {
                allocate: () => licenseApi.allocate({ ...dated, poolId: pool.id, employeeId: employee.id,
                    allocationDate, expiryDate: expiryDate || null }),
                reassign: () => licenseApi.reassign(item.id, { ...dated, employeeId: employee.id }),
                revoke: () => licenseApi.revoke(item.id, revocation),
                revokeAll: () => licenseApi.revokeAll(item.employeeId, revocation),
            };
            const saved = await requests[mode]();
            onSaved(saved);
        } catch (failure) {
            if (handleSessionError(failure)) return;
            const status = failure instanceof ApiError ? failure.status : undefined;
            const outcomeUnknown = status == null || status >= 500;
            if (outcomeUnknown || status === 403 || status === 404 || failure?.code === 'LICENSE_ALLOCATION_CLOSED') {
                setBlocked(true);
            }
            setError(outcomeUnknown ? 'The change could not be confirmed. Close this form and check the register before retrying.'
                : failure.message || 'Could not save the license change.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialog} className="admin-records-dialog license-allocation-dialog"
        aria-labelledby={headingId} aria-busy={saving || undefined}
        onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close license action"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={headingId}>{operation.title}</h2>
            {item && <dl className="admin-records-details license-action-current">
                {item.subscriptionName && <div><dt>Subscription</dt><dd>{item.subscriptionName}</dd></div>}
                {item.licenseTypeName && <div><dt>License type</dt><dd>{item.licenseTypeName}</dd></div>}
                <div><dt>Employee</dt><dd>{item.employeeName}</dd></div>
                {mode === 'revokeAll' && <div><dt>All outstanding licenses</dt><dd>{item.totalOutstandingCount ?? item.outstandingCount}</dd></div>}
            </dl>}
            {mode === 'reassign' && <p>The current assignment closes when you save. Its expiry date carries over to the replacement.</p>}
            {closing ? <p>{mode === 'revokeAll'
                ? "Confirm the date and reason for releasing all of this employee's outstanding seats."
                : 'Confirm the date and reason for releasing the seat.'}</p>
                : <p>A future effective date reserves a seat immediately and keeps the assignment pending until that date.
                    {mode === 'allocate' && ' Expiry releases the seat after the selected UTC date.'}</p>}
            <form className="license-action-form" noValidate onSubmit={save}>
                <fieldset disabled={saving || blocked}>
                    {mode === 'allocate' && <AllocationLookup kind="pools" label="License pool"
                        selected={pool} onSelect={setPool} handleSessionError={handleSessionError}/>}
                    {operation.target && <AllocationLookup kind="employees" label={operation.target} excludeId={item?.employeeId}
                        selected={employee} onSelect={setEmployee} handleSessionError={handleSessionError}/>}
                    <div className="license-action-dates">
                        {mode === 'allocate' && <label>Allocation date
                            <input type="date" value={allocationDate} max={today} required
                                onChange={event => setAllocationDate(event.target.value)}/>
                        </label>}
                        {closing ? <label>Revocation date
                            <input type="date" value={revocationDate} max={today} required
                                onChange={event => setRevocationDate(event.target.value)}/>
                        </label> : <label>Effective date
                            <input type="date" value={effectiveDate} min={mode === 'reassign' ? today : allocationDate} required
                                onChange={event => setEffectiveDate(event.target.value)}/>
                        </label>}
                        {mode === 'allocate' && <label>Expiry date <span>(optional)</span>
                            <input type="date" value={expiryDate} min={effectiveDate > today ? effectiveDate : today}
                                onChange={event => setExpiryDate(event.target.value)}/>
                        </label>}
                    </div>
                    <label>
                        Reason
                        <textarea ref={reasonRef} rows={3} value={reason} required
                            onChange={event => setReason(event.target.value)} aria-describedby={headingId + '-reason'}/>
                    </label>
                    <p id={headingId + '-reason'}>Up to {reasonLimit} characters.</p>
                    {!closing && <label>Notes <span>(optional)</span>
                        <textarea rows={3} value={notes} onChange={event => setNotes(event.target.value)} maxLength={notesLimit}/>
                    </label>}
                </fieldset>
                {error && <p className="license-action-error" role="alert">{error}</p>}
                {saving && <p role="status">Saving license change&hellip;</p>}
                <div className="admin-records-actions">
                    <button type="submit" className="admin-records-button admin-records-primary" disabled={saving || blocked}>
                        {operation.action}
                    </button>
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
