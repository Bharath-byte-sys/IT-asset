import { lazy, Suspense } from 'react';

const ApprovalsPage = lazy(() => import('./ApprovalRequestsPage.jsx').then(module => ({ default: module.ApprovalRequestsPage })));

export function ApprovalsRoute({ workspace }) {
    return <Suspense fallback={<p role="status">Loading approval requests…</p>}>
        <ApprovalsPage workspace={workspace}/>
    </Suspense>;
}
