import { Plus, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { allocationMethods, availableMethods, departmentLabel, subscriptionLabel, targetMethods } from './allocation-presentation.js';

const newTarget = key => ({ key, departmentId: '' });

function monthBounds(month) {
    const [year, number] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate();
    return { effectiveFrom: month + '-01', effectiveTo: month + '-' + lastDay };
}

function RuleTargets({ targets, departments, method, replaceTargets, addTarget, demo }) {
    const share = { percentage: ['Percentage', '[0-9]{1,3}([.][0-9]{1,4})?'],
        manual: ['Manual amount', '[0-9]{1,12}([.][0-9]{1,2})?'] }[method];
    const shareName = method === 'percentage' ? 'percentage' : 'amount';
    return <fieldset className="allocation-rule-targets">
        <legend>Target departments</legend>
        {method === 'percentage' && <p>Enter positive percentages that total 100%.</p>}
        {method === 'manual' && <p>{demo
            ? 'Enter amounts in the preset currency that add up to the simulated monthly cost.'
            : 'Use amounts in the subscription currency. The total must reconcile with the recognized cost for the selected month.'}</p>}
        {method === 'license_based' && <p>{demo
            ? 'Department weights come from currently allocated seats.' : 'Department weights come from dated seat usage.'}</p>}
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

export function AllocationRuleDialog({ subscription, departments, canSupersede, onClose, onSaved, handleSessionError, demo }) {
    const dialog = useRef(null);
    const titleId = useId();
    const pending = useRef(false);
    const [method, setMethod] = useState(demo?.rule.method ?? '');
    const [targets, setTargets] = useState(() => demo?.rule.targets.length ? demo.rule.targets.map((target, key) => ({
        ...target, key, departmentId: String(target.departmentId),
    })) : [newTarget(0)]);
    const nextKey = useRef(targets.length);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const methods = demo?.methods ?? availableMethods(subscription);
    const withTargets = targetMethods.has(method);
    const departmentId = demo ? subscription.owningDepartmentId : subscription.departmentId;
    const owner = departments.find(department => String(department.id) === String(departmentId));
    const chooseDemoOwner = demo && method === 'dedicated' && departmentId == null;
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
        if (pending.current || reloadRequired || !methods.includes(method) || (withTargets && !departments.length)) return;
        const fields = new FormData(event.currentTarget);
        const read = name => String(fields.get(name) ?? '').trim();
        const range = demo ? {} : method === 'manual' ? monthBounds(read('month')) : {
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
            ...(fields.has('supersedeCurrent') && { supersedeCurrent: true }),
            ...(demo && { monthlyCost: read('monthlyCost') }),
            ...(chooseDemoOwner && { dedicatedDepartmentId: Number(read('dedicatedDepartmentId')) }),
        };
        pending.current = true;
        setSaving(true);
        setError(null);
        try {
            if (demo) await demo.apply(draft);
            else await costAllocationApi.saveRule(subscription.id, draft);
            dialog.current?.close();
            if (demo) onClose();
            else onSaved('Allocation rule saved.');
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
            <h2 id={titleId}>{demo ? 'Configure demo rule' : 'Add allocation rule'}</h2>
            <p>{subscriptionLabel(subscription)}</p>
            <form className="subscription-form" onSubmit={submit}>
                <fieldset className="subscription-form-fields" disabled={saving || reloadRequired}>
                    <label>Allocation method
                        <select value={method} onChange={event => changeMethod(event.target.value)} autoFocus required>
                            <option value="">Select a method</option>
                            {methods.map(value => <option key={value} value={value}>{allocationMethods[value]}</option>)}
                        </select>
                    </label>
                    {chooseDemoOwner ? <label>Demo owning department
                        <select name="dedicatedDepartmentId" defaultValue={demo.rule.dedicatedDepartmentId ?? ''} required>
                            <option value="">Select a department with allocated seats</option>
                            {departments.filter(item => item.allocatedSeats > 0).map(item => <option key={item.id} value={item.id}>
                                {departmentLabel(item)}
                            </option>)}
                        </select>
                    </label> : method === 'dedicated' && <p>
                        Owning department &middot; {owner ? departmentLabel(owner) : 'Department #' + departmentId}
                    </p>}
                    {method === 'seat_based' && <p>{demo ? 'Department attribution uses current allocated seats.'
                        : 'Department attribution follows effective-dated seat assignments.'}</p>}
                    {demo ? <label>Simulated monthly cost ({subscription.currency})
                        <input name="monthlyCost" inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                            maxLength={15} defaultValue={demo.rule.monthlyCost} required/>
                    </label> : method === 'manual' ? <label>Rule month
                        <input type="month" name="month" min="1000-01" max="9999-12" required/>
                    </label> : <div className="subscription-form-row">
                        <label>Effective from
                            <input type="date" name="effectiveFrom" min="1000-01-01" max="9999-12-31" required/>
                        </label>
                        <label>Effective through (optional)
                            <input type="date" name="effectiveTo" min="1000-01-01" max="9999-12-31"/>
                        </label>
                    </div>}
                    {withTargets && <RuleTargets targets={targets} departments={departments} method={method}
                        replaceTargets={setTargets} addTarget={addTarget} demo={Boolean(demo)}/>}
                    {!demo && canSupersede && <label className="subscription-purchase-verification">
                        <input name="supersedeCurrent" type="checkbox"/>
                        End the previous open rule the day before this rule takes effect.
                    </label>}
                </fieldset>
                {error && <p role="alert" className="subscription-form-error">{error.message || (demo ? 'Could not calculate the demo preview.' : 'Could not save the allocation rule.')}</p>}
                <div className="admin-records-actions">
                    <button type="submit" className="admin-records-button admin-records-primary"
                        disabled={saving || reloadRequired || !method || (withTargets && !departments.length)}>
                        {demo ? (saving ? 'Calculating\u2026' : 'Apply and preview') : (saving ? 'Saving\u2026' : 'Save allocation rule')}
                    </button>
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>
                        {reloadRequired ? 'Close editor' : 'Cancel'}
                    </button>
                </div>
            </form>
        </div>
    </dialog>;
}
