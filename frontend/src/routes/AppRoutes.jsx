import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useMatch } from 'react-router-dom';
import { dashboardSlugs } from "../api/dashboard.api.js";
import { PageStatus } from "../components/PageStatus.jsx";
import { useAuth } from "../modules/auth/AuthContext.jsx";
import { ChangePasswordPage } from "../modules/auth/ChangePasswordPage.jsx";
import { LoginPage } from "../modules/auth/LoginPage.jsx";
import { ResetPasswordPage } from "../modules/auth/ResetPasswordPage.jsx";
import { DashboardPage } from "../modules/dashboard/DashboardPage.jsx";
import { InternalThemeToggle } from "../modules/theme/InternalThemeToggle.jsx";
import { physicalAssetsPath } from '../modules/physical-assets/physicalAssetNavigation.js';

const AdminWorkspace = lazy(() => import("../modules/admin/AdminWorkspace.jsx")
    .then(({ AdminWorkspace }) => ({ default: AdminWorkspace })));
const adminHome = '/dashboard/' + dashboardSlugs.admin;
const ManagerWorkspace = lazy(() => import("../modules/manager/ManagerWorkspace.jsx")
    .then(({ ManagerWorkspace }) => ({ default: ManagerWorkspace })));
const managerHome = '/dashboard/' + dashboardSlugs.it_manager;
const businessUserHome = '/dashboard/' + dashboardSlugs.business_user;
export function AppRoutes() {
    const auth = useAuth();
    const resetRoute = useMatch('/reset-password');
    if (resetRoute)
        return <ResetPasswordPage />;
    if (auth.status === 'checking') {
        return <PageStatus kind="loading" title="Checking your session" description="Confirming your access."/>;
    }
    if (auth.status === 'error') {
        return (<PageStatus kind={auth.accessDenied ? 'denied' : 'connection'} title={auth.accessDenied ? 'Session check denied' : 'Unable to check your session'} description={auth.message} action={{ label: 'Try again', run: auth.checkSession }}/>);
    }
    const { session } = auth;
    const workspaceKey = session && session.user.role + ':' + session.user.id;
    const destination = !session ? '/login'
        : session.passwordChangeRequired ? '/change-password' : '/dashboard/' + dashboardSlugs[session.user.role];
    const notice = auth.passwordChanged ? { passwordChanged: true } : auth.sessionExpired ? { sessionExpired: true } : undefined;
    const home = <Navigate to={destination} replace state={notice}/>;
    const notFound = (<PageStatus kind="not-found" title="Page not found" description="Check the address or return to your workspace." action={{ label: session ? 'Back to dashboard' : 'Go to sign in', to: destination }}/>);
    return (<Routes>
      <Route path="/" element={home}/>
      <Route path="/dashboard" element={home}/>
      <Route path="/login" element={session ? home : <LoginPage />}/>
      <Route path="/change-password" element={session?.passwordChangeRequired ? <ChangePasswordPage /> : home}/>
      <Route path={adminHome + '/*'} element={session?.user.role === 'admin' && !session.passwordChangeRequired
            ? (<DashboardPage key={workspaceKey} role="admin" renderDashboard={(actions, dashboard) => (<Suspense fallback={<PageStatus kind="loading" title="Loading admin workspace" description="Opening the dashboard."/>}>
              <AdminWorkspace account={session.user} capabilities={dashboard.capabilities} {...actions}/>
            </Suspense>)}/>)
            : home}/>
      <Route path={managerHome + '/*'} element={session?.user.role === 'it_manager' && !session.passwordChangeRequired
            ? (<DashboardPage key={workspaceKey} role="it_manager" renderDashboard={(actions, dashboard) => (<Suspense fallback={<PageStatus kind="loading" title="Loading manager workspace" description="Opening the dashboard."/>}>
              <ManagerWorkspace account={session.user} capabilities={dashboard.capabilities} {...actions}/>
            </Suspense>)}/>)
            : home}/>
      <Route path={businessUserHome + physicalAssetsPath} element={session?.user.role === 'business_user' && !session.passwordChangeRequired
            ? <DashboardPage key={workspaceKey} role="business_user" physicalAssetDashboard/>
            : home}/>
      <Route path={businessUserHome} element={session?.user.role === 'business_user' && !session.passwordChangeRequired
            ? <DashboardPage key={workspaceKey} role="business_user"/>
            : home}/>
      <Route path="*" element={session?.passwordChangeRequired ? home : session ? (<div className="dashboard-fallback">
          <header className="dashboard-header">
            <div className="dashboard-header-inner"><InternalThemeToggle /></div>
          </header>
          {notFound}
        </div>) : notFound}/>
    </Routes>);
}
