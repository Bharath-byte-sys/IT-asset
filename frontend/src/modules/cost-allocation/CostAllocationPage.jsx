import { Plus } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { AllocationFilters, emptyAllocationFilters, validAllocationMonth } from './AllocationFilters.jsx';
import {
    AllocationPreviewPanel, AllocationRulesTable, AllocationSummary, MonthControl, ruleDepartmentIds, ruleStatus,
} from './AllocationOverview.jsx';
import { AllocationRuleDialog } from './AllocationRuleDialog.jsx';
import { AllocationLedger, AllocationRequestError, CostAllocationResults, ImportedCostEstimate } from './CostAllocationResults.jsx';
import { allocationMethods, availableMethods, subscriptionLabel } from './allocation-presentation.js';
import { costAllocationRoute } from './cost-allocation-route.js';
import './cost-allocation.css';

const idOf = (items, id) => items.find(item => String(item.id) === String(id));

function subscriptionOption(item) {
    const status = item.isDemo ? 'Demo' : item.historical || item.status === 'archived' ? 'Archived'
        : item.status === 'draft' ? 'Draft' : null;
    return subscriptionLabel(item) + (status ? ' (' + status + ')' : '');
}

function filterOptions(subscriptions, departments) {
    const unique = entries => [...new Map(entries.map(entry => [String(entry[0]), entry])).values()]
        .sort((x, y) => String(x[1]).localeCompare(String(y[1])));
    return {
        vendors: unique(subscriptions.filter(item => item.vendorId != null).map(item => [item.vendorId, item.vendorName ?? 'Vendor #' + item.vendorId])),
        buhs: unique(departments.filter(item => item.buhId != null).map(item => [item.buhId, item.buhName ?? 'BUH #' + item.buhId])),
        divisions: unique(departments.filter(item => item.divisionId != null)
            .map(item => [item.divisionId, item.divisionName ?? 'Division #' + item.divisionId, item.buhId])),
        departments: unique(departments.map(item => [item.id, item.departmentName, item.divisionId, item.buhId])),
    };
}

