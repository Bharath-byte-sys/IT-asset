import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Check, LayoutDashboard, LogOut, ShieldCheck } from 'lucide-react';
import { NavLink, useMatch } from 'react-router-dom';
import { ApiError } from "../../api/client.js";
import { dashboardSlugs, getDashboard } from "../../api/dashboard.api.js";
import { PageStatus } from "../../components/PageStatus.jsx";
import { useAuth } from "../auth/AuthContext.jsx";
import { DevelopmentPreviewNotice } from "../auth/DevelopmentPreviewNotice.jsx";
import { InternalThemeToggle } from "../theme/InternalThemeToggle.jsx";
import '../../styles/dashboard.css';

import { PhysicalAssetProvider } from '../physical-assets/PhysicalAssetStore.jsx';
import { physicalAssetsPath } from '../physical-assets/physicalAssetNavigation.js';

const PhysicalAssetWorkspace = lazy(() => import('../physical-assets/PhysicalAssetWorkspace.jsx')
    .then(module => ({ default: module.PhysicalAssetWorkspace })));

const BusinessUserDashboard = lazy(() => import('./BusinessUserDashboard.jsx')
    .then(({ BusinessUserDashboard }) => ({ default: BusinessUserDashboard })));
const titles = {
    admin: 'IT Admin Dashboard',
    it_manager: 'IT Manager Dashboard',
    business_user: 'Business User Dashboard',
};
const capabilityLabels = new Map([
    ['dashboard.admin.view', 'Open the IT Admin Dashboard'],
    ['dashboard.it_manager.view', 'Open the IT Manager Dashboard'],
    ['dashboard.business_user.view', 'Open the Business User Dashboard'],
    ['users.manage', 'Manage user accounts'],
    ['roles.manage', 'Manage roles'],
    ['settings.manage', 'Manage settings'],
    ['employees.view', 'View employee information'],
    ['requests.monitor', 'Monitor subscription approval requests'],
    ['subscriptions.view', 'View authorized subscriptions'],
    ['subscriptions.create', 'Create authorized subscriptions'],
    ['subscriptions.update', 'Update authorized subscriptions'],
    ['requests.submit', 'Submit subscription approval requests'],
    ['licenses.view', 'View authorized license allocations'],
    ['licenses.allocate', 'Allocate authorized licenses'],
    ['licenses.revoke', 'Revoke authorized license allocations'],
    ['reports.view', 'View operational reports'],
]);
export function DashboardPage({ role, renderDashboard, physicalAssetDashboard = false }) {
    const { session, logout, clearSession, checkSession } = useAuth();
    const homeMatch = useMatch('/dashboard/' + dashboardSlugs[role]);
    const staffHome = role !== 'business_user' && Boolean(homeMatch);
    const [state, setState] = useState({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const [signingOut, setSigningOut] = useState(false);
    const [logoutError, setLogoutError] = useState('');
    const signOutPending = useRef(false);
    useEffect(() => {
        const controller = new AbortController();
        void getDashboard(role, controller.signal).then((dashboard) => {
            if (!controller.signal.aborted)
                setState({ status: 'ready', dashboard });
        }, (error) => {
            if (controller.signal.aborted)
                return;
            if (error instanceof ApiError && error.status === 401) {
                clearSession('expired');
                return;
            }
            if (error instanceof ApiError && error.code === 'PASSWORD_CHANGE_REQUIRED') {
                checkSession();
                return;
            }
            const message = error instanceof Error ? error.message : 'The dashboard could not be loaded.';
            setState({ status: 'error', message, denied: error instanceof ApiError && error.status === 403 });
        });
        return () => controller.abort();
    }, [role, session, attempt, clearSession, checkSession, staffHome]);
    async function signOut() {
        if (signOutPending.current)
            return;
        signOutPending.current = true;
        setSigningOut(true);
        setLogoutError('');
        try {
            await logout();
        }
        catch (error) {
            setLogoutError(error instanceof Error ? error.message : 'Could not sign out. Try again.');
        }
        finally {
            signOutPending.current = false;
            setSigningOut(false);
        }
    }
    if (state.status === 'ready' && renderDashboard) {
        return renderDashboard({ signOut, signingOut, logoutError }, state.dashboard);
    }
    const accessLabels = state.status === 'ready'
        ? state.dashboard.capabilities.flatMap(code => {
            const label = capabilityLabels.get(code);
            return label ? [{ code, label }] : [];
        }) : [];
    return (<div className="dashboard-page">
      <a href="#dashboard-main" className="dashboard-skip-link">Skip to content</a>
      <header className="dashboard-header">
        <div className="dashboard-header-inner">
          <div className="dashboard-brand"><ShieldCheck size={22} aria-hidden="true"/> IT Asset Management System</div>
          <div className="dashboard-header-actions">
            {state.status === 'ready' && (<nav aria-label="Main navigation">
                <NavLink to={'/dashboard/' + dashboardSlugs[role]} end>
                  <LayoutDashboard size={17} aria-hidden="true"/>
                  Dashboard
                </NavLink>
                {role === 'business_user' && state.dashboard.organizationScopeConfigured === true &&
                  <NavLink to={'/dashboard/' + dashboardSlugs[role] + physicalAssetsPath}>Physical Assets</NavLink>}
              </nav>)}
            <InternalThemeToggle />
            <button type="button" className="dashboard-secondary" onClick={signOut} disabled={signingOut} aria-busy={signingOut}>
              <LogOut size={17} aria-hidden="true"/> {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      </header>
      <main className="dashboard-content" id="dashboard-main" tabIndex={-1}>
        <DevelopmentPreviewNotice />
        {logoutError && <p className="dashboard-error" role="alert">{logoutError}</p>}
        {state.status === 'loading' && (<PageStatus inline kind="loading" title="Loading your dashboard" description="Checking your dashboard access."/>)}
        {state.status === 'error' && (<PageStatus inline kind={state.denied ? 'denied' : 'connection'} title={state.denied ? 'Access denied' : 'Unable to load your dashboard'} description={state.message} action={{ label: 'Try again', run: () => {
                    setState({ status: 'loading' });
                    setAttempt(current => current + 1);
                } }}/>)}
        {state.status === 'ready' && physicalAssetDashboard && (state.dashboard.organizationScopeConfigured === true
            ? <Suspense fallback={<PageStatus inline kind="loading" title="Loading Asset Dashboard"/>}>
                <PhysicalAssetProvider enabled={false}><PhysicalAssetWorkspace page="dashboard" role="business_user"/></PhysicalAssetProvider>
              </Suspense>
            : <PageStatus inline kind="denied" title="Asset Dashboard unavailable"
                description="Your organization access needs to be configured."/>)}
        {state.status === 'ready' && !physicalAssetDashboard && (<>
            <section className="dashboard-intro" aria-labelledby="dashboard-title">
              <h1 id="dashboard-title">{titles[role]}</h1>
              <div className="dashboard-account">
                <strong>{state.dashboard.user.displayName}</strong>
                <span>{state.dashboard.user.email}</span>
              </div>
            </section>
            {role === 'business_user' && state.dashboard.organizationScopeConfigured === true &&
              <Suspense fallback={<PageStatus inline kind="loading" title="Loading your organization dashboard"/>}>
                <BusinessUserDashboard key={state.dashboard.user.id}/>
              </Suspense>
            }
            <section className="dashboard-card" aria-labelledby="access-heading">
              <h2 id="access-heading">Your access</h2>
              {role === 'business_user' && state.dashboard.organizationScopeConfigured !== true && (
                  <p>Organization access is not configured. Contact your IT administrator.</p>
              )}
              {accessLabels.length ? (<ul className="dashboard-capabilities">
                  {accessLabels.map(({ code, label }) => (<li key={code}><Check size={17} aria-hidden="true"/>{label}</li>))}
                </ul>) : <p>No dashboard permissions are available for this account.</p>}
            </section>
          </>)}
      </main>
    </div>);
}
