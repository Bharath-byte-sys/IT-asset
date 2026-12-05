import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { dashboardSlugs } from '../api/dashboard.api';
import { PageStatus } from '../components/PageStatus';
import { useAuth } from '../modules/auth/AuthContext';
import { ChangePasswordPage } from '../modules/auth/ChangePasswordPage';
import { LoginPage } from '../modules/auth/LoginPage';
import { DashboardPage } from '../modules/dashboard/DashboardPage';
import { InternalThemeProvider } from '../modules/theme/InternalTheme';
import { InternalThemeToggle } from '../modules/theme/InternalThemeToggle';
import type { Role } from '../types/auth';

const AdminWorkspace = lazy(() => import('../modules/admin/AdminWorkspace')
  .then(({ AdminWorkspace }) => ({ default: AdminWorkspace })));
const adminHome = '/dashboard/' + dashboardSlugs.admin;
const roles: Role[] = ['it_manager', 'business_user'];

export function AppRoutes() {
  const auth = useAuth();
  if (auth.status === 'checking') {
    return <PageStatus kind="loading" title="Checking your session" description="Confirming your access." />;
  }
  if (auth.status === 'error') {
    return (
      <PageStatus kind={auth.accessDenied ? 'denied' : 'connection'}
        title={auth.accessDenied ? 'Session check denied' : 'Unable to check your session'}
        description={auth.message} action={{ label: 'Try again', run: auth.checkSession }} />
    );
  }

  const { session } = auth;
  const destination = !session ? '/login'
    : session.passwordChangeRequired ? '/change-password' : '/dashboard/' + dashboardSlugs[session.user.role];
  const notice = auth.passwordChanged ? { passwordChanged: true } : auth.sessionExpired ? { sessionExpired: true } : undefined;
  const home = <Navigate to={destination} replace state={notice} />;

  const notFound = (
    <PageStatus kind="not-found" title="Page not found"
      description="Check the address or return to your workspace."
      action={{ label: session ? 'Back to dashboard' : 'Go to sign in', to: destination }} />
  );

  const routes = (
    <Routes>
      <Route path="/" element={home} />
      <Route path="/dashboard" element={home} />
      <Route path="/login" element={session ? home : <LoginPage />} />
      <Route path="/change-password" element={session?.passwordChangeRequired ? <ChangePasswordPage /> : home} />
      <Route path={adminHome + '/*'} element={session?.user.role === 'admin' && !session.passwordChangeRequired
        ? (
          <DashboardPage role="admin" renderDashboard={actions => (
            <Suspense fallback={<PageStatus kind="loading" title="Loading admin workspace" description="Opening the dashboard." />}>
              <AdminWorkspace account={session.user} {...actions} />
            </Suspense>
          )} />
        )
        : home} />
      {roles.map((role) => (
        <Route
          key={role}
          path={'/dashboard/' + dashboardSlugs[role]}
          element={session?.user.role === role && !session.passwordChangeRequired
            ? <DashboardPage key={role} role={role} />
            : home}
        />
      ))}
      <Route path="*" element={session?.passwordChangeRequired ? home : session ? (
        <div className="dashboard-fallback">
          <header className="dashboard-header">
            <div className="dashboard-header-inner"><InternalThemeToggle /></div>
          </header>
          {notFound}
        </div>
      ) : notFound} />
    </Routes>
  );

  return session && !session.passwordChangeRequired
    ? <InternalThemeProvider>{routes}</InternalThemeProvider>
    : routes;
}
