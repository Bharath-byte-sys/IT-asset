import { Eye, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection } from './AssetRecordDialogs.jsx';
import { formatReportCell } from './AssetReportingData.js';
import { useDepreciationAction, useDepreciationRead } from './depreciationState.js';
import { titleLabel } from './physicalAssetData.js';

const money = (value, currency) => formatReportCell(value, 'money', currency);

function SchedulePeriods({ schedule, preview }) {
    const heading = useId();
    return <section className="asset-ops-group" aria-labelledby={heading}>
        <h3 id={heading}>{preview ? 'Calculation preview' : 'Schedule periods'}</h3>
        {schedule.periods.length ? <AdminDataTable headingId={heading} columns={['Period start', 'Period end', 'Financial year',
            'Opening book value', 'Depreciation', 'Accumulated depreciation', 'Closing book value', 'Status']}>
            {schedule.periods.map(period => <tr key={period.id ?? period.periodStart}>
                <td>{period.periodStart}</td><td>{period.periodEnd}</td><td>{period.financialYear}</td>
                <td>{money(period.openingBookValue, schedule.currency)}</td><td>{money(period.depreciationAmount, schedule.currency)}</td>
                <td>{money(period.accumulatedDepreciation, schedule.currency)}</td><td>{money(period.closingBookValue, schedule.currency)}</td>
                <td>{preview ? 'Estimate' : titleLabel(period.status)}</td>
            </tr>)}
        </AdminDataTable> : <p>No periods are available.</p>}
    </section>;
}

function ScheduleFacts({ schedule, preview, estimate }) {
    return <AssetFacts entries={[
        ['Asset', [schedule.assetCode, schedule.assetName].filter(Boolean).join(' · ')], ['Policy', schedule.policyName],
        [estimate ? 'Purchase cost (estimate)' : 'Capitalized cost', money(schedule.depreciableCost, schedule.currency)], ['Residual value', money(schedule.residualValue, schedule.currency)],
        ['Useful life', schedule.usefulLifeMonths + ' months'], ['Frequency', titleLabel(schedule.frequency)],
        ['Start date', schedule.startDate], ['End date', schedule.endDate],
        ...(!preview ? [
            ['Current book value', money(schedule.currentBookValue, schedule.currency)],
            ['Posted accumulated depreciation', money(schedule.postedAccumulatedDepreciation, schedule.currency)],
        ] : []),
    ]}/>;
}

function ScheduleDraft({ api, report, onClose, onSaved }) {
    const [fields, setFields] = useState({ assetId: '', policyId: '', startDate: '' });
    const [preview, setPreview] = useState(null);
    const action = useDepreciationAction();
    const close = () => { if (!action.pending) onClose(); };
    const asset = report.assets.find(row => String(row.id) === fields.assetId);
    const policies = report.policies.filter(policy => ['approved', 'draft'].includes(policy.status)
        && (policy.categoryId == null || String(policy.categoryId) === String(asset?.categoryId)));
    const selectedPolicy = policies.find(policy => String(policy.id) === fields.policyId);
    const assets = report.assets.map(row => ({ id: row.id, name: [row.assetCode, row.assetName].filter(Boolean).join(' · ') }));
    const capitalized = asset?.capitalizationStatus === 'capitalized';
    // Assets not yet capitalized can still be previewed from the purchase cost; only capitalized assets can be saved.
    const basis = capitalized ? asset.capitalizedCost : asset?.purchaseCost;
    const hasBasis = basis != null && Boolean(asset?.currency);
    const canCalculate = hasBasis && fields.policyId && fields.startDate;
    const input = { assetId: Number(fields.assetId), policyId: Number(fields.policyId), startDate: fields.startDate };

    function change(name, value) {
        setPreview(null);
        action.clearError();
        if (name === 'assetId') {
            const selected = report.assets.find(row => String(row.id) === value);
            setFields({ assetId: value, policyId: '', startDate: selected?.depreciationStartDate ?? '' });
        } else if (name === 'policyId' && !asset?.depreciationStartDate) {
            // Default to the earliest date the policy and the purchase date both allow.
            const effective = report.policies.find(policy => String(policy.id) === value)?.effectiveDate;
            const earliest = [asset?.purchaseDate, effective].filter(Boolean).sort().at(-1);
            setFields({ ...fields, policyId: value, startDate: fields.startDate || (earliest ?? '') });
        } else setFields({ ...fields, [name]: value });
    }

    function submit(event) {
        event.preventDefault();
        if (canCalculate) void action.run(() => api.preview(input), setPreview);
    }

    return <AssetDialog title="Preview depreciation schedule" onClose={close}>
        <form className="asset-ops-form" onSubmit={submit}>
            <AssetFormSection title="Schedule details">
                <AssetField label="Asset" name="assetId" value={fields.assetId} choices={assets} required disabled={action.pending}
                    onChange={event => change('assetId', event.currentTarget.value)}/>
                <AssetField label="Depreciation policy" name="policyId" value={fields.policyId} required disabled={!asset || action.pending}
                    choices={policies.map(row => ({ id: row.id, name: row.name + (row.status === 'draft' ? ' (Draft)' : '') }))}
                    onChange={event => change('policyId', event.currentTarget.value)}/>
                <AssetField label="Depreciation start date" name="startDate" type="date" value={fields.startDate} required
                    readOnly={Boolean(asset?.depreciationStartDate)} disabled={action.pending}
                    onChange={event => change('startDate', event.currentTarget.value)}/>
            </AssetFormSection>
            {asset && <AssetFacts entries={[[ capitalized ? 'Capitalized cost' : 'Purchase cost', money(basis, asset.currency) ]]}/>}
            {asset && !hasBasis && <p role="status">Record the purchase cost and currency of this asset first.</p>}
            {asset && hasBasis && !capitalized && <p role="status">{asset.capitalizationStatus === 'pending'
                ? 'Estimate from the purchase cost. To save a schedule, first capitalize this asset under Asset capitalization.'
                : 'Estimate from the purchase cost. This asset is not capitalized, so its schedule cannot be saved.'}</p>}
            {asset && !policies.length && <p role="status">No depreciation policy applies to this asset category. Add one under Depreciation policies.</p>}
            {preview && selectedPolicy?.status === 'draft' && <p role="status">Approve the policy before saving a schedule.</p>}
            {action.error && <p role="alert" className="asset-ops-error">{action.error}</p>}
            <div className="admin-records-actions">
                <button type="submit" className="asset-button" disabled={!canCalculate || action.pending}>
                    {action.pending ? 'Working…' : 'Calculate preview'}
                </button>
                {preview && capitalized && selectedPolicy?.status === 'approved' && report.actions?.manage && <button type="button"
                    className="asset-button asset-button--primary" disabled={action.pending}
                    onClick={() => void action.run(() => api.createSchedule(input), onSaved)}>Save schedule</button>}
                <button type="button" className="asset-button" onClick={close} disabled={action.pending}>Cancel</button>
            </div>
        </form>
        {preview && <>
            <p>Estimated values for review.</p>
            <ScheduleFacts schedule={preview} preview estimate={!capitalized}/>
            <SchedulePeriods schedule={preview} preview/>
        </>}
    </AssetDialog>;
}

