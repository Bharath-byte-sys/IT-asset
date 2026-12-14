import { Plus } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { useDataRefresh } from '../../api/data-changes.js';
import { subscribeToLicenseChanges } from '../../api/license.api.js';
import { useRecordSessionError } from '../admin/records/AdminRecordsPage.jsx';
import { AllocationFilters, emptyAllocationFilters, validAllocationMonth } from './AllocationFilters.jsx';
import {
    AllocationConfigurationStatus, AllocationPreviewPanel, AllocationRulesTable, AllocationSummary, FinancialPeriodEffectiveDates, OfficialLedger,
    SubscriptionUserAllocation, hasRecordedCost, owningOrganizationName, ruleDepartmentIds, ruleStatus, savedMonthPostings, scopePostedAllocations,
    summarizeOfficialAllocations, summarizeSampleAllocations,
} from './AllocationOverview.jsx';
import { AllocationRuleDialog } from './AllocationRuleDialog.jsx';
import {
    LedgerDetails, AllocationRequestError, CostAllocationResults, ImportedCostEstimate, SamplePostingAction,
    UnverifiedAllocationPreview,
} from './CostAllocationResults.jsx';
import {
    allocationMethods, automaticAllocationLabel, availableMethods, distinctSubscriptionLabels, hasSeatAllocation, hasUserAllocation,
    seatAllocationSummary, subscriptionLabel, userAllocationSummary,
} from './allocation-presentation.js';
import { costAllocationRoute } from './cost-allocation-route.js';
import './cost-allocation.css';

const idOf = (items, id) => items.find(item => String(item.id) === String(id));

