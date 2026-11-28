import { useEffect, useId, useRef, useState } from 'react';
import { costAllocationApi } from '../../api/cost-allocation.api.js';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { AllocationRuleDialog } from './AllocationRuleDialog.jsx';
import { AllocationLedger, AllocationPreviewContent, AllocationRequestError } from './CostAllocationResults.jsx';
import { allocationDemoNotice, allocationMethods, departmentLabel, subscriptionLabel } from './allocation-presentation.js';

export function CostAllocationDemo({ canConfigure, handleSessionError }) {
    const controlsHeading = useId();
    const previewHeading = useId();
    const editorTrigger = useRef(null);
    const pendingPreview = useRef(null);
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [catalogResult, setCatalogResult] = useState(null);
    const [subscriptionId, setSubscriptionId] = useState('');
    const [overrides, setOverrides] = useState(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [running, setRunning] = useState(false);
    const [preview, setPreview] = useState(null);
    const [previewError, setPreviewError] = useState(null);
    const catalog = catalogResult?.attempt === catalogAttempt ? catalogResult : null;
    const subscriptions = catalog?.data?.subscriptions ?? [];
    const preset = subscriptions.find(item => String(item.id) === subscriptionId) ?? subscriptions[0];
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
            const data = await costAllocationApi.demoPreview(preset.id, draft, controller.signal);
            if (!controller.signal.aborted) {
                setPreview({ data, query: { id: preset.id, month: data.asOf.slice(0, 7) } });
            }
        } catch (error) {
            if (!controller.signal.aborted) throw error;
        } finally {
            if (pendingPreview.current === controller) pendingPreview.current = null;
        }
    }

    async function submit(event) {
        event?.preventDefault();
        if (!preset || pendingPreview.current) return;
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
        <section className="admin-records-card" aria-labelledby={controlsHeading} aria-busy={!catalog || running || undefined}>
            <div className="admin-records-header"><div>
                <h2 id={controlsHeading}>Demo Preview</h2>
                <p>Use current license assignments and hypothetical monthly costs.</p>
            </div></div>
            <div className="allocation-card-body allocation-demo-controls">
                <p className="allocation-demo-banner" role="note">{allocationDemoNotice}</p>
                {!catalog && <p role="status">Loading demo scenarios&hellip;</p>}
                {catalog?.error && <AllocationRequestError error={catalog.error} subject="demo scenarios"
                    retry={() => setCatalogAttempt(value => value + 1)}/>}
                {catalog?.data && !preset && <p>No demo subscriptions are available.</p>}
                {preset && <form className="subscription-form" onSubmit={submit}>
                    <div className="allocation-demo-picker">
                        <label>Demo subscription
                            <select value={String(preset.id)} disabled={running} onChange={event => {
                                setSubscriptionId(event.target.value);
                                reset();
                            }}>
                                {subscriptions.map(item => <option key={item.id} value={item.id}>
                                    {(item.productName || subscriptionLabel(item)) + ' (#' + item.id + ')'}
                                </option>)}
                            </select>
                        </label>
                        <dl className="admin-records-details allocation-totals" aria-label="Current demo rule">
                            <div><dt>Allocation method</dt><dd>{allocationMethods[rule.method]}</dd></div>
                            <div><dt>Simulated monthly cost</dt><dd>{formatFinanceMoney(preset.currency, rule.monthlyCost)}</dd></div>
                            <div><dt>Snapshot date</dt><dd>{preview?.data.asOf ?? preset.asOf} UTC</dd></div>
                        </dl>
                    </div>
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
                    <div className="admin-records-actions">
                        <button className="admin-records-button admin-records-primary" type="submit" disabled={running}>
                            {running ? 'Calculating demo preview\u2026' : 'Preview demo scenario'}
                        </button>
                        {canConfigure && <button type="button" className="admin-records-button" ref={editorTrigger} disabled={running}
                            aria-haspopup="dialog" onClick={() => setEditorOpen(true)}>Configure demo rule</button>}
                        {overrides && <button type="button" className="admin-records-button" disabled={running}
                            onClick={reset}>Restore preset</button>}
                    </div>
                </form>}
                {previewError && <AllocationRequestError error={previewError} subject="the demo preview" retry={submit}/>}
            </div>
        </section>
        {preview && <>
            <section className="admin-records-card" aria-labelledby={previewHeading}>
                <div className="admin-records-header"><h2 id={previewHeading}>Simulated allocation preview</h2></div>
                <AllocationPreviewContent data={preview.data} subscription={preset} headingId={previewHeading}/>
            </section>
            <AllocationLedger query={preview.query} handleSessionError={handleSessionError} demo/>
        </>}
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
