import { useId, useState } from 'react';
import { ChevronDown, PanelLeftClose, PanelLeftOpen, ShieldCheck } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { adminHome, adminNavigation, type AdminPageKey } from './admin-navigation';

interface AdminSidebarProps {
  activePage: AdminPageKey | undefined;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onNavigate?: () => void;
}

export function AdminSidebar({ activePage, collapsed = false, onToggleCollapse, onNavigate }: AdminSidebarProps) {
  const id = useId();
  const [openGroups, setOpenGroups] = useState<string[]>(['Subscriptions']);
  const [closedActiveGroup, setClosedActiveGroup] = useState<{ page: AdminPageKey; group: string } | null>(null);

  function toggleGroup(label: string, expanded: boolean, active: boolean) {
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

  return (
    <div className="admin-sidebar-inner">
      <Link className="admin-brand" to={adminHome} aria-label="IT Asset Management home" onClick={onNavigate}>
        <span className="admin-brand-mark"><ShieldCheck size={23} strokeWidth={1.8} aria-hidden="true" /></span>
        <span className="admin-brand-label"><strong>IT Asset Management</strong><small>Admin workspace</small></span>
      </Link>
      <nav className="admin-nav" id={id + '-links'} aria-label="Admin navigation">
        {adminNavigation.map(({ label, icon: Icon, pages }, index) => {
          const active = pages.some(page => page.key === activePage);
          const closedActive = closedActiveGroup?.page === activePage && closedActiveGroup?.group === label;
          const expanded = !collapsed && (openGroups.includes(label) || (active && !closedActive));
          if (pages.length === 1) {
            const [page] = pages;
            return (
              <NavLink
                key={label} to={page.segment ? adminHome + '/' + page.segment : adminHome} end
                className="admin-nav-item" title={collapsed ? page.label : undefined} onClick={onNavigate}
              >
                <Icon size={19} aria-hidden="true" />
                <span className="admin-nav-text">{page.label}</span>
              </NavLink>
            );
          }

          const groupId = id + '-' + index;
          return (
            <div key={label} className="admin-nav-group">
              <button type="button" className={'admin-nav-item' + (active ? ' admin-nav-item--group-active' : '')}
                title={collapsed ? label : undefined} aria-expanded={expanded} aria-controls={groupId}
                onClick={() => toggleGroup(label, expanded, active)}
              >
                <Icon size={19} aria-hidden="true" />
                <span className="admin-nav-text">{label}</span>
                <ChevronDown className="admin-nav-chevron" size={15} aria-hidden="true" />
              </button>
              <ul className="admin-nav-children" id={groupId} hidden={!expanded}>
                {pages.map(page => (
                  <li key={page.key}>
                    <NavLink to={adminHome + '/' + page.segment} end onClick={onNavigate}>{page.label}</NavLink>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>
      {onToggleCollapse && (
        <div className="admin-sidebar-footer">
          <button type="button" className="admin-nav-item admin-collapse" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-controls={id + '-links'} aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : undefined} onClick={onToggleCollapse}>
            {collapsed ? <PanelLeftOpen size={19} aria-hidden="true" /> : <PanelLeftClose size={19} aria-hidden="true" />}
            <span className="admin-nav-text">Collapse sidebar</span>
          </button>
        </div>
      )}
    </div>
  );
}
