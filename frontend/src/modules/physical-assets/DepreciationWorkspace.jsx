import { useId, useState } from 'react';
import { useDataRefresh } from '../../api/data-changes.js';
import { depreciationApi } from '../../api/depreciation.api.js';
import { DepreciationCapitalization } from './DepreciationCapitalization.jsx';
import { DepreciationPolicies } from './DepreciationPolicies.jsx';
import { DepreciationSchedules } from './DepreciationSchedules.jsx';
import { useDepreciationRead } from './depreciationState.js';

export function DepreciationWorkspace({ api = depreciationApi }) {
    const heading = useId();
    const [revision, setRevision] = useState(0);
    const resource = useDepreciationRead(api.overview, null, revision);
    const [latest, setLatest] = useState(null);
    const report = resource.data ?? latest;
    const refresh = next => {
        if (next) setLatest(next);
        setRevision(current => current + 1);
    };
    useDataRefresh(() => refresh(report));

    return <section className="asset-panel asset-operations-panel" aria-labelledby={heading}>
        <div className="asset-toolbar">
            <h2 id={heading}>Depreciation</h2>
            <button type="button" className="asset-button" onClick={() => refresh(report)} disabled={resource.loading}>Refresh</button>
        </div>
        {resource.loading && <p role="status">Loading depreciation records…</p>}
        {resource.error && <p className="asset-ops-error" role="alert">{resource.error}</p>}
        {report && <>
            {!report.postingEnabled && <p role="status">Posting is disabled pending Finance configuration.</p>}
            <DepreciationPolicies api={api} report={report} refresh={() => refresh(report)}/>
            <DepreciationCapitalization api={api} report={report} refresh={() => refresh(report)}/>
            <DepreciationSchedules api={api} report={report} refresh={() => refresh(report)}/>
        </>}
    </section>;
}
