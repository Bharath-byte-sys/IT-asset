import { physicalAssetApi } from '../../api/physicalAsset.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { emptyAssetData, previewKinds } from './physicalAssetData.js';
import { assetPayload, mapAsset, mapLookups, mapRecords, masterPayload, procurementPayload } from './physicalAssetMapping.js';

const nextPreviewId = (items, kind) => {
    let sequence = items.length + 1;
    while (items.some(item => item.id === kind + '-' + sequence)) sequence += 1;
    return kind + '-' + sequence;
};

// Masters, assets, assignments, returns and procurement drafts are read from and written to /api/v1/physical-assets (MySQL). After each
// write the store reloads from the API, so the page always shows what the database holds.
export function createPhysicalAssetStore({ api = physicalAssetApi, vendors = vendorApi, initialData } = {}) {
    let data = initialData ?? emptyAssetData();
    const listeners = new Set();
    function publish(next) {
        data = next;
        listeners.forEach(listener => listener());
    }

    async function load(signal) {
        if (data.status !== 'ready') publish({ ...data, status: 'loading', error: '' });
        try {
            const [lookups, assets, records] = await Promise.all([api.lookups(signal), api.listAssets(signal), api.records(signal)]);
            if (signal?.aborted) return;
            publish({ ...data, ...mapLookups(lookups), assets: assets.map(mapAsset),
                records: { ...data.records, ...mapRecords(records) }, status: 'ready', error: '' });
        } catch (error) {
            if (signal?.aborted || error?.name === 'CanceledError') return;
            publish({ ...data, status: 'error', error: error.message || 'Could not load physical assets.' });
        }
    }

    async function afterWrite(result) {
        await load();
        return result;
    }

    const actions = {
        load,
        retry: () => load(),
        async saveMaster(group, record, id) {
            const payload = masterPayload(group, record);
            return afterWrite(id == null ? await api.createMaster(group, payload) : await api.updateMaster(group, id, payload));
        },
        async saveAsset(values, recordId) {
            const creating = recordId == null;
            const payload = assetPayload(values, { creating });
            return afterWrite(creating ? await api.createAsset(payload) : await api.updateAsset(recordId, payload));
        },
        assignAsset: async (recordId, payload) => afterWrite(await api.assignAsset(recordId, payload)),
        returnAsset: async (recordId, payload) => afterWrite(await api.returnAsset(recordId, payload)),
        saveProcurement: async values => afterWrite(await api.createProcurement(procurementPayload(values))),
        // New vendors go through the existing Vendor API; the reload brings them into the active vendor list.
        addVendor: async payload => afterWrite(await vendors.addVendor(payload)),
        assetHistory: async (recordId, signal) => (await api.getAsset(recordId, signal)).history,
        // Preview pages only: kept in this browser session and never applied to a persisted asset.
        saveRecord(kind, input) {
            if (!previewKinds.includes(kind)) throw new Error('This record is saved through the Physical Asset API.');
            const entries = data.records[kind] ?? [];
            const record = { ...input, id: input.id || nextPreviewId(entries, kind) };
            const next = entries.some(item => item.id === record.id)
                ? entries.map(item => item.id === record.id ? { ...item, ...record } : item) : [...entries, record];
            publish({ ...data, records: { ...data.records, [kind]: next } });
            return record;
        },
    };
    return {
        getSnapshot: () => data,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        actions,
    };
}
