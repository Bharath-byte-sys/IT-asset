import { useEffect, useId, useRef } from 'react';
import { ChevronDown, ChevronRight, LogOut, Menu } from 'lucide-react';
import { Link } from 'react-router-dom';
import { InternalThemeToggle } from "../theme/InternalThemeToggle.jsx";
import { NotificationBell } from '../notifications/NotificationBell.jsx';
export function AdminHeader({ account, home, roleLabel, workspaceLabel, title, group, showCurrentBreadcrumb,
    drawerId, drawerOpen, drawerTrigger, onOpenNavigation, signOut, signingOut, logoutError }) {
    const details = useRef(null);
    const summary = useRef(null);
    const accountDescriptionId = useId();
    const initials = account.displayName.trim().split(/\s+/).filter(Boolean)
        .slice(0, 2).map(part => Array.from(part)[0]?.toUpperCase()).join('') || 'IT';
    useEffect(() => {
        function dismissProfile(event) {
            const disclosure = details.current;
            if (disclosure?.open && event.target instanceof Node && !disclosure.contains(event.target)) {
                disclosure.open = false;
            }
        }
        document.addEventListener('pointerdown', dismissProfile);
        return () => document.removeEventListener('pointerdown', dismissProfile);
    }, []);
    return (<header className="admin-header">
      <div className="admin-header-inner">
        <div className="admin-header-heading">
          <button type="button" ref={drawerTrigger} className="admin-icon-button admin-mobile-menu" aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={drawerOpen} aria-controls={drawerId} onClick={onOpenNavigation}>
            <Menu size={22} aria-hidden="true"/>
          </button>
          <div className="admin-heading-text">
            {group && (<nav className="admin-breadcrumb" aria-label="Breadcrumb">
                <ol>
                  <li><Link to={home}>Dashboard</Link></li>
                  <li><ChevronRight size={13} aria-hidden="true"/><span>{group}</span></li>
                  <li className={showCurrentBreadcrumb ? undefined : 'admin-sr-only'} aria-current="page">
                    {showCurrentBreadcrumb && <ChevronRight size={13} aria-hidden="true"/>}{title}
                  </li>
                </ol>
              </nav>)}
            {title ? <h1 className="admin-heading-title">{title}</h1>
            : <span className="admin-heading-title">{workspaceLabel}</span>}
          </div>
        </div>
        <div className="admin-header-actions">
          <NotificationBell home={home}/>
          <InternalThemeToggle />
          <details className="admin-profile" ref={details} onBlur={event => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
                event.currentTarget.open = false;
            }
        }} onKeyDown={event => {
            if (event.key === 'Escape' && event.currentTarget.open) {
                event.preventDefault();
                event.currentTarget.open = false;
                summary.current?.focus();
            }
        }}>
            <summary className="admin-profile-trigger" ref={summary} aria-label="Account menu" aria-describedby={accountDescriptionId}>
              <span className="admin-avatar" aria-hidden="true">{initials}</span>
              <span className="admin-profile-label" title={account.displayName} aria-hidden="true">
                <strong>{account.displayName}</strong><span className="admin-role-badge">{roleLabel}</span>
              </span>
              <span className="admin-sr-only" id={accountDescriptionId}>{account.displayName}, {roleLabel}</span>
              <ChevronDown size={15} aria-hidden="true"/>
            </summary>
            <div className="admin-profile-panel">
              <div className="admin-profile-details">
                <strong>{account.displayName}</strong>
                <span>{account.email}</span>
                <span className="admin-role-badge">{roleLabel}</span>
              </div>
              {logoutError && <p className="admin-logout-error" role="alert">{logoutError}</p>}
              <button type="button" className="admin-sign-out" onClick={signOut} disabled={signingOut}>
                <LogOut size={17} aria-hidden="true"/>{signingOut ? 'Signing out…' : 'Sign out'}
              </button>
              {signingOut && <p className="admin-sr-only" role="status">Signing out…</p>}
            </div>
          </details>
        </div>
      </div>
    </header>);
}
