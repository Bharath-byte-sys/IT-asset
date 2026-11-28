import { lazy, Suspense } from 'react';
import { PageStatus } from '../../components/PageStatus.jsx';

const RenewalsPage = lazy(() => import('./RenewalsPage.jsx').then(({ RenewalsPage }) => ({ default: RenewalsPage })));

export function RenewalsRoute({ workspace }) {
    return <Suspense fallback={<PageStatus inline kind="loading" title="Loading renewals"/>}>
        <RenewalsPage workspace={workspace}/>
    </Suspense>;
}
