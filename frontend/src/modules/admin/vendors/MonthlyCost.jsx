import { monthlyCostState } from './vendorValues.js';

export function MonthlyCost({ vendor, showNote = false }) {
    const { text, note } = monthlyCostState(vendor);
    if (!note) return text;
    return <span className="vendor-cost-pending" title={note}>
        <span aria-hidden="true">{text}</span>
        <span className={showNote ? 'vendor-cost-note' : 'admin-sr-only'}>{note}</span>
    </span>;
}
