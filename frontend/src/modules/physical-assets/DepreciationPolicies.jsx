import { Eye, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection } from './AssetRecordDialogs.jsx';
import { useDepreciationAction } from './depreciationState.js';
import { depreciationLabels, titleLabel } from './physicalAssetData.js';

const frequencies = ['monthly', 'quarterly', 'yearly'].map(id => ({ id, name: titleLabel(id) }));
const methods = Object.entries(depreciationLabels).map(([id, name]) => ({ id, name }));
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    .map((name, index) => ({ id: index + 1, name }));
const percentage = value => value == null ? 'N/A' : String(value) + '%';

function PolicyForm({ api, policy, categories, onClose, onSaved }) {
    const [method, setMethod] = useState(policy?.method ?? '');
    const action = useDepreciationAction();
    const close = () => { if (!action.pending) onClose(); };

    function submit(event) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const category = fields.get('categoryId');
        const body = {
            name: fields.get('name').trim(), categoryId: category ? Number(category) : null, method,
            usefulLifeMonths: Number(fields.get('usefulLifeMonths')), residualValuePercent: fields.get('residualValuePercent'),
            wdvRatePercent: method === 'written_down_value' ? fields.get('wdvRatePercent') : null,
            frequency: fields.get('frequency'), financialYearStartMonth: Number(fields.get('financialYearStartMonth')),
            effectiveDate: fields.get('effectiveDate'),
        };
        void action.run(() => policy ? api.updatePolicy(policy.id, body) : api.createPolicy(body), onSaved);
    }

    return <AssetDialog title={policy ? 'Edit depreciation draft' : 'New depreciation policy'} onClose={close}>
        <form className="asset-ops-form" onSubmit={submit}>
            <AssetFormSection title="Policy details">
                <AssetField label="Policy name" name="name" defaultValue={policy?.name} maxLength={150} required disabled={action.pending}/>
                <AssetField label="Asset category" name="categoryId" defaultValue={policy?.categoryId ?? ''}
                    choices={categories} placeholder="All categories" disabled={action.pending}/>
                <AssetField label="Depreciation method" name="method" value={method} choices={methods} required
                    onChange={event => setMethod(event.currentTarget.value)} disabled={action.pending}/>
                <AssetField label="Useful life (months)" type="number" name="usefulLifeMonths" min="1" max="600" step="1"
                    defaultValue={policy?.usefulLifeMonths} required disabled={action.pending}/>
                <AssetField label="Residual value (%)" type="number" name="residualValuePercent" min="0" max="100" step="0.01"
                    defaultValue={policy?.residualValuePercent} required disabled={action.pending}/>
                {method === 'written_down_value' && <AssetField label="Annual WDV rate (%)" name="wdvRatePercent" type="number"
                    min="0.01" max="100" step="0.01" defaultValue={policy?.wdvRatePercent} required disabled={action.pending}/>}
                <AssetField label="Frequency" name="frequency" choices={frequencies} defaultValue={policy?.frequency ?? ''}
                    required disabled={action.pending}/>
                <AssetField label="Financial year starts in" name="financialYearStartMonth" choices={months}
                    defaultValue={policy?.financialYearStartMonth ?? ''} required disabled={action.pending}/>
                <AssetField label="Effective date" type="date" name="effectiveDate" defaultValue={policy?.effectiveDate}
                    required disabled={action.pending}/>
            </AssetFormSection>
            {action.error && <p role="alert" className="asset-ops-error">{action.error}</p>}
            <AssetFormActions action="Save draft" onClose={close} pending={action.pending}/>
        </form>
    </AssetDialog>;
}

const commands = {
    approve: ['Approve depreciation policy', 'Approve policy'],
    retire: ['Retire depreciation policy', 'Retire policy'],
    delete: ['Delete depreciation draft', 'Delete draft'],
};