function subscriptionStatus(item) {
    return item.isDemo ? 'Demo' : item.historical || item.status === 'archived' ? 'Archived'
        : item.status === 'draft' ? 'Draft' : item.status === 'pending_approval' ? 'Pending approval' : null;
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
    const latestParams = useRef(params);
    useLayoutEffect(() => { latestParams.current = params; }, [params]);
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [catalogResult, setCatalogResult] = useState(null);
    const [overviewAttempt, setOverviewAttempt] = useState(0);
    const [overviewResult, setOverviewResult] = useState(null);
    const [ledgerAttempt, setLedgerAttempt] = useState(0);
    const [ledgerResult, setLedgerResult] = useState(null);
    const [editor, setEditor] = useState(null);
    const [notice, setNotice] = useState('');
    const [sampleError, setSampleError] = useState(null);
    const [currentMonth] = useState(() => new Date().toISOString().slice(0, 7));
    const month = params.get('month') ?? currentMonth;
    const [filters, setFilters] = useState(emptyAllocationFilters);
    const [query, setQuery] = useState(null);
    const [previewResult, setPreviewResult] = useState(null);
    const catalog = catalogResult?.attempt === catalogAttempt ? catalogResult : null;
    const subscriptions = useMemo(() => catalog?.data?.subscriptions ?? [], [catalog]);
    const departments = useMemo(() => catalog?.data?.departments ?? [], [catalog]);
    const requestedId = params.get('subscriptionId');
    const requestedSubscription = idOf(subscriptions, requestedId);
    const validMonth = validAllocationMonth(month);
    const overview = overviewResult?.month === month && overviewResult?.attempt === overviewAttempt ? overviewResult : null;
    const archivedRequest = requestedSubscription?.historical || requestedSubscription?.status === 'archived';
    const requestedMonth = archivedRequest ? overview?.data?.items?.find(item => String(item.subscriptionId) === requestedId) : null;
    const { illustrative, officialRecord } = savedMonthPostings(requestedMonth, month);
    const historicalUnavailable = archivedRequest && requestedMonth?.hasApplicableFinancialPeriod === false
        && !officialRecord && !illustrative;
    const checkingHistory = archivedRequest && validMonth && !overview;
    const subscription = historicalUnavailable || checkingHistory ? undefined : requestedSubscription;
    const subscriptionId = subscription?.id;
    const configureAllowed = catalog?.data?.actions.configure === true;
    // A subscription whose recorded users already carry their departments is allocated; it is not offered again.
    const configurable = item => configureAllowed && Boolean(item) && !item.isDemo && item.status !== 'archived'
        && !item.historical && !hasUserAllocation(item) && availableMethods(item).length > 0;
    const canConfigure = configurable(subscription);
    const manualQuery = query?.id === subscriptionId && query?.month === month ? query : null;
    const canPreview = Boolean(subscription && validMonth);
    const ledgerQuery = useMemo(() => subscriptionId != null && validAllocationMonth(month)
        ? { id: subscriptionId, month } : null, [subscriptionId, month]);
    const ledger = ledgerResult?.query === ledgerQuery && ledgerResult.attempt === ledgerAttempt
        && ledgerResult.revision === overviewAttempt ? ledgerResult : null;
    const options = useMemo(() => filterOptions(subscriptions, departments), [subscriptions, departments]);
    const labels = useMemo(() => distinctSubscriptionLabels(subscriptions), [subscriptions]);
    const nameOf = item => labels.get(String(item.id)) ?? subscriptionLabel(item);
    const subscriptionOption = item => nameOf(item) + (subscriptionStatus(item) ? ' (' + subscriptionStatus(item) + ')' : '');
    // The subscription search follows the Vendor filter; the selected subscription stays visible in the field.
    const pickerSubscriptions = filters.vendorId
        ? subscriptions.filter(item => String(item.vendorId) === filters.vendorId) : subscriptions;
    // Live subscriptions that no allocation method fits yet: listed (disabled) in the rule editor with the reason.
    const needsSetup = item => configureAllowed && !item.isDemo && item.status !== 'archived' && !item.historical
        && !hasUserAllocation(item) && availableMethods(item).length === 0;

    const rulesBySubscription = useMemo(() => {
        const grouped = new Map();
        for (const rule of overview?.data?.rules ?? []) {
            grouped.set(String(rule.subscriptionId), [...(grouped.get(String(rule.subscriptionId)) ?? []), rule]);
        }
        return grouped;
    }, [overview]);
    const itemsBySubscription = useMemo(() => new Map((overview?.data?.items ?? [])
        .map(item => [String(item.subscriptionId), item])), [overview]);

    const selectedOverview = itemsBySubscription.get(String(subscriptionId));
    const samplePreview = selectedOverview && !hasRecordedCost(selectedOverview) ? ledger?.data?.samplePreview : null;
    const hasPlanningEstimate = Boolean(selectedOverview?.unverifiedEstimate);
    const automaticQuery = useMemo(() => canPreview && hasPlanningEstimate ? { id: subscriptionId, month } : null,
        [canPreview, hasPlanningEstimate, subscriptionId, month, overviewAttempt]);
    const selectedQuery = manualQuery ?? automaticQuery;
    const preview = selectedQuery && previewResult?.query === selectedQuery && previewResult.revision === overviewAttempt
        ? previewResult : null;
    const previewPending = Boolean(manualQuery && !preview);
    const missingEstimate = Boolean(selectedOverview && !hasPlanningEstimate &&
        ['draft', 'pending_approval'].includes(subscription?.status));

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
    const hasOrganizationFilter = Boolean(filters.buhId || filters.divisionId || filters.departmentId);
    const matchesPostedLine = line => (!filters.buhId || String(line.buhId) === filters.buhId)
        && (!filters.divisionId || String(line.divisionId) === filters.divisionId)
        && (!filters.departmentId || String(line.departmentId) === filters.departmentId);
    const scopedItems = hasOrganizationFilter ? new Map([...itemsBySubscription].map(([id, item]) =>
        [id, scopePostedAllocations(item, month, matchesPostedLine)])) : itemsBySubscription;
    const subscriptionMatches = item => {
        if ((subscription && String(item.id) !== String(subscription.id)) ||
            (filters.vendorId && String(item.vendorId) !== filters.vendorId)) return false;
        const posting = scopedItems.get(String(item.id));
        return Boolean(posting?.sample?.items?.length || posting?.postedItems?.length ||
            departmentMatches([item.departmentId, ...(rulesBySubscription.get(String(item.id)) ?? [])
                .flatMap(rule => ruleDepartmentIds(rule, item)), ...((!hasRecordedCost(posting) && posting?.samplePreview?.rollups?.departments) || [])
                .map(department => department.id)].filter(id => id != null)));
    };
    const scopedSubscriptions = subscriptions.filter(subscriptionMatches);
    const savedRuleRows = scopedSubscriptions.flatMap(item => (rulesBySubscription.get(String(item.id)) ?? [])
        .map(rule => ({ rule, subscription: item, item: scopedItems.get(String(item.id)) })))
        .filter(({ rule, subscription: item }) => (!filters.method || rule.method === filters.method)
            && (!filters.status || ruleStatus(rule, month) === filters.status)
            && departmentMatches(ruleDepartmentIds(rule, item)))
        .sort((x, y) => subscriptionLabel(x.subscription).localeCompare(subscriptionLabel(y.subscription))
            || y.rule.effectiveFrom.localeCompare(x.rule.effectiveFrom));
    const filteredRuleSubscriptions = new Set(savedRuleRows.map(row => row.subscription.id));
    const inPeriodRuleSubscriptions = new Set(savedRuleRows.filter(row => ruleStatus(row.rule, month) === 'active')
        .map(row => row.subscription.id));
    const monthRows = scopedSubscriptions.filter(item => (!filters.method && !filters.status) || filteredRuleSubscriptions.has(item.id))
        .map(item => ({ subscription: item, item: scopedItems.get(String(item.id)) }));
    // A saved subscription-month can have an estimate or posting even when no rule row represents it.
    const subscriptionRows = filters.method || filters.status ? [] : monthRows.flatMap(row => {
        const id = row.subscription.id;
        const hasRule = rulesBySubscription.has(String(id));
        const { illustrative, officialRecord } = savedMonthPostings(row.item, month);
        const automaticLabel = automaticAllocationLabel(row.subscription);
        const automatic = Boolean(automaticLabel);
        if (hasRule && (inPeriodRuleSubscriptions.has(id) || automatic || (!illustrative && !officialRecord))) return [];
        return [{ ...row, rule: null, automatic,
            ruleLabel: automaticLabel ?? (hasRule ? 'No matching rule in period' : 'No saved rule') }];
    }).sort((x, y) => subscriptionLabel(x.subscription).localeCompare(subscriptionLabel(y.subscription)));
    const ruleRows = [...savedRuleRows, ...subscriptionRows];
    const overviewItems = monthRows.flatMap(({ item }) => item ? [item] : []);
    const sample = summarizeSampleAllocations(overviewItems, month);
    const official = summarizeOfficialAllocations(overviewItems);
    const portfolioSamplePreviews = subscription ? [] : overviewItems.filter(item => !hasRecordedCost(item)).flatMap(({ samplePreview: entry }) => {
        if (entry?.dataClass !== 'sample' || entry.month !== month || !Array.isArray(entry.items)) return [];
        const items = entry.items.filter(line => departmentMatches([line.departmentId]));
        return items.length ? [{ items, reason: entry.reason, rollups: {
            departments: (entry.rollups?.departments ?? []).filter(department => departmentMatches([department.id])),
        } }] : [];
    });
    const sampleMonth = overviewItems.filter(item => !hasRecordedCost(item)).flatMap(item => item.sampleMonths ?? []).filter(value => value !== month).sort().at(-1);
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

    // Assigning, reassigning or revoking seats changes usage-based costs, so read the calculation again.
    useEffect(() => subscribeToLicenseChanges(() => setOverviewAttempt(value => value + 1)), []);

    // An open rule editor keeps its choices until it closes.
    useDataRefresh(() => {
        if (editor) return;
        setCatalogAttempt(value => value + 1);
        setOverviewAttempt(value => value + 1);
    });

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
        if (!ledgerQuery) return;
        const controller = new AbortController();
        void costAllocationApi.ledger(ledgerQuery.id, ledgerQuery.month, controller.signal).then(data => {
            if (!controller.signal.aborted) setLedgerResult({ query: ledgerQuery, attempt: ledgerAttempt, revision: overviewAttempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setLedgerResult({ query: ledgerQuery, attempt: ledgerAttempt, revision: overviewAttempt, error });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, ledgerAttempt, ledgerQuery, overviewAttempt]);

    useEffect(() => {
        if (!selectedQuery) return;
        const controller = new AbortController();
        void costAllocationApi.preview(selectedQuery.id, selectedQuery.month, controller.signal).then(data => {
            if (!controller.signal.aborted) setPreviewResult({ query: selectedQuery, revision: overviewAttempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setPreviewResult({ query: selectedQuery, revision: overviewAttempt, error });
            }
        });
        return () => controller.abort();
    }, [handleSessionError, overviewAttempt, selectedQuery]);

    function updateParams(next) {
        latestParams.current = next;
        setParams(next, { replace: true });
    }

    function chooseSubscription(id) {
        if ((latestParams.current.get('subscriptionId') ?? '') === id) return;
        const next = new URLSearchParams(latestParams.current);
        if (id) next.set('subscriptionId', id);
        else next.delete('subscriptionId');
        updateParams(next);
        setNotice('');
        setQuery(null);
        setEditor(null);
    }

    function changeMonth(value) {
        const next = new URLSearchParams(latestParams.current);
        next.set('month', value);
        updateParams(next);
        setQuery(null);
        setNotice('');
    }

    function previewSubscription(item) {
        chooseSubscription(String(item.id));
        const selectedMonth = latestParams.current.get('month') ?? currentMonth;
        if (validAllocationMonth(selectedMonth)) setQuery({ id: item.id, month: selectedMonth });
    }

    function submitPreview(event) {
        event.preventDefault();
        const selected = currentSelection();
        if (selected && !previewPending) previewSubscription(selected);
    }

    function currentSelection() {
        const id = latestParams.current.get('subscriptionId');
        return id === requestedId ? subscription : idOf(subscriptions, id);
    }

    function openEditor() {
        if (!overview?.data) return;
        const selected = currentSelection();
        setEditor({ subscriptionId: configurable(selected) ? selected.id : null, rule: null });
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

    function sampleUpdated(postedQuery, error) {
        if (String(postedQuery.id) === latestParams.current.get('subscriptionId')
            && postedQuery.month === (latestParams.current.get('month') ?? currentMonth)) {
            setSampleError(error ? { query: postedQuery, message: error } : null);
            setNotice(error ? '' : 'Month posted.');
        }
        setOverviewAttempt(value => value + 1);
    }

    const selectedUserAllocation = hasUserAllocation(subscription) ? subscription.userAllocation : null;
    const showConfigure = (!requestedSubscription || (!requestedSubscription.isDemo && !archivedRequest
        && !hasUserAllocation(requestedSubscription))) && subscriptions.some(configurable);
    const overviewLoading = validMonth && !overview;
    const selectedRules = subscription ? rulesBySubscription.get(String(subscription.id)) ?? [] : [];
    const missingPricingModel = configureAllowed && subscription && !subscription.isDemo && !subscription.historical
        && !selectedUserAllocation && !subscription.seatlessPurchase && !['fixed', 'per_seat'].includes(subscription.pricingModel);
    const pricingGuidance = missingPricingModel ? 'Confirm the pricing model before configuring shared allocation rules.'
        + (subscription.departmentId == null ? ' Dedicated also requires an owning department.' : '') : null;
    const hasActiveRule = selectedRules.some(rule => ruleStatus(rule, month) === 'active');
    const missingRuleAction = archivedRequest ? 'Archived subscriptions are read-only.'
        : pricingGuidance ?? (canConfigure ? 'Choose Configure Allocation to save an effective-dated rule for this subscription.'
        : configureAllowed ? 'Complete the subscription setup before saving a rule.'
            : 'Ask an IT Admin with settings access to configure the allocation rule.');
    const seatBasis = hasSeatAllocation(subscription);
    const noRulesMessage = selectedUserAllocation ? 'Allocated from the subscription users'
        : subscription && !selectedRules.length ? 'Allocation rule not configured'
            : 'No allocation rules match the selected filters.';

    return <div className="cost-allocation-page">
        {!catalog && <p className="allocation-status" role="status">Loading eligible subscriptions&hellip;</p>}
        {catalog?.error && <AllocationRequestError error={catalog.error} subject="cost allocation"
            retry={() => setCatalogAttempt(value => value + 1)}/>}
        {catalog?.data && <>
            {subscriptions.length ? <>
                <AllocationFilters subscriptions={subscriptions} searchableSubscriptions={pickerSubscriptions} optionLabel={subscriptionOption}
                    fieldRef={subscriptionField} selectedId={subscriptionId} onSubscriptionChange={chooseSubscription}
                    month={month} onMonthChange={changeMonth}
                    filters={filters} onFiltersChange={setFilters} filterOptions={options}
                    canPreview={canPreview} busy={previewPending} onSubmit={submitPreview}/>
                {!requestedSubscription && <p className="allocation-status" role={requestedId ? 'alert' : undefined}>
                    {requestedId ? 'The saved subscription is unavailable for cost allocation. Choose an eligible subscription.'
                        : 'Choose a subscription to enable Preview Calculation.'}
                </p>}
                {historicalUnavailable && <p className="allocation-status" role="status">
                    {nameOf(requestedSubscription)} has no applicable financial period or saved posting for {month}.
                    Choose an active subscription or another month to view historical records.
                </p>}
            </> : <p className="allocation-status">No subscriptions are available for cost allocation.</p>}
            {overview?.error && <AllocationRequestError error={overview.error} subject="the cost allocation overview"
                retry={() => setOverviewAttempt(value => value + 1)}/>}
            {subscription && <section className="admin-records-card allocation-panel" aria-label="Selected subscription details">
                <div className="admin-records-header"><h2>Selected subscription details</h2></div>
                <dl className="admin-records-details allocation-card-body allocation-totals">
                    <div><dt>Owning Department</dt><dd>
                        {owningOrganizationName(subscription.departmentName, subscription.departmentId)}
                    </dd></div>
                    <div><dt>Owning Division</dt><dd>
                        {owningOrganizationName(subscription.divisionName, subscription.divisionId)}
                    </dd></div>
                    <div><dt>Effective Date</dt><dd>
                        <FinancialPeriodEffectiveDates periods={selectedOverview?.financialPeriods} loading={validMonth && !overview}/>
                    </dd></div>
                    <div><dt>Allocated to</dt><dd>
                        {selectedUserAllocation ? userAllocationSummary(selectedUserAllocation)
                            : hasActiveRule ? 'Saved allocation rule'
                                : seatBasis ? seatAllocationSummary(subscription)
                                    : selectedRules.length ? 'Saved allocation rule' : 'Not allocated yet'}
                    </dd></div>
                </dl>
            </section>}
            {overview?.data && <AllocationSummary asOf={overview.data.asOf}
                items={overviewItems} sample={sample} official={official} estimateMissingCount={estimateMissingCount}/>}
            <div className="allocation-workspace">
                <section className="admin-records-card allocation-panel allocation-rules-panel" aria-labelledby={rulesHeading}
                    aria-busy={overviewLoading || undefined}>
                    <div className="admin-records-header">
                        <h2 id={rulesHeading}>Allocation Rules</h2>
                        <div className="admin-records-actions allocation-rule-controls">
                            {overview?.data && <AllocationConfigurationStatus rows={ruleRows} month={month}/>}
                            {showConfigure && <button type="button" className="admin-records-button admin-records-primary" ref={trigger}
                                aria-haspopup="dialog" aria-disabled={!overview?.data || undefined} onClick={openEditor}>
                                <Plus size={16} aria-hidden="true"/> Configure Allocation
                            </button>}
                        </div>
                    </div>
                    {pricingGuidance && hasActiveRule && <p className="allocation-card-body">{pricingGuidance}</p>}
                    {notice && <p className="allocation-status" role="status">{notice}</p>}
                    {!validMonth && <p className="allocation-card-body">Choose an allocation month to load the rules.</p>}
                    {overviewLoading && <p className="allocation-status" role="status">Loading allocation rules&hellip;</p>}
                    {selectedUserAllocation && !hasActiveRule && <SubscriptionUserAllocation allocation={selectedUserAllocation}/>}
                    {seatBasis && !hasActiveRule && <div className="allocation-card-body">
                        <p><strong>{allocationMethods.assigned_seats}:</strong> {seatAllocationSummary(subscription)}.</p>
                        <p>Each department is charged for the seats its people hold in Licenses &gt; Allocations.
                            Assign or revoke seats there; this page follows automatically.</p>
                    </div>}
                    {overview?.data && selectedRules.length > 0 && !hasActiveRule && !selectedUserAllocation && !seatBasis &&
                        <p className="allocation-card-body">No saved allocation rule is in effect for {month}. {missingRuleAction}</p>}
                    {overview?.data && !savedRuleRows.length && ruleRows.length > 0 && !selectedUserAllocation && !seatBasis && <div className="allocation-card-body">
                        <p>{noRulesMessage}</p>{subscription && !selectedRules.length && <p>{missingRuleAction}</p>}
                    </div>}
                    {overview?.data && <AllocationRulesTable headingId={rulesHeading} rows={ruleRows} month={month}
                        onPreview={previewSubscription}
                        canEdit={(rule, item) => configurable(item) && rule.effectiveTo == null}
                        onEdit={(rule, item, button) => {
                            editTrigger.current = button;
                            setEditor({ subscriptionId: item.id, rule });
                        }}
                        emptyMessage={noRulesMessage}
                        emptyAction={subscription && !selectedRules.length ? missingRuleAction
                            : 'Review the filters or selected subscription.'}/>}
                </section>
                <AllocationPreviewPanel preview={selectedQuery ? preview ?? {} : null} subscription={subscription} month={month}
                    official={official.detail} sample={sample} sampleMonth={sampleMonth} samplePreview={samplePreview}
                    portfolioSamplePreviews={portfolioSamplePreviews}
                    sampleError={sampleError?.query === ledgerQuery ? sampleError.message : null}
                    sampleAction={configureAllowed && samplePreview?.canPost === true &&
                        <SamplePostingAction key={subscriptionId + ':' + month} query={ledgerQuery}
                            handleSessionError={handleSessionError} onUpdated={sampleUpdated}/>}
                    onMonthChange={changeMonth} missingEstimate={missingEstimate}
                    onRetry={manualQuery ? undefined : () => previewSubscription(subscription)}/>
            </div>
            {manualQuery && <>
                {preview?.data?.importedEstimate && <ImportedCostEstimate estimate={preview.data.importedEstimate}/>}
                {preview?.data?.unverifiedEstimate && !preview.data.isDemo &&
                    <UnverifiedAllocationPreview estimate={preview.data.unverifiedEstimate}/>}
                {preview?.data && subscription.status === 'draft' && subscription.importedPurchase && !preview.data.importedEstimate &&
                    <p className="allocation-status">No imported cost estimate is available. Confirm the billing cycle and matching contract amount.</p>}
                <CostAllocationResults preview={preview} subscription={subscription} retry={() => setQuery({ ...manualQuery })}/>
            </>}
            <OfficialLedger headingId={monthHeading} month={validMonth ? month : null}
                rows={overview?.data ? monthRows : null} selected={Boolean(subscription)}>
                <LedgerDetails query={ledgerQuery} ledger={ledger} canManage={configureAllowed}
                    handleSessionError={handleSessionError} onRetry={() => setLedgerAttempt(value => value + 1)}
                    onUpdated={() => setOverviewAttempt(value => value + 1)}/>
            </OfficialLedger>
        </>}
        {editor && <AllocationRuleDialog key={(editor.subscriptionId ?? 'new') + '-' + (editor.rule?.id ?? 'add')}
            subscription={editor.subscriptionId != null ? idOf(subscriptions, editor.subscriptionId) : null}
            choices={subscriptions.filter(configurable)} unavailable={subscriptions.filter(needsSetup)} labelOf={nameOf}
            departments={departments} canSupersede={hasOpenRule}
            initialRule={editor.rule ?? undefined} onClose={closeEditor} onSaved={saved} handleSessionError={handleSessionError}/>}
    </div>;
}
