import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { organizationApi, subscriptionOrganizationApi } from '../../../api/organization.api.js';
import { subscriptionApi } from '../../../api/subscription.api.js';
import { SubscriptionMoneyInput, subscriptionAmountInputPattern } from './SubscriptionMoneyInput.jsx';

const optionalText = value => value == null ? '' : String(value);
const isActive = item => item.status?.toLowerCase() === 'active';

function entryFields(entry) {
    return {
        email: entry.canCorrectEmail ? optionalText(entry.identifier) : '',
        divisionId: optionalText(entry.divisionId),
        departmentId: optionalText(entry.departmentId),
        monthlyInrAmount: optionalText(entry.monthlyInrAmount),
        monthlyUsdAmount: optionalText(entry.monthlyUsdAmount),
    };
}

function correctionFor(entry, draft) {
    const before = entryFields(entry);
    const entryChanges = { sourceKey: entry.sourceKey };
    const email = draft.email.trim();
    if (entry.canCorrectEmail && email !== before.email.trim()) entryChanges.email = email;
    for (const field of ['monthlyInrAmount', 'monthlyUsdAmount']) {
        const amount = draft[field].trim();
        if (amount === before[field].trim()) continue;
        if (amount && !subscriptionAmountInputPattern.test(amount)) {
            throw new Error('Enter a valid monthly INR or USD amount for ' + entry.sourceKey + '.');
        }
        entryChanges[field] = amount || null;
    }
    if (draft.divisionId !== before.divisionId || draft.departmentId !== before.departmentId) {
        if (!draft.divisionId) throw new Error('Choose a division for ' + entry.sourceKey + '.');
        entryChanges.divisionId = Number(draft.divisionId);
        entryChanges.departmentId = draft.departmentId ? Number(draft.departmentId) : null;
    }
    return entryChanges;
}

async function loadOrganization(manager, signal) {
    if (manager) {
        const buhs = await subscriptionOrganizationApi.listBuhs(signal);
        const groups = await Promise.all(buhs.map(buh => subscriptionOrganizationApi.listDivisions(signal, { buhId: buh.id })
            .then(divisions => divisions.map(division => ({ ...division, buh })))));
        return { divisions: groups.flat(), departments: [] };
    }
    const [divisions, departments] = await Promise.all([organizationApi.listDivisions(signal), organizationApi.listDepartments(signal)]);
    return {
        divisions: divisions.filter(division => isActive(division) && division.buh?.id != null
            && (division.buh.status == null || isActive(division.buh))),
        departments: departments.filter(department => isActive(department) && department.employeeEligible !== false),
    };
}

function SourceEntryFields({ entry, draft, choices, departments, update, saving }) {
    const divisions = choices?.divisions ?? [];
    const hasDivision = divisions.some(division => String(division.id) === draft.divisionId);
    const hasDepartment = departments.some(department => String(department.id) === draft.departmentId);
    return <fieldset className="subscription-cost-fields" disabled={saving}>
        <legend>{entry.sourceKey}</legend>
        {entry.canCorrectEmail ? <label>Email
            <input type="email" required maxLength={254} value={draft.email}
                onChange={event => update({ email: event.target.value })}/>
        </label> : entry.identifier && <p>{entry.identifier}</p>}
        <div className="subscription-form-row">
            <label>Division
                <select value={draft.divisionId} disabled={!choices}
                    onChange={event => update({ divisionId: event.target.value, departmentId: '' })}>
                    <option value="" disabled={entry.divisionId != null}>
                        {entry.divisionId == null && entry.division ? 'Imported division: ' + entry.division : 'Select a division'}
                    </option>
                    {draft.divisionId && !hasDivision && <option value={draft.divisionId}>
                        {entry.division || 'Saved division'}
                    </option>}
                    {divisions.map(division => <option key={division.id} value={division.id}>
                        {division.divisionName}{division.buh?.displayLabel || division.buh?.name
                            ? ' / ' + (division.buh.displayLabel || division.buh.name) : ''}
                    </option>)}
                </select>
            </label>
            <label>Department
                <select value={draft.departmentId} disabled={!hasDivision}
                    onChange={event => update({ departmentId: event.target.value })}>
                    <option value="">
                        {!draft.divisionId && entry.department ? 'Imported department: ' + entry.department : 'No department'}
                    </option>
                    {draft.departmentId && !hasDepartment && <option value={draft.departmentId}>
                        {entry.department || 'Saved department'}
                    </option>}
                    {departments.map(department => <option key={department.id} value={department.id}>{department.departmentName}</option>)}
                </select>
            </label>
        </div>
        <div className="subscription-form-row">
            <SubscriptionMoneyInput label="Monthly INR amount" currency="INR" billingCycle="monthly"
                value={draft.monthlyInrAmount} onValueChange={monthlyInrAmount => update({ monthlyInrAmount })}/>
            <SubscriptionMoneyInput label="Monthly USD amount" currency="USD" billingCycle="monthly"
                value={draft.monthlyUsdAmount} onValueChange={monthlyUsdAmount => update({ monthlyUsdAmount })}/>
        </div>
    </fieldset>;
}

