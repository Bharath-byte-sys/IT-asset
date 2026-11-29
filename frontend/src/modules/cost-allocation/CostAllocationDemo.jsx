import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { AllocationFilters, validAllocationMonth } from './AllocationFilters.jsx';
import { AllocationRuleDialog } from './AllocationRuleDialog.jsx';
import { AllocationLedger, AllocationPreviewContent, AllocationRequestError } from './CostAllocationResults.jsx';
import { allocationDemoNotice, allocationMethods, departmentLabel, subscriptionLabel } from './allocation-presentation.js';

const demoOption = item => (item.productName || subscriptionLabel(item)) + ' (#' + item.id + ')';

export function CostAllocationDemo({ canConfigure, handleSessionError, subscriptionId, onSubscriptionChange }) {
    const ruleHeading = useId();
    const previewHeading = useId();
    const editorTrigger = useRef(null);
    const pendingPreview = useRef(null);
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [catalogResult, setCatalogResult] = useState(null);
    const [overrides, setOverrides] = useState(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [running, setRunning] = useState(false);
    const [selectedMonth, setSelectedMonth] = useState(null);
    const [preview, setPreview] = useState(null);
    const [previewError, setPreviewError] = useState(null);
    const catalog = catalogResult?.attempt === catalogAttempt ? catalogResult : null;
    const subscriptions = catalog?.data?.subscriptions ?? [];
    const preset = subscriptions.find(item => String(item.id) === subscriptionId) ?? subscriptions[0];
    const presetId = preset?.id;
    const snapshotMonth = preset?.asOf?.slice(0, 7) ?? '';
    const month = selectedMonth ?? snapshotMonth;
    const canPreview = Boolean(preset && validAllocationMonth(month));
    const ledgerQuery = useMemo(() => presetId != null && validAllocationMonth(month)
        ? { id: presetId, month } : null, [presetId, month]);
    const rule = overrides ?? (preset && { ...preset.defaultRule, monthlyCost: preset.defaultMonthlyCost });

    useEffect(() => {
        const controller = new AbortController();
        void costAllocationApi.demoCatalog(controller.signal).then(data => {
            if (!controller.signal.aborted) setCatalogResult({ attempt: catalogAttempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setCatalogResult({ attempt: catalogAttempt, error });
        });
        return () => controller.abort();
    }, [catalogAttempt, handleSessionError]);

    useEffect(() => () => pendingPreview.current?.abort(), []);

    async function calculate(draft) {
        const controller = new AbortController();
        pendingPreview.current = controller;
        setPreviewError(null);
        try {
            const data = await costAllocationApi.demoPreview(preset.id, { ...draft, month }, controller.signal);
            if (!controller.signal.aborted) {
                setPreview(data);
            }
        } catch (error) {
            if (!controller.signal.aborted) throw error;
        } finally {
            if (pendingPreview.current === controller) pendingPreview.current = null;
        }
    }

    async function submit(event) {
        event?.preventDefault();
        if (!canPreview || pendingPreview.current) return;
        setRunning(true);
        setPreview(null);
        try {
            await calculate(overrides ?? {});
        } catch (error) {
            if (!handleSessionError(error)) setPreviewError(error);
        } finally {
            setRunning(false);
        }
    }

    function reset() {
        setOverrides(null);
        setPreview(null);
        setPreviewError(null);
    }

    function closeEditor() {
        setEditorOpen(false);
        editorTrigger.current?.focus({ preventScroll: true });
    }

    return <>
        <section className="allocation-demo-controls" aria-label="Demo calculation inputs" aria-busy={!catalog || running || undefined}>
            <p className="allocation-demo-banner" role="note">{allocationDemoNotice}</p>
            {!catalog && <p className="allocation-status" role="status">Loading demo scenarios&hellip;</p>}
            {catalog?.error && <AllocationRequestError error={catalog.error} subject="demo scenarios"
                retry={() => setCatalogAttempt(value => value + 1)}/>}
            {catalog?.data && !preset && <p className="allocation-status">No demo subscriptions are available.</p>}
            {preset && <AllocationFilters subscriptions={subscriptions} optionLabel={demoOption}
                subscriptionLabel="Demo subscription" selectedId={presetId} onSubscriptionChange={id => {
                    if (id === String(presetId)) return;
                    onSubscriptionChange(id);
                    reset();
                }} month={month} onMonthChange={value => {
                    setSelectedMonth(value);
                    setPreview(null);
                    setPreviewError(null);
                }} onSubmit={submit} busy={running} disabled={running} canPreview={canPreview}/>}
            {running && <p className="allocation-status" role="status">Calculating demo preview&hellip;</p>}
            {previewError && <AllocationRequestError error={previewError} subject="the demo preview" retry={submit}/>}
        </section>
        {preview && <section className="allocation-preview" aria-labelledby={previewHeading}>
            <h2 id={previewHeading} className="admin-sr-only">Simulated allocation preview</h2>
            <AllocationPreviewContent data={preview} subscription={preset} headingId={previewHeading}/>
        </section>}
        <div className="allocation-footer">
            <section className="admin-records-card allocation-panel" aria-labelledby={ruleHeading}>
                <div className="admin-records-header">
                    <h2 id={ruleHeading}>Demo Allocation Rule</h2>
                    {canConfigure && rule && <button type="button" className="admin-records-button" ref={editorTrigger}
                        disabled={running || !canPreview} aria-haspopup="dialog" onClick={() => setEditorOpen(true)}>
                        Configure demo rule
                    </button>}
                </div>
                {rule ? <>
                    <dl className="admin-records-details allocation-card-body allocation-totals" aria-label="Current demo rule">
                        <div><dt>Allocation method</dt><dd>{allocationMethods[rule.method]}</dd></div>
                        <div><dt>Simulated monthly cost</dt><dd>{formatFinanceMoney(preset.currency, rule.monthlyCost)}</dd></div>
                        <div><dt>Snapshot date</dt><dd>{preview?.asOf ?? preset.asOf} UTC</dd></div>
                    </dl>
                    {overrides?.targets.length > 0 && <ul className="allocation-demo-targets">
                        {overrides.targets.map(target => {
                            const department = preset.departments.find(item => String(item.id) === String(target.departmentId));
                            return <li key={target.departmentId}>
                                {department ? departmentLabel(department) : 'Department #' + target.departmentId}
                                {target.percentage != null && <> &middot; {target.percentage}%</>}
                                {target.amount != null && <> &middot; {formatFinanceMoney(preset.currency, target.amount)}</>}
                            </li>;
                        })}
                    </ul>}
                    {overrides && <div className="allocation-card-body"><button type="button"
                        className="admin-records-button" disabled={running} onClick={reset}>Restore preset</button></div>}
                </> : <p className="allocation-card-body">Choose a demo subscription to view its temporary rule.</p>}
            </section>
            <AllocationLedger query={ledgerQuery} handleSessionError={handleSessionError} demo/>
        </div>
        {editorOpen && preset && canConfigure && <AllocationRuleDialog subscription={preset} departments={preset.departments}
            handleSessionError={handleSessionError} onClose={closeEditor} demo={{
                rule, methods: catalog.data.methods,
                async apply(draft) {
                    await calculate(draft);
                    setOverrides(draft);
                },
            }}/>}
    </>;
}
