import { useId, useState } from 'react';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
export function AdminSidebar({ layout, activePage, collapsed = false, onToggleCollapse, onNavigate }) {
    const { home, navigation, workspaceLabel, navigationLabel } = layout;
    const id = useId();
    const collapseLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    const [openGroups, setOpenGroups] = useState(layout.defaultOpenGroups ?? ['Subscriptions']);
    const [closedActiveGroup, setClosedActiveGroup] = useState(null);
    function toggleGroup(label, expanded, active) {
        if (collapsed) {
            onToggleCollapse?.();
            setClosedActiveGroup(previous => previous?.group === label ? null : previous);
            setOpenGroups(previous => previous.includes(label) ? previous : [...previous, label]);
            return;
        }
        setOpenGroups(previous => expanded ? previous.filter(item => item !== label) : [...previous, label]);
        if (active && activePage) {
            setClosedActiveGroup(expanded ? { page: activePage, group: label } : null);
        }
    }
    return (<div className="admin-sidebar-inner">
      <div className="admin-sidebar-header">
        {onToggleCollapse ? <button type="button" className="admin-brand"
            aria-label={collapseLabel} title={collapseLabel} aria-controls={id + '-links'}
            aria-expanded={!collapsed} onClick={onToggleCollapse}>
          <span className="admin-brand-mark"><ShieldCheck size={23} strokeWidth={1.8} aria-hidden="true"/></span>
          <span className="admin-brand-label"><strong>IT Asset Management</strong><small>{workspaceLabel}</small></span>
        </button> : <Link className="admin-brand" to={home} aria-label="IT Asset Management home" onClick={onNavigate}>
          <span className="admin-brand-mark"><ShieldCheck size={23} strokeWidth={1.8} aria-hidden="true"/></span>
          <span className="admin-brand-label"><strong>IT Asset Management</strong><small>{workspaceLabel}</small></span>
        </Link>}
      </div>
      <nav className="admin-nav" id={id + '-links'} aria-label={navigationLabel}>
        {navigation.map(({ label, icon: Icon, pages }, index) => {
            const active = pages.some(page => page.key === activePage);
            const closedActive = closedActiveGroup?.page === activePage && closedActiveGroup?.group === label;
            const expanded = !collapsed && (openGroups.includes(label) || (active && !closedActive));
            if (pages.length === 1) {
                const [page] = pages;
                return (<NavLink key={label} to={page.segment ? home + '/' + page.segment : home} end className="admin-nav-item" title={collapsed ? page.label : undefined} onClick={onNavigate}>
                <Icon size={19} aria-hidden="true"/>
                <span className="admin-nav-text">{page.label}</span>
              </NavLink>);
            }
            const groupId = id + '-' + index;
            return (<div key={label} className="admin-nav-group">
              <button type="button" className={'admin-nav-item' + (active ? ' admin-nav-item--group-active' : '')} title={collapsed ? label : undefined} aria-expanded={expanded} aria-controls={groupId} onClick={() => toggleGroup(label, expanded, active)}>
                <Icon size={19} aria-hidden="true"/>
                <span className="admin-nav-text">{label}</span>
                <ChevronDown className="admin-nav-chevron" size={15} aria-hidden="true"/>
              </button>
              <ul className="admin-nav-children" id={groupId} hidden={!expanded}>
                {pages.map(({ key, segment, label: pageLabel, icon: PageIcon }) => (<li key={key}>
                    <NavLink to={home + '/' + segment} end onClick={onNavigate}>
                      {PageIcon && <PageIcon size={16} aria-hidden="true"/>}
                      {pageLabel}
                    </NavLink>
                  </li>))}
              </ul>
            </div>);
        })}
      </nav>
    </div>);
}
