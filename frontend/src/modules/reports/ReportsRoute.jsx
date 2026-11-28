import { lazy, Suspense } from 'react';
import { PageStatus } from '../../components/PageStatus.jsx';

const ReportsPage = lazy(() => import('./ReportsPage.jsx').then(({ ReportsPage }) => ({ default: ReportsPage })));

export function ReportsRoute() {
    return <Suspense fallback={<PageStatus inline kind="loading" title="Loading reports"/>}>
        <ReportsPage/>
    </Suspense>;
}