export function SubscriptionSourceEntryEditor({ subscription, entries, bulk, workspace, onClose, onSaved, handleSessionError }) {
    const heading = useId();
    const dialog = useRef(null);
    const pending = useRef(false);
    const errorRef = useRef(null);
    const [fields, setFields] = useState(() => entries.map(entryFields));
    const [choices, setChoices] = useState(null);
    const [managerDepartments, setManagerDepartments] = useState(() => new Map());
    const [lookupError, setLookupError] = useState('');
    const [lookupAttempt, setLookupAttempt] = useState(0);
    const [saveError, setSaveError] = useState('');
    const [saving, setSaving] = useState(false);
    const manager = workspace === 'manager';
    const divisionKeys = manager ? [...new Set(fields.map(field => field.divisionId).filter(Boolean))].sort().join(',') : '';

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    useLayoutEffect(() => {
        if (saveError) errorRef.current?.focus();
    }, [saveError]);

    useEffect(() => {
        const controller = new AbortController();
        void loadOrganization(manager, controller.signal).then(result => {
            if (!controller.signal.aborted) setChoices(result);
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setLookupError(error.message || 'Could not load organization choices.');
            }
        });
        return () => controller.abort();
    }, [manager, lookupAttempt, handleSessionError]);

    useEffect(() => {
        if (!divisionKeys || !choices) return;
        const controller = new AbortController();
        const selected = new Set(divisionKeys.split(','));
        const divisions = choices.divisions.filter(division => selected.has(String(division.id)));
        void Promise.all(divisions.map(division => {
            const filters = { divisionId: division.id, buhId: division.buh.id };
            return subscriptionOrganizationApi.listDepartments(controller.signal, filters)
                .then(departments => [String(division.id), departments]);
        })).then(groups => {
            if (!controller.signal.aborted) setManagerDepartments(current => new Map([...current, ...groups]));
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setLookupError(error.message || 'Could not load department choices.');
            }
        });
        return () => controller.abort();
    }, [choices, divisionKeys, handleSessionError]);

    function close() {
        if (pending.current) return;
        dialog.current.close();
        onClose();
    }

    function update(index, changes) {
        setFields(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...changes } : row));
        setSaveError('');
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current) return;
        setSaveError('');
        try {
            const changed = entries.map((entry, index) => correctionFor(entry, fields[index]))
                .filter(entry => Object.keys(entry).length > 1);
            if (changed.length === 0) {
                close();
                return;
            }
            pending.current = true;
            setSaving(true);
            const saved = await subscriptionApi.updateSourceEntries(subscription.id, subscription.revision, changed);
            dialog.current.close();
            onSaved(saved);
        } catch (error) {
            if (!handleSessionError(error)) setSaveError(error.message || 'Could not save source entries.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialog} className="admin-records-dialog subscription-editor" aria-labelledby={heading}
        aria-busy={saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close source entry editor"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <form className="subscription-form" onSubmit={submit}>
                <h2 id={heading}>{bulk ? 'Edit all source entries' : 'Edit source entry'}</h2>
                <p>{subscription.subscriptionName}</p>
                <p>Corrections apply to source entries for this subscription. Monthly amounts are unverified.</p>
                {!choices && !lookupError && <p role="status">Loading organization choices...</p>}
                {lookupError && <div className="admin-records-actions">
                    <p className="subscription-form-error" role="alert">{lookupError}</p>
                    <button className="admin-records-button" type="button" disabled={saving} onClick={() => {
                        setLookupError('');
                        setChoices(null);
                        setLookupAttempt(attempt => attempt + 1);
                    }}>Retry organization choices</button>
                </div>}
                {entries.map((entry, index) => {
                    const draft = fields[index];
                    const departments = manager ? managerDepartments.get(draft.divisionId) ?? []
                        : choices?.departments.filter(department => String(department.division?.id) === draft.divisionId) ?? [];
                    return <SourceEntryFields key={entry.sourceKey} entry={entry} draft={draft} choices={choices}
                        departments={departments} saving={saving} update={changes => update(index, changes)}/>;
                })}
                {saveError && <p ref={errorRef} tabIndex={-1} className="subscription-form-error" role="alert">{saveError}</p>}
                <div className="admin-records-actions subscription-form-actions">
                    <button type="submit" className="admin-records-button admin-records-primary" disabled={saving}>
                        {saving ? 'Saving...' : 'Save'}
                    </button>
                    <button type="button" className="admin-records-button" onClick={close} disabled={saving}>Cancel</button>
                </div>
            </form>
        </div>
    </dialog>;
}
