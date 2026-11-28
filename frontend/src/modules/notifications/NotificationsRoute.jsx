import { lazy, Suspense } from 'react';

const NotificationsPage = lazy(() => import('./NotificationsPage.jsx')
    .then(module => ({ default: module.NotificationsPage })));

export function NotificationsRoute({ home }) {
    return <Suspense fallback={<p role="status">Loading notifications…</p>}>
        <NotificationsPage home={home}/>
    </Suspense>;
}
