import './sample-badge.css';

// Fictional Phase 1 SAMPLE records: always labelled, never official expenditure.
export function SampleBadge() {
    return <span className="sample-badge" title="Fictional sample data — not company expenditure">SAMPLE</span>;
}

export function SampleNotice({ label }) {
    return <p className="sample-notice" role="note"><SampleBadge/> {label ?? 'Fictional sample data — not company expenditure.'}
        {' '}Excluded from official totals, reports and approvals.</p>;
}
