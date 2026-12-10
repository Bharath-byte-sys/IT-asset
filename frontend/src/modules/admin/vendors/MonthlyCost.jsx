import { monthlyCostState } from './vendorValues.js';

function CostState({ state: { text, note, badge, reasons, reasonsLabel = 'Why no monthly cost' }, showNote }) {
    if (!note && !badge) return text;
    if (showNote && reasons?.length > 1) {
        return <span className="vendor-cost-pending">
            <span>{text}</span>
            {badge && <span className="vendor-cost-badge">{badge}</span>}
            {badge && note && <span className="vendor-cost-note">{note}</span>}
            <ul className="vendor-cost-reasons" aria-label={reasonsLabel}>
                {reasons.map(reason => <li key={reason}>{reason}</li>)}
            </ul>
        </span>;
    }
    return <span className="vendor-cost-pending" title={note || undefined}>
        <span>{text}</span>
        {badge && <span className="vendor-cost-badge">{badge}</span>}
        {note && <span className={showNote ? 'vendor-cost-note' : 'admin-sr-only'}>{note}</span>}
    </span>;
}

export function MonthlyCost({ vendor, showNote = false }) {
    const state = monthlyCostState(vendor);
    if (!state.costGroups) return <CostState state={state} showNote={showNote}/>;
    return <span className="vendor-cost-groups">
        {state.costGroups.map(group => <span className="vendor-cost-group" key={group.key ?? group.badge}>
            <CostState state={group} showNote={showNote}/>
        </span>)}
    </span>;
}
