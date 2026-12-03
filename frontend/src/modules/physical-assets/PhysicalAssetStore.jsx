import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { createPhysicalAssetStore } from './physicalAssetService.js';

const PhysicalAssetContext = createContext(null);

// Loads /api/v1/physical-assets when a Physical Assets page first mounts. Pass enabled={false} where the signed-in
// role may not call the API (the business-user dashboard is a later milestone).
export function PhysicalAssetProvider({ children, enabled = true, api }) {
    const [store] = useState(() => createPhysicalAssetStore(api ? { api } : undefined));
    const [requested, setRequested] = useState(false);
    useEffect(() => {
        if (!enabled || !requested) return undefined;
        const controller = new AbortController();
        store.actions.load(controller.signal);
        return () => controller.abort();
    }, [store, enabled, requested]);
    const [value] = useState(() => ({ store, request: () => setRequested(true) }));
    return <PhysicalAssetContext.Provider value={value}>{children}</PhysicalAssetContext.Provider>;
}

export function usePhysicalAssets() {
    const { store, request } = useContext(PhysicalAssetContext);
    useEffect(request, [request]);
    return { data: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
}
