import { lazy, Suspense } from 'react';

const AuditLogsPage = lazy(() => import('./AuditLogsPage.jsx').then(module => ({ default: module.AuditLogsPage })));

export function AuditLogsRoute() {
    return <Suspense fallback={<p role="status">Loading audit logs…</p>}><AuditLogsPage/></Suspense>;
}
