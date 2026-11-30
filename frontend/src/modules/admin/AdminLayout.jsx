import { Suspense, useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Outlet, useLocation } from 'react-router-dom';
import { PageStatus } from '../../components/PageStatus.jsx';
import { DevelopmentPreviewNotice } from "../auth/DevelopmentPreviewNotice.jsx";
import { adminHome, adminNavigation, adminPages, organizationNavigation } from "./admin-navigation.js";
import { AdminHeader } from "./AdminHeader.jsx";
import { AdminSidebar } from "./AdminSidebar.jsx";
import './admin-layout.css';
export const adminLayout = {
    home: adminHome, navigation: adminNavigation, pages: adminPages,
    defaultOpenGroups: [organizationNavigation.label, 'Administration'],
    roleLabel: 'IT Admin', workspaceLabel: 'Admin workspace',
    navigationLabel: 'Admin navigation', drawerLabel: 'Admin sidebar',
};
export function AdminLayout({ account, layout = adminLayout, ...actions }) {
    const { home, pages, roleLabel, workspaceLabel, drawerLabel } = layout;
    const [collapsed, setCollapsed] = useState(false);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const drawerId = useId();
    const drawer = useRef(null);
    const drawerTrigger = useRef(null);
    const content = useRef(null);
    const { pathname } = useLocation();
    const previousPath = useRef(pathname);
    const current = pages.find(page => page.url === pathname.replace(/\/+$/, '').toLowerCase());
    function openNavigation() {
        if (!drawer.current || drawer.current.open)
            return;
        drawer.current.showModal();
        setDrawerOpen(true);
    }
    function dismissNavigation() {
        drawer.current?.close();
        drawerTrigger.current?.focus();
    }
    useEffect(() => {
        if (previousPath.current === pathname)
            return;
        previousPath.current = pathname;
        if (drawer.current?.open)
            drawer.current.close();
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
    return (<div className={'admin-shell' + (collapsed ? ' admin-shell--collapsed' : '')}>
      <a className="admin-skip-link" href="#admin-main">Skip to content</a>
      <aside className="admin-desktop-sidebar" aria-label="Sidebar">
        <AdminSidebar layout={layout} activePage={current?.key} collapsed={collapsed} onToggleCollapse={() => setCollapsed(value => !value)}/>
      </aside>
      <dialog id={drawerId} className="admin-drawer" ref={drawer} aria-label={drawerLabel} onClose={() => setDrawerOpen(false)} onCancel={event => {
            event.preventDefault();
            dismissNavigation();
        }} onClick={event => {
            if (event.target === event.currentTarget)
                dismissNavigation();
        }}>
        <div className="admin-drawer-content">
          <button type="button" className="admin-icon-button admin-close-drawer" aria-label="Close navigation" onClick={dismissNavigation}>
            <X size={21} aria-hidden="true"/>
          </button>
          <AdminSidebar layout={layout} activePage={current?.key} onNavigate={() => drawer.current?.close()}/>
        </div>
      </dialog>
      <div className="admin-workspace">
        <AdminHeader account={account} home={home} roleLabel={roleLabel} workspaceLabel={workspaceLabel}
          title={current?.key === 'overview' ? roleLabel + ' Dashboard' : current?.label}
          group={current && current.key !== 'overview' && current.group !== current.label ? current.group : undefined}
          showCurrentBreadcrumb={current?.showCurrentBreadcrumb} drawerId={drawerId} drawerOpen={drawerOpen}
          drawerTrigger={drawerTrigger} onOpenNavigation={openNavigation} {...actions}/>
        <main className="admin-content" id="admin-main" ref={content} tabIndex={-1}>
          <DevelopmentPreviewNotice />
          <Suspense fallback={<PageStatus inline kind="loading" title={'Loading ' + (current?.label?.toLowerCase() ?? 'page')}/>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>);
}
