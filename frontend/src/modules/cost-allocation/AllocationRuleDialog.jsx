import { Plus, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import {
    allocationMethods, availableMethods, departmentLabel, setupGap, subscriptionLabel, targetMethods,
} from './allocation-presentation.js';

const newTarget = key => ({ key, departmentId: '' });

function monthBounds(month) {
    const [year, number] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate();
    return { effectiveFrom: month + '-01', effectiveTo: month + '-' + lastDay };
}

function RuleTargets({ targets, departments, method, replaceTargets, addTarget }) {
    const share = { percentage: ['Percentage', '[0-9]{1,3}([.][0-9]{1,4})?'],
        manual: ['Manual amount', '[0-9]{1,12}([.][0-9]{1,2})?'] }[method];
    const shareName = method === 'percentage' ? 'percentage' : 'amount';
    return <fieldset className="allocation-rule-targets">
        <legend>Target departments</legend>
        {method === 'percentage' && <p>Enter positive percentages that total 100%.</p>}
        {method === 'manual' && <p>Use amounts in the subscription currency. The total must reconcile with the recognized cost for the selected month.</p>}
        {method === 'license_based' && <p>Department weights come from dated seat usage.</p>}
        {!departments.length && <p>No target departments are available.</p>}
        {targets.map((target, index) => <div className={'allocation-rule-target' + (share ? ' allocation-rule-target-with-share' : '')} key={target.key}>
            <label>Department {index + 1}
                <select value={target.departmentId} required
                    onChange={event => replaceTargets(targets.map(item => item.key === target.key
                        ? { ...item, departmentId: event.target.value } : item))}>
                    <option value="">Select a department</option>
                    {departments.map(department => <option key={department.id} value={department.id}
                        disabled={targets.some(item => item.key !== target.key && item.departmentId === String(department.id))}>
                        {departmentLabel(department)}
                    </option>)}
                </select>
            </label>
            {share && <label>{share[0]} for department {index + 1}
                <input key={method} name={'share-' + target.key} pattern={share[1]} inputMode="decimal"
                    maxLength={method === 'percentage' ? 8 : 15} defaultValue={target[shareName] ?? ''} required/>
            </label>}
            {targets.length > 1 && <button type="button" className="admin-records-button allocation-remove-target"
                aria-label={'Remove department ' + (index + 1)}
                onClick={() => replaceTargets(targets.filter(item => item.key !== target.key))}><X size={18} aria-hidden="true"/></button>}
        </div>)}
        {departments.length > targets.length && <button type="button" className="admin-records-button" onClick={addTarget}>
            <Plus size={16} aria-hidden="true"/> Add department
        </button>}
    </fieldset>;
}

function nextDay(date) {
    const day = new Date(date + 'T00:00:00.000Z');
    day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0, 10);
}

