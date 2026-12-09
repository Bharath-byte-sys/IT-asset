import { useId, useState } from 'react';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection } from './AssetRecordDialogs.jsx';
import { useDepreciationAction } from './depreciationState.js';
import { titleLabel } from './physicalAssetData.js';

// Finance confirms each asset's capitalized cost before a depreciation schedule can be generated (Phase 2 PRD §5.14, §7).
function CapitalizeDialog({ api, asset, onClose, onSaved }) {
    const action = useDepreciationAction();
    const close = () => { if (!action.pending) onClose(); };

    function submit(event) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const body = { financeReference: fields.get('financeReference').trim() };
        if (fields.get('capitalizedCost')) body.capitalizedCost = fields.get('capitalizedCost');
        if (fields.get('capitalizationDate')) body.capitalizationDate = fields.get('capitalizationDate');
        void action.run(() => api.capitalizeAsset(asset.id, body), onSaved);
    }

    return <AssetDialog title={'Capitalize ' + asset.assetCode} onClose={close}>
        <AssetFacts entries={[['Asset', asset.assetCode + ' — ' + asset.assetName], ['Currency', asset.currency]]}/>
        <form className="asset-ops-form" onSubmit={submit}>
            <AssetFormSection title="Finance capitalization">
                <AssetField label="Capitalized cost (blank uses the purchase cost)" name="capitalizedCost" type="number"
                    min="0.01" step="0.01" disabled={action.pending}/>
                <AssetField label="Capitalization date (blank uses the purchase date)" name="capitalizationDate" type="date"
                    disabled={action.pending}/>
                <AssetField label="Finance capitalization reference" name="financeReference" maxLength={150} required
                    disabled={action.pending}/>
            </AssetFormSection>
            {action.error && <p role="alert" className="asset-ops-error">{action.error}</p>}
            <AssetFormActions action="Capitalize asset" onClose={close} pending={action.pending}/>
        </form>
    </AssetDialog>;
}

export function DepreciationCapitalization({ api, report, refresh }) {
    const heading = useId();
    const [selected, setSelected] = useState(null);
    const pending = report.assets.filter(asset => asset.capitalizationStatus === 'pending');
    const canCapitalize = report.actions?.approve === true;

    return <section className="asset-ops-group" aria-labelledby={heading}>
        <div className="asset-toolbar"><h3 id={heading}>Asset capitalization</h3></div>
        {pending.length ? <AdminDataTable headingId={heading} columns={['Asset ID', 'Asset', 'Status', 'Actions']}>
            {pending.map(asset => <tr key={asset.id}>
                <td>{asset.assetCode}</td><td>{asset.assetName}</td><td>{titleLabel(asset.capitalizationStatus)}</td>
                <td>{canCapitalize ? <button type="button" className="asset-button"
                    onClick={() => setSelected(asset)}>Capitalize</button> : 'Finance approval required'}</td>
            </tr>)}
        </AdminDataTable> : <p className="asset-empty">No assets are pending capitalization.</p>}
        {selected && <CapitalizeDialog api={api} asset={selected} onClose={() => setSelected(null)}
            onSaved={() => { setSelected(null); refresh(); }}/>}
    </section>;
}