function SavedSchedule({ api, id, postingEnabled, canPostPeriods, onClose, onPosted }) {
    const resource = useDepreciationRead(api.schedule, id);
    const [updated, setUpdated] = useState(null);
    const [confirming, setConfirming] = useState(false);
    const [message, setMessage] = useState('');
    const action = useDepreciationAction();
    const schedule = updated ?? resource.data;
    const close = () => { if (!action.pending) onClose(); };
    const canPost = postingEnabled && canPostPeriods && schedule?.nextPeriodStart && !schedule.postingBlocker;

    function post(event) {
        event.preventDefault();
        if (!canPost) return;
        void action.run(() => api.postPeriod(id, schedule.nextPeriodStart), result => {
            setUpdated(result.item);
            setConfirming(false);
            setMessage(result.alreadyPosted ? 'This period was already posted.' : 'Depreciation period posted.');
            onPosted();
        });
    }

    return <AssetDialog title="Depreciation schedule" onClose={close}>
        {resource.loading && <p role="status">Loading schedule…</p>}
        {resource.error && <p role="alert" className="asset-ops-error">{resource.error}</p>}
        {schedule && <>
            <ScheduleFacts schedule={schedule}/>
            <SchedulePeriods schedule={schedule}/>
            {!postingEnabled && <p>Posting is disabled pending Finance configuration.</p>}
            {postingEnabled && schedule.postingBlocker && <p>{schedule.postingBlocker}</p>}
            {message && <p role="status">{message}</p>}
            {action.error && <p role="alert" className="asset-ops-error">{action.error}</p>}
            {confirming && canPost ? <form className="asset-ops-form" onSubmit={post}>
                <p>Post the period starting {schedule.nextPeriodStart}? Posted entries are immutable.</p>
                <AssetFormActions action="Confirm posting" onClose={() => { setConfirming(false); action.clearError(); }} pending={action.pending}/>
            </form> : <div className="admin-records-actions">
                {canPost && <button type="button" className="asset-button asset-button--primary"
                    onClick={() => { setMessage(''); setConfirming(true); }}>Post next period</button>}
                <button type="button" className="asset-button" onClick={close}>Close</button>
            </div>}
        </>}
    </AssetDialog>;
}

export function DepreciationSchedules({ api, report, refresh }) {
    const heading = useId();
    const [dialog, setDialog] = useState(null);
    const close = () => setDialog(null);
    const saved = item => { setDialog({ id: item.id }); refresh(); };

    return <section className="asset-ops-group" aria-labelledby={heading}>
        <div className="asset-toolbar">
            <h3 id={heading}>Asset depreciation schedules</h3>
            <button type="button" className="asset-button" onClick={() => setDialog({ draft: true })}>
                <Plus size={16} aria-hidden="true"/> Preview schedule
            </button>
        </div>
        {report.schedules.length ? <AdminDataTable headingId={heading}
            columns={['Asset ID', 'Asset name', 'Policy', 'Capitalized cost', 'Start date', 'Status', 'Actions']}>
            {report.schedules.map(schedule => <tr key={schedule.id}>
                <td>{schedule.assetCode}</td><td>{schedule.assetName}</td><td>{schedule.policyName}</td>
                <td>{money(schedule.depreciableCost, schedule.currency)}</td><td>{schedule.startDate}</td>
                <td>{titleLabel(schedule.status)}</td>
                <td><ActionIconButton icon={Eye} label="View" aria-label={'View schedule ' + schedule.assetCode}
                    onClick={() => setDialog({ id: schedule.id })}/></td>
            </tr>)}
        </AdminDataTable> : <p className="asset-empty">No depreciation schedules have been saved.</p>}
        {dialog?.draft && <ScheduleDraft api={api} report={report} onClose={close} onSaved={saved}/>}
        {dialog?.id && <SavedSchedule api={api} id={dialog.id} postingEnabled={report.postingEnabled === true}
            canPostPeriods={report.actions?.post === true} onClose={close} onPosted={refresh}/>}
    </section>;
}
