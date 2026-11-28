import { Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { CostAllocationDemo } from './CostAllocationDemo.jsx';
import { AllocationRuleDialog } from './AllocationRuleDialog.jsx';
import { AllocationRequestError, CostAllocationResults } from './CostAllocationResults.jsx';
import { allocationMethods, departmentLabel, subscriptionLabel } from './allocation-presentation.js';
import { costAllocationRoute } from './cost-allocation-route.js';
import './cost-allocation.css';

const ruleColumns = ['Allocation method', 'Effective from', 'Effective through', 'Departments'];
const idOf = (items, id) => items.find(item => String(item.id) === String(id));

function SavedRuleTargets({ rule, subscription, departments }) {
    const owner = idOf(departments, subscription.departmentId);
    if (rule.method === 'dedicated') return owner ? departmentLabel(owner) : 'Saved owning department';
    if (rule.method === 'seat_based') return 'Effective-dated seat usage';
    return <ul className="allocation-target-list">
        {rule.targets.map(target => {
            const department = idOf(departments, target.departmentId);
            const amount = rule.currency || subscription.currency
                ? formatFinanceMoney(rule.currency || subscription.currency, target.amount) : target.amount;
            return <li key={target.departmentId}>
                {department ? departmentLabel(department) : 'Department #' + target.departmentId}
                {target.percentage != null && <small>{target.percentage}%</small>}
                {target.amount != null && <small>{amount}</small>}
            </li>;
        })}
    </ul>;
}

export function CostAllocationPage() {
    const headingId = useId();
    const rulesHeading = useId();
    const trigger = useRef(null);
    const subscriptionField = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [params, setParams] = useSearchParams();
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [catalogResult, setCatalogResult] = useState(null);
    const [rulesAttempt, setRulesAttempt] = useState(0);
    const [rulesResult, setRulesResult] = useState(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [notice, setNotice] = useState('');
    const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
    const [query, setQuery] = useState(null);
    const [dataSource, setDataSource] = useState('recorded');
    const catalog = catalogResult?.attempt === catalogAttempt ? catalogResult : null;
    const subscriptions = catalog?.data?.subscriptions ?? [];
    const departments = catalog?.data?.departments ?? [];
    const demoEnabled = catalog?.data?.actions.demoPreview === true;
    const demo = demoEnabled && dataSource === 'demo';
    const subscription = demo ? null : idOf(subscriptions, params.get('subscriptionId'));
    const subscriptionId = subscription?.id;
    const rules = rulesResult?.id === subscriptionId && rulesResult?.attempt === rulesAttempt ? rulesResult : null;
    const canConfigure = catalog?.data?.actions.configure === true && Boolean(subscription)
        && !subscription.isDemo && subscription.status !== 'archived';
    const selectedQuery = query?.id === subscriptionId && query?.month === month ? query : null;

    useEffect(() => {
        const previousTitle = document.title;
        document.title = costAllocationRoute.label + ' \u00b7 IT Asset Management System';
        return () => { document.title = previousTitle; };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void costAllocationApi.catalog(controller.signal).then(data => {
            if (!controller.signal.aborted) setCatalogResult({ attempt: catalogAttempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setCatalogResult({ attempt: catalogAttempt, error });
        });
        return () => controller.abort();
    }, [catalogAttempt, handleSessionError]);

    useEffect(() => {
        if (subscriptionId == null) return;
        const controller = new AbortController();
        void costAllocationApi.rules(subscriptionId, controller.signal).then(data => {
            if (!controller.signal.aborted) setRulesResult({ id: subscriptionId, attempt: rulesAttempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setRulesResult({ id: subscriptionId, attempt: rulesAttempt, error });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, rulesAttempt, subscriptionId]);

    function chooseSubscription(event) {
        const id = event.target.value;
        setParams(current => {
            const next = new URLSearchParams(current);
            if (id) next.set('subscriptionId', id);
            else next.delete('subscriptionId');
            return next;
        }, { replace: true });
        setNotice('');
        setQuery(null);
    }

    function closeEditor() {
        setEditorOpen(false);
        (trigger.current ?? subscriptionField.current)?.focus({ preventScroll: true });
    }

    function saved(message) {
        closeEditor();
        setNotice(message);
        setRulesAttempt(value => value + 1);
        setQuery(null);
    }

    return <div className="cost-allocation-page">
        <section className="admin-records-card" aria-labelledby={headingId}>
            <div className="admin-records-header">
                <div>
                    <h2 id={headingId}>Review subscription attribution</h2>
                    <p>Accounting approval is pending. Posting and month closing are unavailable.</p>
                </div>
                {demoEnabled && <div className="admin-records-actions" role="group" aria-label="Allocation data source">
                    <button type="button" className="admin-records-button" aria-pressed={!demo}
                        onClick={() => setDataSource('recorded')}>Recorded data</button>
                    <button type="button" className="admin-records-button" aria-pressed={demo}
                        onClick={() => setDataSource('demo')}>Demo Preview</button>
                </div>}
            </div>
            {!catalog && <p className="allocation-status" role="status">Loading eligible subscriptions&hellip;</p>}
            {catalog?.error && <AllocationRequestError error={catalog.error} subject="cost allocation"
                retry={() => setCatalogAttempt(value => value + 1)}/>}
            {catalog?.data && !demo && (subscriptions.length ? <form className="subscription-form allocation-filters"
                onSubmit={event => { event.preventDefault(); if (subscriptionId && month) setQuery({ id: subscriptionId, month }); }}>
                <label>Subscription
                    <select ref={subscriptionField} value={subscriptionId ?? ''} onChange={chooseSubscription} required>
                        <option value="">Select a subscription</option>
                        {subscriptions.map(item => <option key={item.id} value={item.id}>
                            {subscriptionLabel(item)}{item.isDemo ? ' (Demo)' : ''}
                        </option>)}
                    </select>
                </label>
                <label>Allocation month
                    <input type="month" min="1000-01" max="9999-12" value={month} required
                        onChange={event => { setMonth(event.target.value); setQuery(null); }}/>
                </label>
                <button type="submit" className="admin-records-button admin-records-primary" disabled={!subscription || !month}>
                    Preview calculation
                </button>
            </form> : <p className="allocation-status">No subscriptions are available for cost allocation.</p>)}
        </section>
        {demo && <CostAllocationDemo canConfigure={catalog.data.actions.configure} handleSessionError={handleSessionError}/>}
        {subscription && <section className="admin-records-card" aria-labelledby={rulesHeading} aria-busy={!rules || undefined}>
            <div className="admin-records-header">
                <h2 id={rulesHeading}>Saved allocation rules</h2>
                {canConfigure && <button type="button" className="admin-records-button" ref={trigger} aria-haspopup="dialog"
                    aria-disabled={!rules?.data || undefined} onClick={() => { if (rules?.data) setEditorOpen(true); }}>
                    <Plus size={18} aria-hidden="true"/> Add allocation rule
                </button>}
            </div>
            {notice && <p className="allocation-status" role="status">{notice}</p>}
            {!rules && <p className="allocation-status" role="status">Loading allocation rules&hellip;</p>}
            {rules?.error && <AllocationRequestError error={rules.error} subject="the saved allocation rules"
                retry={() => setRulesAttempt(value => value + 1)}/>}
            {rules?.data && (!rules.data.length ? <p className="allocation-status">No saved allocation rules for this subscription.</p>
                : <AdminDataTable headingId={rulesHeading} columns={ruleColumns} className="allocation-rules-table" paginationKey={rules.data}>
                    {rules.data.map(rule => <tr key={rule.id}>
                        <td>{allocationMethods[rule.method] ?? 'Unavailable'}</td>
                        <td>{rule.effectiveFrom}</td><td>{rule.effectiveTo ?? 'Open'}</td>
                        <td><SavedRuleTargets rule={rule} subscription={subscription} departments={departments}/></td>
                    </tr>)}
                </AdminDataTable>)}
        </section>}
        {selectedQuery && <CostAllocationResults query={selectedQuery} subscription={subscription} handleSessionError={handleSessionError}/>}
        {editorOpen && canConfigure && rules?.data && <AllocationRuleDialog subscription={subscription}
            departments={departments} canSupersede={rules.data.some(rule => rule.effectiveTo == null)}
            onClose={closeEditor} onSaved={saved} handleSessionError={handleSessionError}/>}
    </div>;
}
