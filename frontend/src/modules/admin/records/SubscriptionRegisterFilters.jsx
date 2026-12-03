import { useEffect, useState } from 'react';
import { subscriptionApi } from '../../../api/subscription.api.js';
import { subscriptionBillingOptions } from './subscriptionPresentation.js';

const commercialFields = ['vendorId', 'productId', 'planName', 'buhId', 'divisionId', 'departmentId',
    'billingCycle', 'renewalFrom', 'renewalTo', 'costCurrency', 'minCost', 'maxCost'];

function RegisterChoice({ label, value, onChange, choices, disabled }) {
    return <label>{label}
        <select value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
            <option value="">All</option>
            {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
    </label>;
}

export function SubscriptionRegisterFilters({ applied, onApply, handleSessionError }) {
    const [fields, setFields] = useState(() => Object.fromEntries(commercialFields.map(name => [name, applied[name] ?? ''])));
    const [catalog, setCatalog] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [formError, setFormError] = useState('');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        void subscriptionApi.listCatalog(controller.signal).then(result => {
            if (!controller.signal.aborted) setCatalog(result);
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setLoadError(error.message || 'Could not load filter options.');
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);

    function update(name, value) {
        setFormError('');
        setFields(current => ({
            ...current, [name]: value,
            ...(name === 'vendorId' && { productId: '' }),
            ...(name === 'buhId' && { divisionId: '', departmentId: '' }),
            ...(name === 'divisionId' && { departmentId: '' }),
        }));
    }
    function apply(event) {
        event.preventDefault();
        const { renewalFrom, renewalTo, minCost, maxCost, costCurrency } = fields;
        if (renewalFrom && renewalTo && renewalFrom > renewalTo) {
            setFormError('The renewal end date must be on or after the start date.');
            return;
        }
        if ((minCost || maxCost) && !costCurrency.trim()) {
            setFormError('Enter the currency for the contract cost range.');
            return;
        }
        if (minCost && maxCost && Number(minCost) > Number(maxCost)) {
            setFormError('The maximum cost must be at least the minimum cost.');
            return;
        }
        onApply(Object.fromEntries(commercialFields.map(name => [
            name, name === 'costCurrency' && !minCost && !maxCost ? undefined : fields[name].trim() || undefined,
        ])));
    }
    function choice(label, name, choices, callsCatalog = true) {
        return <RegisterChoice label={label} value={fields[name]} choices={choices}
            disabled={callsCatalog && !catalog} onChange={value => update(name, value)}/>;
    }
    const { buhs = [], divisions = [], departments = [] } = catalog?.registerFilters ?? {};
    const byId = (actual, expected) => !expected || String(actual) === expected;
    const products = (catalog?.products ?? []).filter(product => byId(product.vendorId, fields.vendorId));
    const availableDivisions = divisions.filter(division => byId(division.buhId, fields.buhId));
    const availableDepartments = departments.filter(department => byId(department.buhId, fields.buhId)
        && byId(department.divisionId, fields.divisionId));

    return <form className="subscription-form subscription-register-filters" onSubmit={apply}>
        <div className="subscription-form-row">
            {choice('Vendor', 'vendorId', (catalog?.vendors ?? []).map(vendor => [vendor.id, vendor.vendorName]))}
            {choice('Product', 'productId', products.map(product => [product.id, product.productName]))}
            {choice('BUH', 'buhId', buhs.map(buh => [buh.id, buh.buhName || buh.fullName || 'BUH ' + buh.id]))}
            {choice('Division', 'divisionId', availableDivisions.map(division => [division.id, division.divisionName]))}
            {choice('Department', 'departmentId', availableDepartments.map(department => [department.id, department.departmentName]))}
            {choice('Billing cycle', 'billingCycle', subscriptionBillingOptions, false)}
            <label>Plan<input value={fields.planName} maxLength={255}
                onChange={event => update('planName', event.target.value)}/></label>
            <label>Cost currency<input value={fields.costCurrency} maxLength={3} pattern="[A-Za-z]{3}"
                onChange={event => update('costCurrency', event.target.value.toUpperCase())}/></label>
            <label>Renewal from<input type="date" value={fields.renewalFrom}
                onChange={event => update('renewalFrom', event.target.value)}/></label>
            <label>Renewal to<input type="date" value={fields.renewalTo}
                onChange={event => update('renewalTo', event.target.value)}/></label>
            <label>Minimum cost<input inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                value={fields.minCost} onChange={event => update('minCost', event.target.value)}/></label>
            <label>Maximum cost<input inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                value={fields.maxCost} onChange={event => update('maxCost', event.target.value)}/></label>
        </div>
        {loadError && <div role="alert"><p>{loadError}</p><button type="button" className="admin-records-button"
            onClick={() => { setLoadError(''); setAttempt(value => value + 1); }}>Retry filter options</button></div>}
        {formError && <p role="alert">{formError}</p>}
        <button type="submit" className="admin-records-button">Apply filters</button>
    </form>;
}
