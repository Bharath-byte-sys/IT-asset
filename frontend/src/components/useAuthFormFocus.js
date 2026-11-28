import { useLayoutEffect, useRef } from 'react';
export function useAuthFormFocus() {
    const pendingFocus = useRef(null);
    useLayoutEffect(() => {
        const target = pendingFocus.current;
        pendingFocus.current = null;
        target?.focus();
    });
    return pendingFocus;
}