// Saved rules are never changed in place. Editing saves a new effective-dated version and ends the
// open rule the day before, so allocation history and the audit trail stay intact.
export function AllocationRuleDialog({ subscription: fixedSubscription, choices = [], unavailable = [], labelOf = subscriptionLabel,
    departments, canSupersede: canSupersedeFor, initialRule, onClose, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const titleId = useId();
    const pending = useRef(false);
    const [chosenId, setChosenId] = useState('');
    const subscription = fixedSubscription ?? choices.find(item => String(item.id) === chosenId) ?? null;
    const editing = Boolean(initialRule);
    const [chosenMethod, setMethod] = useState(initialRule?.method ?? '');
    const [targets, setTargets] = useState(() => initialRule?.targets.length
        ? initialRule.targets.map((target, key) => ({ key, departmentId: String(target.departmentId),
            percentage: target.percentage ?? undefined, amount: target.amount ?? undefined }))
        : [newTarget(0)]);
    const nextKey = useRef(targets.length);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const methods = subscription ? availableMethods(subscription) : [];
    const method = methods.includes(chosenMethod) ? chosenMethod : '';
    const canSupersede = Boolean(subscription) && (typeof canSupersedeFor === 'function'
        ? canSupersedeFor(subscription) : Boolean(canSupersedeFor));
    const withTargets = targetMethods.has(method);
    const departmentId = subscription?.departmentId;
    const owner = departments.find(department => String(department.id) === String(departmentId));
    const reloadRequired = error?.code === 'COST_ALLOCATION_SAVE_UNCONFIRMED';

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);

    function close() {
        if (pending.current) return;
        dialog.current.close();
        onClose();
    }

    function changeMethod(value) {
        setMethod(value);
        setError(null);
        if (!targetMethods.has(value)) setTargets([newTarget(0)]);
    }

    async function submit(event) {
        event.preventDefault();
        if (pending.current || reloadRequired || !subscription || !methods.includes(method) || (withTargets && !departments.length)) return;
        const fields = new FormData(event.currentTarget);
        const read = name => String(fields.get(name) ?? '').trim();
        const range = method === 'manual' ? monthBounds(read('month')) : {
            effectiveFrom: read('effectiveFrom'), effectiveTo: read('effectiveTo') || null,
        };
        if (range.effectiveTo && range.effectiveTo < range.effectiveFrom) {
            setError({ message: 'Choose an end date on or after the start date.' });
            return;
        }
        const draft = {
            method, ...range,
            targets: withTargets ? targets.map(({ departmentId, key }) => ({
                departmentId: Number(departmentId),
                ...(method === 'percentage' && { percentage: read('share-' + key) }),
                ...(method === 'manual' && { amount: read('share-' + key) }),
            })) : [],
            ...((editing || fields.has('supersedeCurrent')) && { supersedeCurrent: true }),
        };
        pending.current = true;
        setSaving(true);
        setError(null);
        try {
            await costAllocationApi.saveRule(subscription.id, draft);
            dialog.current?.close();
            onSaved(editing ? 'A new allocation rule version was saved.' : 'Allocation rule saved.', subscription.id);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    function addTarget() {
        const target = newTarget(nextKey.current++);
        setTargets(current => [...current, target]);
    }

    return <dialog ref={dialog} className="admin-records-dialog allocation-rule-dialog" aria-labelledby={titleId}
        aria-busy={saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close rule editor" disabled={saving}
                onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={titleId}>{editing ? 'Edit allocation rule' : 'Add allocation rule'}</h2>
            {fixedSubscription && <p>{labelOf(fixedSubscription)}</p>}
            {editing && <p className="allocation-muted">
                Saved rules keep their history. Saving creates a new version from the date you choose and ends the
                current rule (effective {initialRule.effectiveFrom}) the day before.
            </p>}
            <form className="subscription-form" onSubmit={submit}>
                <fieldset className="subscription-form-fields" disabled={saving || reloadRequired}>
                    {!fixedSubscription && <label>Subscription
                        <select aria-label="Subscription" value={chosenId} autoFocus required onChange={event => {
                            setChosenId(event.target.value);
                            changeMethod('');
                        }}>
                            <option value="">Select a subscription</option>
                            {choices.map(item => <option key={item.id} value={item.id}>{labelOf(item)}</option>)}
                            {unavailable.length > 0 && <optgroup label="Needs setup first">
                                {unavailable.map(item => <option key={item.id} value={item.id} disabled>
                                    {labelOf(item) + ' — ' + setupGap(item)}
                                </option>)}
                            </optgroup>}
                        </select>
                    </label>}
                    {!fixedSubscription && unavailable.length > 0 && <p className="allocation-muted">
                        {unavailable.length} subscription{unavailable.length === 1 ? ' needs' : 's need'} a pricing model or owning
                        department on the subscription record before a rule can be saved.
                    </p>}
                    <label>Allocation method
                        <select value={method} onChange={event => changeMethod(event.target.value)} autoFocus={Boolean(fixedSubscription)}
                            required disabled={!methods.length}>
                            <option value="">Select a method</option>
                            {methods.map(value => <option key={value} value={value}>{allocationMethods[value]}</option>)}
                        </select>
                    </label>
                    {!subscription && <p className="allocation-muted">Select a subscription to see its applicable methods.</p>}
                    {editing && !method && <p className="allocation-muted">
                        Choose a method compatible with the current subscription setup before saving a new version.
                    </p>}
                    {subscription && !methods.includes('dedicated') && <p className="allocation-muted">
                        Assign an owning department to use Dedicated.
                    </p>}
                    {subscription && methods.length > 0 && methods.every(value => value === 'dedicated') && <p className="allocation-muted">
                        Shared methods appear after the subscription&apos;s pricing model (fixed or per seat) is confirmed.
                    </p>}
                    {method === 'dedicated' && <p>
                        Owning department &middot; {owner ? departmentLabel(owner) : 'Department #' + departmentId}
                    </p>}
                    {method === 'seat_based' && <p>Department attribution follows effective-dated seat assignments.</p>}
                    {method === 'manual' ? <label>Rule month
                        <input type="month" name="month" min="1000-01" max="9999-12" required/>
                    </label> : <div className="subscription-form-row">
                        <label>Effective from
                            <input type="date" name="effectiveFrom" max="9999-12-31" required
                                min={editing ? nextDay(initialRule.effectiveFrom) : '1000-01-01'}/>
                        </label>
                        <label>Effective through (optional)
                            <input type="date" name="effectiveTo" min="1000-01-01" max="9999-12-31"/>
                        </label>
                    </div>}
                    {withTargets && <RuleTargets targets={targets} departments={departments} method={method}
                        replaceTargets={setTargets} addTarget={addTarget}/>}
                    {canSupersede && !editing && <label className="subscription-purchase-verification">
                        <input name="supersedeCurrent" type="checkbox"/>
                        End the previous open rule the day before this rule takes effect.
                    </label>}
                </fieldset>
                {error && <p role="alert" className="subscription-form-error">{error.message || 'Could not save the allocation rule.'}</p>}
                <div className="admin-records-actions">
                    <button type="submit" className="admin-records-button admin-records-primary"
                        disabled={saving || reloadRequired || !subscription || !method || (withTargets && !departments.length)}>
                        {saving ? 'Saving\u2026' : editing ? 'Save new rule version' : 'Save allocation rule'}
                    </button>
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>
                        {reloadRequired ? 'Close editor' : 'Cancel'}
                    </button>
                </div>
            </form>
        </div>
    </dialog>;
}
