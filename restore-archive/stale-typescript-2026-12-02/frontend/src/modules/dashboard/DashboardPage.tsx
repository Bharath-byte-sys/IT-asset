import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, LayoutDashboard, LogOut, ShieldCheck } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { dashboardSlugs, getDashboard, type DashboardResponse } from '../../api/dashboard.api';
import { PageStatus } from '../../components/PageStatus';
import { useAuth } from '../auth/AuthContext';
import { InternalThemeToggle } from '../theme/InternalThemeToggle';
import type { Role } from '../../types/auth';
import '../../styles/dashboard.css';

const titles: Record<Role, string> = {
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

type DashboardState =
  | { status: 'loading' }
  | { status: 'error'; message: string; denied: boolean }
  | { status: 'ready'; dashboard: DashboardResponse };

export interface DashboardActions {
  signOut: () => Promise<void>;
  signingOut: boolean;
  logoutError: string;
}

interface DashboardPageProps {
  role: Role;
  renderDashboard?: (actions: DashboardActions) => ReactNode;
}

export function DashboardPage({ role, renderDashboard }: DashboardPageProps) {
  const { logout, clearSession, checkSession } = useAuth();
  const [state, setState] = useState<DashboardState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const signOutPending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void getDashboard(role, controller.signal).then(
      (dashboard) => {
        if (!controller.signal.aborted) setState({ status: 'ready', dashboard });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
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
      },
    );
    return () => controller.abort();
  }, [role, attempt, clearSession, checkSession]);

  async function signOut() {
    if (signOutPending.current) return;
    signOutPending.current = true;
    setSigningOut(true);
    setLogoutError('');
    try {
      await logout();
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : 'Could not sign out. Try again.');
    } finally {
      signOutPending.current = false;
      setSigningOut(false);
    }
  }

  if (state.status === 'ready' && renderDashboard) {
    return renderDashboard({ signOut, signingOut, logoutError });
  }

  const accessLabels = state.status === 'ready'
    ? state.dashboard.capabilities.flatMap(code => {
      const label = capabilityLabels.get(code);
      return label ? [{ code, label }] : [];
    }) : [];

  return (
    <div className="dashboard-page">
      <a href="#dashboard-main" className="dashboard-skip-link">Skip to content</a>
      <header className="dashboard-header">
        <div className="dashboard-header-inner">
          <div className="dashboard-brand"><ShieldCheck size={22} aria-hidden="true" /> IT Asset Management System</div>
          <div className="dashboard-header-actions">
            {state.status === 'ready' && (
              <nav aria-label="Main navigation">
                <NavLink to={'/dashboard/' + dashboardSlugs[role]}>
                  <LayoutDashboard size={17} aria-hidden="true" />
                  Dashboard
                </NavLink>
              </nav>
            )}
            <InternalThemeToggle />
            <button type="button" className="dashboard-secondary" onClick={signOut} disabled={signingOut} aria-busy={signingOut}>
              <LogOut size={17} aria-hidden="true" /> {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      </header>
      <main className="dashboard-content" id="dashboard-main" tabIndex={-1}>
        {logoutError && <p className="dashboard-error" role="alert">{logoutError}</p>}
        {state.status === 'loading' && (
          <PageStatus inline kind="loading" title="Loading your dashboard" description="Checking your dashboard access." />
        )}
        {state.status === 'error' && (
          <PageStatus inline kind={state.denied ? 'denied' : 'connection'}
            title={state.denied ? 'Access denied' : 'Unable to load your dashboard'}
            description={state.message} action={{ label: 'Try again', run: () => {
              setState({ status: 'loading' });
              setAttempt(current => current + 1);
            } }} />
        )}
        {state.status === 'ready' && (
          <>
            <section className="dashboard-intro" aria-labelledby="dashboard-title">
              <h1 id="dashboard-title">{titles[role]}</h1>
              <div className="dashboard-account">
                <strong>{state.dashboard.user.displayName}</strong>
                <span>{state.dashboard.user.email}</span>
              </div>
            </section>
            <section className="dashboard-card" aria-labelledby="access-heading">
              <h2 id="access-heading">Your access</h2>
              {accessLabels.length ? (
                <ul className="dashboard-capabilities">
                  {accessLabels.map(({ code, label }) => (
                    <li key={code}><Check size={17} aria-hidden="true" />{label}</li>
                  ))}
                </ul>
              ) : <p>No dashboard permissions are available for this account.</p>}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
