export function FeatureBadge({ label, icon: Icon, position }) {
    return (<li className={'feature-badge feature-badge--' + position}>
      <span className="feature-badge__icon"><Icon size={20} strokeWidth={1.7} aria-hidden="true"/></span>
      <span>{label}</span>
    </li>);
}
