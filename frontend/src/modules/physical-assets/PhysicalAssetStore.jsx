import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { createPhysicalAssetStore } from './physicalAssetService.js';
import { useDataRefresh } from '../../api/data-changes.js';

const PhysicalAssetContext = createContext(null);

// Keep the store for the workspace so session-only forms survive navigation.
export function PhysicalAssetProvider({ children, enabled = true, api }) {
    const [store] = useState(() => createPhysicalAssetStore(api ? { api } : undefined));
    return <PhysicalAssetContext.Provider value={{ store, enabled }}>{children}</PhysicalAssetContext.Provider>;
}

// Pop-ups call this when they open, so the asset, employee and vendor lists they offer are always the latest saved ones.
export function useFreshAssetLists() {
    const context = useContext(PhysicalAssetContext);
    const store = context?.store;
    const enabled = context?.enabled;
    useEffect(() => {
        if (store && enabled) void store.actions.refresh?.();
    }, [store, enabled]);
}

export function usePhysicalAssets(refreshKey, canRead = true) {
    const { store, enabled } = useContext(PhysicalAssetContext);
    useEffect(() => {
        if (!enabled || !canRead) return undefined;
        const controller = new AbortController();
        store.actions.load(controller.signal);
        return () => controller.abort();
    }, [store, enabled, canRead, refreshKey]);
    useDataRefresh(() => {
        if (enabled && canRead) store.actions.load();
    });
    return { data: useSyncExternalStore(store.subscribe, store.getSnapshot), actions: store.actions };
}