export function CostAllocationPage() {
    const rulesHeading = useId();
    const monthHeading = useId();
    const trigger = useRef(null);
    const editTrigger = useRef(null);
    const subscriptionField = useRef(null);
    const handleSessionError = useRecordSessionError();
    const [params, setParams] = useSearchParams();
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [catalogResult, setCatalogResult] = useState(null);
    const [overviewAttempt, setOverviewAttempt] = useState(0);
    const [overviewResult, setOverviewResult] = useState(null);
    const [editor, setEditor] = useState(null);
    const [notice, setNotice] = useState('');
    const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
    const [filters, setFilters] = useState(emptyAllocationFilters);
    const [query, setQuery] = useState(null);
    const [previewResult, setPreviewResult] = useState(null);
    const catalog = catalogResult?.attempt === catalogAttempt ? catalogResult : null;
    const subscriptions = useMemo(() => catalog?.data?.subscriptions ?? [], [catalog]);
    const departments = useMemo(() => catalog?.data?.departments ?? [], [catalog]);
    const requestedId = params.get('subscriptionId');
    const subscription = idOf(subscriptions, requestedId);
    const subscriptionId = subscription?.id;
    const validMonth = validAllocationMonth(month);
    const overview = overviewResult?.month === month && overviewResult?.attempt === overviewAttempt ? overviewResult : null;
    const configureAllowed = catalog?.data?.actions.configure === true;
    const configurable = item => configureAllowed && Boolean(item) && !item.isDemo && item.status !== 'archived'
        && !item.historical && availableMethods(item).length > 0;
    const canConfigure = configurable(subscription);
    const selectedQuery = query?.id === subscriptionId && query?.month === month ? query : null;
    const preview = selectedQuery && previewResult?.query === selectedQuery ? previewResult : null;
    const previewPending = Boolean(selectedQuery && !preview);
    const canPreview = Boolean(subscription && validMonth);
    const ledgerQuery = useMemo(() => subscriptionId != null && validAllocationMonth(month)
        ? { id: subscriptionId, month } : null, [subscriptionId, month]);
    const options = useMemo(() => filterOptions(subscriptions, departments), [subscriptions, departments]);

    const rulesBySubscription = useMemo(() => {
        const grouped = new Map();
        for (const rule of overview?.data?.rules ?? []) {
            grouped.set(String(rule.subscriptionId), [...(grouped.get(String(rule.subscriptionId)) ?? []), rule]);
        }
        return grouped;
    }, [overview]);
    const itemsBySubscription = useMemo(() => new Map((overview?.data?.items ?? [])
        .map(item => [String(item.subscriptionId), item])), [overview]);

    const departmentMatches = ids => {
        const { buhId, divisionId, departmentId } = filters;
        if (!buhId && !divisionId && !departmentId) return true;
        return ids.some(id => {
            const department = idOf(departments, id);
            return department && (!departmentId || String(department.id) === departmentId)
                && (!divisionId || String(department.divisionId) === divisionId)
                && (!buhId || String(department.buhId) === buhId);
        });
    };
    const subscriptionMatches = item => (!subscription || item.id === subscription.id)
        && (!filters.vendorId || String(item.vendorId) === filters.vendorId)
        && departmentMatches([item.departmentId, ...(rulesBySubscription.get(String(item.id)) ?? [])
            .flatMap(rule => ruleDepartmentIds(rule, item))].filter(id => id != null));
    const scopedSubscriptions = subscriptions.filter(subscriptionMatches);
    const ruleRows = scopedSubscriptions.flatMap(item => (rulesBySubscription.get(String(item.id)) ?? [])
        .map(rule => ({ rule, subscription: item, item: itemsBySubscription.get(String(item.id)) })))
        .filter(({ rule, subscription: item }) => (!filters.method || rule.method === filters.method)
            && (!filters.status || ruleStatus(rule, month) === filters.status)
            && departmentMatches(ruleDepartmentIds(rule, item)))
        .sort((x, y) => subscriptionLabel(x.subscription).localeCompare(subscriptionLabel(y.subscription))
            || y.rule.effectiveFrom.localeCompare(x.rule.effectiveFrom));
    const activeRules = ruleRows.filter(({ rule }) => ruleStatus(rule, month) === 'active').length;
    const monthRows = scopedSubscriptions.map(item => ({ subscription: item, item: itemsBySubscription.get(String(item.id)) }));
    const estimateMissingCount = monthRows.filter(({ subscription, item }) =>
        subscription.status === 'active' && item && !item.isDemo && item.estimate == null).length;
    const hasOpenRule = item => (rulesBySubscription.get(String(item.id)) ?? []).some(rule => rule.effectiveTo == null);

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

    const catalogReady = Boolean(catalog?.data);
    useEffect(() => {
        if (!catalogReady || !validMonth) return;
        const controller = new AbortController();
        void costAllocationApi.overview(month, controller.signal).then(data => {
            if (!controller.signal.aborted) setOverviewResult({ month, attempt: overviewAttempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setOverviewResult({ month, attempt: overviewAttempt, error });
            }
        });
        return () => controller.abort();
    }, [catalogReady, handleSessionError, month, overviewAttempt, validMonth]);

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

    function chooseSubscription(id) {
        if (String(subscriptionId ?? '') === id) return;
        setParams(current => {
            const next = new URLSearchParams(current);
            if (id) next.set('subscriptionId', id);
            else next.delete('subscriptionId');
            return next;
        }, { replace: true });
        setNotice('');
        setQuery(null);
        setEditor(null);
    }

    function previewSubscription(item) {
        chooseSubscription(String(item.id));
        if (validMonth) setQuery({ id: item.id, month });
    }

    function closeEditor() {
        const editButton = editor?.rule ? editTrigger.current : null;
        setEditor(null);
        const target = editButton?.isConnected ? editButton : trigger.current ?? subscriptionField.current;
        target?.focus({ preventScroll: true });
    }

    function saved(message, savedId) {
        closeEditor();
        if (savedId != null && String(savedId) !== String(subscriptionId)) chooseSubscription(String(savedId));
        setNotice(message);
        setOverviewAttempt(value => value + 1);
        setQuery(null);
    }

    const showConfigure = configureAllowed && (subscription ? canConfigure : subscriptions.some(configurable));
    const overviewLoading = validMonth && !overview;
    const selectedRules = subscription ? rulesBySubscription.get(String(subscription.id)) ?? [] : [];

    return <div className="cost-allocation-page">
        {!catalog && <p className="allocation-status" role="status">Loading eligible subscriptions&hellip;</p>}
        {catalog?.error && <AllocationRequestError error={catalog.error} subject="cost allocation"
            retry={() => setCatalogAttempt(value => value + 1)}/>}
        {catalog?.data && <>
            {subscriptions.length ? <>
                <AllocationFilters subscriptions={subscriptions} optionLabel={subscriptionOption}
                    fieldRef={subscriptionField} selectedId={subscriptionId} onSubscriptionChange={chooseSubscription}
                    month={month} onMonthChange={value => { setMonth(value); setQuery(null); }}
                    filters={filters} onFiltersChange={setFilters} filterOptions={options} methods={allocationMethods}
                    canPreview={canPreview} busy={previewPending} onSubmit={event => {
                        event.preventDefault();
                        if (canPreview && !previewPending) setQuery({ id: subscriptionId, month });
                    }}/>
                {!subscription && <p className="allocation-status" role={requestedId ? 'alert' : undefined}>
                    {requestedId ? 'The saved subscription is unavailable for cost allocation. Choose an eligible subscription.'
                        : 'Choose a subscription to enable Preview Calculation.'}
                </p>}
            </> : <p className="allocation-status">No subscriptions are available for cost allocation.</p>}
            {overview?.error && <AllocationRequestError error={overview.error} subject="the cost allocation overview"
                retry={() => setOverviewAttempt(value => value + 1)}/>}
            {overview?.data && <AllocationSummary month={month} activeRules={activeRules}
                items={monthRows.map(row => row.item).filter(Boolean)} estimateMissingCount={estimateMissingCount}/>}
            <div className="allocation-workspace">
                <section className="admin-records-card allocation-panel allocation-rules-panel" aria-labelledby={rulesHeading}
                    aria-busy={overviewLoading || undefined}>
                    <div className="admin-records-header">
                        <h2 id={rulesHeading}>Allocation Rules</h2>
                        {showConfigure && <button type="button" className="admin-records-button admin-records-primary" ref={trigger}
                            aria-haspopup="dialog" aria-disabled={!overview?.data || undefined} onClick={() => {
                                if (overview?.data) setEditor({ subscriptionId: subscriptionId ?? null, rule: null });
                            }}>
                            <Plus size={16} aria-hidden="true"/> Configure Allocation
                        </button>}
                    </div>
                    {subscription?.status === 'draft' && !subscription.pricingModel && !subscription.seatlessPurchase &&
                        <p className="allocation-card-body">Confirm the pricing model before configuring shared allocation rules.</p>}
                    {notice && <p className="allocation-status" role="status">{notice}</p>}
                    {!validMonth && <p className="allocation-card-body">Choose an allocation month to load the rules.</p>}
                    {overviewLoading && <p className="allocation-status" role="status">Loading allocation rules&hellip;</p>}
                    {overview?.data && <AllocationRulesTable headingId={rulesHeading} rows={ruleRows} month={month}
                        departments={departments} onPreview={previewSubscription}
                        canEdit={(rule, item) => configurable(item) && rule.effectiveTo == null}
                        onEdit={(rule, item, button) => {
                            editTrigger.current = button;
                            setEditor({ subscriptionId: item.id, rule });
                        }}
                        emptyMessage={subscription && !selectedRules.length ? 'No saved allocation rules for this subscription.'
                            : 'No allocation rules match the selected filters.'}/>}
                </section>
                <AllocationPreviewPanel preview={selectedQuery ? preview ?? {} : null} subscription={subscription} month={month}/>
            </div>
            {preview?.data?.importedEstimate && <ImportedCostEstimate estimate={preview.data.importedEstimate}/>}
            {preview?.data && subscription.status === 'draft' && subscription.importedPurchase && !preview.data.importedEstimate &&
                <p className="allocation-status">No imported cost estimate is available. Confirm the billing cycle and matching contract amount.</p>}
            {selectedQuery && <CostAllocationResults preview={preview} subscription={subscription}
                retry={() => setQuery({ ...selectedQuery })}/>}
            <div className="allocation-footer">
                <MonthControl headingId={monthHeading} month={validMonth ? month : '\u2014'}
                    rows={overview?.data ? monthRows : []}/>
                <AllocationLedger query={ledgerQuery} handleSessionError={handleSessionError}/>
            </div>
        </>}
        {editor && <AllocationRuleDialog key={(editor.subscriptionId ?? 'new') + '-' + (editor.rule?.id ?? 'add')}
            subscription={editor.subscriptionId != null ? idOf(subscriptions, editor.subscriptionId) : null}
            choices={subscriptions.filter(configurable)} departments={departments} canSupersede={hasOpenRule}
            initialRule={editor.rule ?? undefined} onClose={closeEditor} onSaved={saved} handleSessionError={handleSessionError}/>}
    </div>;
}
