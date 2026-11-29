import { Plus } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { AllocationFilters, validAllocationMonth } from './AllocationFilters.jsx';
import { CostAllocationDemo } from './CostAllocationDemo.jsx';
import { AllocationRuleDialog } from './AllocationRuleDialog.jsx';
import { AllocationLedger, AllocationRequestError, CostAllocationResults } from './CostAllocationResults.jsx';
import { allocationMethods, departmentLabel, subscriptionLabel } from './allocation-presentation.js';
import { costAllocationRoute } from './cost-allocation-route.js';
import './cost-allocation.css';

const ruleColumns = ['Allocation method', 'Effective from', 'Effective through', 'Departments'];
const idOf = (items, id) => items.find(item => String(item.id) === String(id));

function subscriptionOption(item) {
    const status = item.isDemo ? 'Demo' : item.historical || item.status === 'archived' ? 'Archived' : null;
    return subscriptionLabel(item) + (status ? ' (' + status + ')' : '');
}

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
    const rulesHeading = useId();
    const trigger = useRef(null);
    const subscriptionField = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [params, setParams] = useSearchParams();
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [catalogResult, setCatalogResult] = useState(null);
    const [rulesAttempt, setRulesAttempt] = useState(0);
    const [rulesResult, setRulesResult] = useState(null);
    const [editorSubscriptionId, setEditorSubscriptionId] = useState(null);
    const [notice, setNotice] = useState('');
    const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
    const [query, setQuery] = useState(null);
    const [previewResult, setPreviewResult] = useState(null);
    const [dataSource, setDataSource] = useState('recorded');
    const [demoSubscriptionId, setDemoSubscriptionId] = useState('');
    const catalog = catalogResult?.attempt === catalogAttempt ? catalogResult : null;
    const subscriptions = catalog?.data?.subscriptions ?? [];
    const departments = catalog?.data?.departments ?? [];
    const demoEnabled = catalog?.data?.actions.demoPreview === true;
    const demo = demoEnabled && dataSource === 'demo';
    const requestedId = params.get('subscriptionId');
    const subscription = demo ? null : idOf(subscriptions, requestedId);
    const subscriptionId = subscription?.id;
    const rules = rulesResult?.id === subscriptionId && rulesResult?.attempt === rulesAttempt ? rulesResult : null;
    const canConfigure = catalog?.data?.actions.configure === true && Boolean(subscription)
        && !subscription.isDemo && subscription.status !== 'archived';
    const selectedQuery = query?.id === subscriptionId && query?.month === month ? query : null;
    const preview = selectedQuery && previewResult?.query === selectedQuery ? previewResult : null;
    const previewPending = Boolean(selectedQuery && !preview);
    const canPreview = Boolean(subscription && validAllocationMonth(month));
    const ledgerQuery = useMemo(() => subscriptionId != null && validAllocationMonth(month)
        ? { id: subscriptionId, month } : null, [subscriptionId, month]);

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

    useEffect(() => {
        if (!selectedQuery) return;
        const controller = new AbortController();
        void costAllocationApi.preview(selectedQuery.id, selectedQuery.month, controller.signal).then(data => {
            if (!controller.signal.aborted) setPreviewResult({ query: selectedQuery, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setPreviewResult({ query: selectedQuery, error });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, selectedQuery]);

    function chooseSource(source) {
        if (dataSource === source) return;
        setDataSource(source);
        setQuery(null);
        setEditorSubscriptionId(null);
    }

    function chooseSubscription(id) {
        if (String(subscriptionId) === id) return;
        setParams(current => {
            const next = new URLSearchParams(current);
            if (id) next.set('subscriptionId', id);
            else next.delete('subscriptionId');
            return next;
        }, { replace: true });
        setNotice('');
        setQuery(null);
        setEditorSubscriptionId(null);
    }

    function closeEditor() {
        setEditorSubscriptionId(null);
        (trigger.current ?? subscriptionField.current)?.focus({ preventScroll: true });
    }

    function saved(message) {
        closeEditor();
        setNotice(message);
        setRulesAttempt(value => value + 1);
        setQuery(null);
    }

    return <div className="cost-allocation-page">
        {demoEnabled && <div className="allocation-mode-bar">
            <div className="allocation-modes" role="group" aria-label="Allocation data source">
                <button type="button" aria-pressed={!demo} onClick={() => chooseSource('recorded')}>Recorded Data</button>
                <button type="button" aria-pressed={demo} onClick={() => chooseSource('demo')}>Demo Preview</button>
            </div>
            {demo && <span className="admin-records-status-badge">Illustrative data</span>}
        </div>}
        {!catalog && <p className="allocation-status" role="status">Loading eligible subscriptions&hellip;</p>}
        {catalog?.error && <AllocationRequestError error={catalog.error} subject="cost allocation"
            retry={() => setCatalogAttempt(value => value + 1)}/>}
        {demo && <CostAllocationDemo canConfigure={catalog.data.actions.configure} handleSessionError={handleSessionError}
            subscriptionId={demoSubscriptionId} onSubscriptionChange={setDemoSubscriptionId}/>}
        {catalog?.data && !demo && <>
            {subscriptions.length ? <>
                <AllocationFilters subscriptions={subscriptions} optionLabel={subscriptionOption}
                    fieldRef={subscriptionField} selectedId={subscriptionId} onSubscriptionChange={chooseSubscription}
                    month={month} onMonthChange={value => { setMonth(value); setQuery(null); }}
                    canPreview={canPreview} busy={previewPending} onSubmit={event => {
                        event.preventDefault();
                        if (canPreview && !previewPending) setQuery({ id: subscriptionId, month });
                    }}/>
                {!subscription && <p className="allocation-status" role={requestedId ? 'alert' : undefined}>
                    {requestedId ? 'The saved subscription is unavailable for cost allocation. Choose an eligible subscription.'
                        : 'Choose a subscription to enable Preview Calculation.'}
                </p>}
            </> : <p className="allocation-status">No subscriptions are available for cost allocation.</p>}
            {selectedQuery && <CostAllocationResults preview={preview} subscription={subscription}
                retry={() => setQuery({ ...selectedQuery })}/>}
            <div className="allocation-footer">
                <section className="admin-records-card allocation-panel" aria-labelledby={rulesHeading}
                    aria-busy={Boolean(subscription && !rules) || undefined}>
                    <div className="admin-records-header">
                        <h2 id={rulesHeading}>Saved Allocation Rules</h2>
                        {canConfigure && <button type="button" className="admin-records-button" ref={trigger} aria-haspopup="dialog"
                            aria-disabled={!rules?.data || undefined} onClick={() => {
                                if (rules?.data) setEditorSubscriptionId(subscriptionId);
                            }}>
                            <Plus size={16} aria-hidden="true"/> Add Allocation Rule
                        </button>}
                    </div>
                    {!subscription && <p className="allocation-card-body">Select a subscription to view saved rules.</p>}
                    {notice && <p className="allocation-status" role="status">{notice}</p>}
                    {subscription && !rules && <p className="allocation-status" role="status">Loading allocation rules&hellip;</p>}
                    {rules?.error && <AllocationRequestError error={rules.error} subject="the saved allocation rules"
                        retry={() => setRulesAttempt(value => value + 1)}/>}
                    {rules?.data && (!rules.data.length
                        ? <p className="allocation-card-body">No saved allocation rules for this subscription.</p>
                        : <AdminDataTable headingId={rulesHeading} columns={ruleColumns} className="allocation-rules-table"
                            paginationKey={rules.data}>
                            {rules.data.map(rule => <tr key={rule.id}>
                                <td>{allocationMethods[rule.method] ?? 'Unavailable'}</td>
                                <td>{rule.effectiveFrom}</td><td>{rule.effectiveTo ?? 'Open'}</td>
                                <td><SavedRuleTargets rule={rule} subscription={subscription} departments={departments}/></td>
                            </tr>)}
                        </AdminDataTable>)}
                </section>
                <AllocationLedger query={ledgerQuery} handleSessionError={handleSessionError}/>
            </div>
        </>}
        {canConfigure && editorSubscriptionId === subscriptionId && rules?.data && <AllocationRuleDialog subscription={subscription}
            departments={departments} canSupersede={rules.data.some(rule => rule.effectiveTo == null)}
            onClose={closeEditor} onSaved={saved} handleSessionError={handleSessionError}/>}
    </div>;
}
