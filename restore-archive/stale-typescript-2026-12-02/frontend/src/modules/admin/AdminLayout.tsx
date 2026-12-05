import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Outlet, useLocation } from 'react-router-dom';
import type { AuthUser } from '../../types/auth';
import type { DashboardActions } from '../dashboard/DashboardPage';
import { adminPages } from './admin-navigation';
import { AdminHeader } from './AdminHeader';
import { AdminSidebar } from './AdminSidebar';
import './admin-layout.css';

interface AdminLayoutProps extends DashboardActions {
  account: AuthUser;
}

export function AdminLayout({ account, ...actions }: AdminLayoutProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerId = useId();
  const drawer = useRef<HTMLDialogElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  const current = adminPages.find(page => page.url === pathname.replace(/\/+$/, '').toLowerCase());

  function openNavigation() {
    if (!drawer.current || drawer.current.open) return;
    drawer.current.showModal();
    setDrawerOpen(true);
  }

  function dismissNavigation() {
    drawer.current?.close();
    drawerTrigger.current?.focus();
  }

  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    if (drawer.current?.open) drawer.current.close();
    content.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    const desktop = window.matchMedia?.('(min-width: 900px)');
    const closeDrawer = () => {
      if (desktop?.matches && drawer.current?.open) {
        drawer.current.close();
        content.current?.focus({ preventScroll: true });
      }
    };
    desktop?.addEventListener('change', closeDrawer);
    return () => desktop?.removeEventListener('change', closeDrawer);
  }, []);

  return (
    <div className={'admin-shell' + (collapsed ? ' admin-shell--collapsed' : '')}>
      <a className="admin-skip-link" href="#admin-main">Skip to content</a>
      <aside className="admin-desktop-sidebar" aria-label="Sidebar">
        <AdminSidebar activePage={current?.key} collapsed={collapsed} onToggleCollapse={() => setCollapsed(value => !value)} />
      </aside>
      <dialog
        id={drawerId}
        className="admin-drawer"
        ref={drawer}
        aria-label="Admin sidebar"
        onClose={() => setDrawerOpen(false)}
        onCancel={event => {
          event.preventDefault();
          dismissNavigation();
        }}
        onClick={event => {
          if (event.target === event.currentTarget) dismissNavigation();
        }}
      >
        <div className="admin-drawer-content">
          <button type="button" className="admin-icon-button admin-close-drawer" aria-label="Close navigation"
            onClick={dismissNavigation}>
            <X size={21} aria-hidden="true" />
          </button>
          <AdminSidebar activePage={current?.key} onNavigate={() => drawer.current?.close()} />
        </div>
      </dialog>
      <div className="admin-workspace">
        <AdminHeader
          account={account}
          title={current?.key === 'overview' ? 'IT Admin Dashboard' : current?.label}
          group={current && current.key !== 'overview' && current.group !== current.label ? current.group : undefined}
          drawerId={drawerId}
          drawerOpen={drawerOpen}
          drawerTrigger={drawerTrigger}
          onOpenNavigation={openNavigation}
          {...actions}
        />
        <main className="admin-content" id="admin-main" ref={content} tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