function PolicyDetails({ api, policy, categories, actions, onClose, onEdit, onSaved }) {
    const action = useDepreciationAction();
    const [command, setCommand] = useState(null);
    const close = () => { if (!action.pending) onClose(); };

    function submit(event) {
        event.preventDefault();
        const reference = new FormData(event.currentTarget).get('approvalReference');
        const operations = {
            approve: () => api.approvePolicy(policy.id, reference.trim()),
            retire: () => api.retirePolicy(policy.id),
            delete: () => api.deletePolicy(policy.id),
        };
        void action.run(operations[command], onSaved);
    }

    return <AssetDialog title={command ? commands[command][0] : 'Depreciation policy'} onClose={close}>
        <AssetFacts entries={[
            ['Policy name', policy.name], ['Status', titleLabel(policy.status)],
            ['Asset category', categories.find(category => String(category.id) === String(policy.categoryId))?.name
                ?? (policy.categoryId == null ? 'All categories' : 'Unavailable')],
            ['Method', depreciationLabels[policy.method]], ['Useful life', policy.usefulLifeMonths + ' months'],
            ['Residual value', percentage(policy.residualValuePercent)],
            ...(policy.method === 'written_down_value' ? [['Annual WDV rate', percentage(policy.wdvRatePercent)]] : []),
            ['Frequency', titleLabel(policy.frequency)], ['Financial year starts in', months[policy.financialYearStartMonth - 1]?.name],
            ['Effective date', policy.effectiveDate], ['Finance approval reference', policy.approvalReference],
        ]}/>
        {action.error && <p role="alert" className="asset-ops-error">{action.error}</p>}
        {command ? <form className="asset-ops-form" onSubmit={submit}>
            {command === 'approve' && <AssetFormSection title="Finance approval">
                <AssetField label="Finance approval reference" name="approvalReference" maxLength={150} required disabled={action.pending}/>
            </AssetFormSection>}
            {command === 'retire' && <p>Retire this policy for future schedules. Existing schedules are retained.</p>}
            {command === 'delete' && <p>Delete this draft policy?</p>}
            <AssetFormActions action={commands[command][1]} onClose={() => { setCommand(null); action.clearError(); }} pending={action.pending}/>
        </form> : <div className="admin-records-actions">
            {policy.status === 'draft' && actions.manage && <>
                <button type="button" className="asset-button" onClick={onEdit}>Edit draft</button>
                {actions.approve && <button type="button" className="asset-button" onClick={() => setCommand('approve')}>Approve policy</button>}
                <button type="button" className="asset-button" onClick={() => setCommand('delete')}>Delete draft</button>
            </>}
            {policy.status === 'approved' && actions.approve && <button type="button" className="asset-button"
                onClick={() => setCommand('retire')}>Retire policy</button>}
            <button type="button" className="asset-button" onClick={close}>Close</button>
        </div>}
    </AssetDialog>;
}

export function DepreciationPolicies({ api, report, refresh }) {
    const heading = useId();
    const [dialog, setDialog] = useState(null);
    const selected = report.policies.find(policy => policy.id === dialog?.id);
    const actions = report.actions ?? {};
    const close = () => setDialog(null);
    const onSaved = () => { close(); refresh(); };

    return <section className="asset-ops-group" aria-labelledby={heading}>
        <div className="asset-toolbar">
            <h3 id={heading}>Depreciation policies</h3>
            {actions.manage && <button type="button" className="asset-button" onClick={() => setDialog({ edit: true })}>
                <Plus size={16} aria-hidden="true"/> New policy
            </button>}
        </div>
        {report.policies.length ? <AdminDataTable headingId={heading}
            columns={['Policy', 'Method', 'Life (months)', 'Residual value', 'Frequency', 'Effective date', 'Status', 'Actions']}>
            {report.policies.map(policy => <tr key={policy.id}>
                <td>{policy.name}</td><td>{depreciationLabels[policy.method]}</td><td>{policy.usefulLifeMonths}</td>
                <td>{percentage(policy.residualValuePercent)}</td><td>{titleLabel(policy.frequency)}</td>
                <td>{policy.effectiveDate || 'N/A'}</td><td>{titleLabel(policy.status)}</td>
                <td><ActionIconButton icon={Eye} label="View" aria-label={'View policy ' + policy.name}
                    onClick={() => setDialog({ id: policy.id })}/></td>
            </tr>)}
        </AdminDataTable> : <p className="asset-empty">No depreciation policies have been configured.</p>}
        {dialog?.edit && actions.manage && <PolicyForm api={api} policy={selected} categories={report.categories} onClose={close} onSaved={onSaved}/>}
        {selected && !dialog.edit && <PolicyDetails api={api} policy={selected} categories={report.categories} actions={actions}
            onClose={close} onSaved={onSaved} onEdit={() => setDialog({ ...dialog, edit: true })}/>}
    </section>;
}
