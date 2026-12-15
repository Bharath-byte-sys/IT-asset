import { physicalAssetApi } from '../../api/physicalAsset.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { emptyAssetData, previewKinds } from './physicalAssetData.js';
import { assetPayload, mapAsset, mapLookups, mapRecords, masterPayload, procurementPayload, warrantyPayload } from './physicalAssetMapping.js';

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
    let loadVersion = 0;

    function publish(next) {
        data = next;
        listeners.forEach(listener => listener());
    }

    async function load(signal) {
        if (signal?.aborted) return;
        const version = ++loadVersion;
        publish({ ...data, status: 'loading', error: '' });
        try {
            const [lookups, assets, records] = await Promise.all([api.lookups(signal), api.listAssets(signal), api.records(signal)]);
            if (signal?.aborted || version !== loadVersion) return;
            publish({ ...data, ...mapLookups(lookups), assets: assets.map(mapAsset),
                records: { ...data.records, ...mapRecords(records) }, status: 'ready', error: '' });
        } catch (error) {
            if (signal?.aborted || version !== loadVersion || error?.name === 'CanceledError') return;
            publish({ ...data, status: 'error', error: error.message || 'Could not load physical assets.' });
        }
    }

    // Read everything again without the "loading" state, so an open page or pop-up keeps working while its lists update.
    async function refresh() {
        const version = ++loadVersion;
        try {
            const [lookups, assets, records] = await Promise.all([api.lookups(), api.listAssets(), api.records()]);
            if (version !== loadVersion) return;
            publish({ ...data, ...mapLookups(lookups), assets: assets.map(mapAsset),
                records: { ...data.records, ...mapRecords(records) }, status: 'ready', error: '' });
        } catch {
            // The list on screen stays as it was; the next load or refresh tries again.
        }
    }

    async function afterWrite(result) {
        await load();
        return result;
    }

    const actions = {
        load,
        refresh,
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
        async saveProcurement(values, draftId) {
            const payload = procurementPayload(values);
            return afterWrite(draftId == null ? await api.createProcurement(payload) : await api.updateProcurement(draftId, payload));
        },
        decideProcurement: async (draftId, action, payload) => afterWrite(await api.decideProcurement(draftId, action, payload)),
        clearanceApi: api.listClearances ? api : undefined,
        amcApi: api.listAmc ? api : undefined,
        listActiveAmc: api.listAmc ? async signal => (await api.listAmc(signal, 'active')).items : undefined,
        listAmcRenewalsDue: api.listAmc ? async signal => (await api.listAmc(signal, 'renewals-due')).items : undefined,
        listTransfers: api.listTransfers ? signal => api.listTransfers(signal) : undefined,
        listDisposals: api.listDisposals ? signal => api.listDisposals(signal) : undefined,
        saveVerification: async payload => afterWrite(await api.createVerification(payload)),
        async saveMaintenance(payload, id) {
            return afterWrite(id == null ? await api.createMaintenance(payload) : await api.updateMaintenance(id, payload));
        },
        async saveWarranty(record, id) {
            const asset = data.assets.find(item => item.id === record.assetId);
            if (!asset?.recordId) throw new Error('Select a registered asset.');
            const payload = warrantyPayload(record, asset.recordId);
            return afterWrite(id == null ? await api.createWarranty(payload) : await api.updateWarranty(id, payload));
        },
        warrantyDocuments: (id, signal) => api.warrantyDocuments(id, signal),
        uploadWarrantyDocument: (id, file) => api.uploadWarrantyDocument(id, file),
        downloadWarrantyDocument: (id, documentId) => api.downloadWarrantyDocument(id, documentId),
        procurementDocuments: api.procurementDocuments ? (id, signal) => api.procurementDocuments(id, signal) : undefined,
        uploadProcurementDocument: api.uploadProcurementDocument
            ? (id, file, type) => api.uploadProcurementDocument(id, file, type) : undefined,
        downloadProcurementDocument: (id, documentId) => api.downloadProcurementDocument(id, documentId),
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
