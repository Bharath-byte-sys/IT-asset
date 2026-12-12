import { useEffect, useRef } from 'react';

const dataChangeKey = 'assetcentral.data-changed';
const readMethods = new Set(['get', 'head', 'options']);
// Sign-in and notification read receipts do not change business records.
const ignoredPaths = /^\/(auth|notifications)(\/|$)/u;
const settleDelay = 150;

// Tell other open tabs that a record was saved. The value carries no data; each page reads the API again.
export function announceDataChange({ method = 'get', url = '' } = {}) {
    if (readMethods.has(method.toLowerCase()) || ignoredPaths.test(url)) return;
    try {
        window.localStorage.setItem(dataChangeKey, window.crypto.randomUUID());
    } catch {
        // Without storage, other tabs read the API again when they are next shown.
    }
}

// Read the page's records again after a save in another tab, or when the user returns to this tab
// (which also covers saves by other users). The page that saves already reloads itself.
export function useDataRefresh(refresh) {
    const latest = useRef(refresh);
    useEffect(() => { latest.current = refresh; });
    useEffect(() => {
        let timer;
        // Several saves in a row cause one reload.
        function schedule() {
            clearTimeout(timer);
            timer = setTimeout(() => latest.current(), settleDelay);
        }
        function otherTab(event) {
            if (event.key === dataChangeKey) schedule();
        }
        function shown() {
            if (!document.hidden) schedule();
        }
        window.addEventListener('storage', otherTab);
        document.addEventListener('visibilitychange', shown);
        return () => {
            clearTimeout(timer);
            window.removeEventListener('storage', otherTab);
            document.removeEventListener('visibilitychange', shown);
        };
    }, []);
}
