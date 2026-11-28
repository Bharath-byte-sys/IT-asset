import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import './admin-overview.css';

function UnavailableValue() {
    return <><span aria-hidden="true">—</span><span className="admin-sr-only">Data unavailable</span></>;
}

export function DashboardStatCard({ label, icon: Icon, followUp, value, description, to }) {
    return <div className="admin-overview__metric">
        <dt>
            <span className={'admin-overview__metric-icon' + (followUp ? ' admin-overview__metric-icon--follow-up' : '')}>
                <Icon size={18} strokeWidth={1.75} aria-hidden="true"/>
            </span>
            <span>{label}</span>
        </dt>
        <dd>{value ?? <UnavailableValue/>}</dd>
        {(description || to) && <dd className="admin-overview__metric-detail">
            <span>{description}</span>
            {to && <Link to={to} aria-label={'View ' + label}><ArrowRight size={16} aria-hidden="true"/></Link>}
        </dd>}
    </div>;
}
