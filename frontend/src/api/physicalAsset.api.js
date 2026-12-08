import { apiClient } from './client.js';

const base = '/physical-assets';
const assetPath = id => base + '/' + encodeURIComponent(id);
const warrantyPath = id => base + '/warranties/' + encodeURIComponent(id);
const warrantyDocumentPath = id => warrantyPath(id) + '/documents';
const warrantyFileTypes = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv',
};

async function read(path, signal) {
    const { data } = await apiClient.get(path, { signal });
    return data;
}

async function write(method, path, payload, headers = {}) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, { headers: { ...headers, 'X-CSRF-Token': csrfToken } });
    return data;
}

function item(data, label) {
    if (!data?.item || typeof data.item !== 'object' || data.item.id == null) throw new Error('The API did not confirm the saved ' + label + '.');
    return data.item;
}

// Phase 2 M4-M5: asset masters, register, assignment, return and procurement drafts, persisted in MySQL.
export const physicalAssetApi = {
    async lookups(signal) {
        const data = await read(base + '/lookups', signal);
        if (!data?.masters || !Array.isArray(data.employees) || !Array.isArray(data.organization)) {
            throw new Error('The API returned invalid asset lookups.');
        }
        return data;
    },
    async listAssets(signal) {
        const data = await read(base, signal);
        if (!Array.isArray(data?.items)) throw new Error('The API returned an invalid asset list.');
        return data.items;
    },
    async records(signal) {
        const data = await read(base + '/records', signal);
        if (!Array.isArray(data?.assignments) || !Array.isArray(data.returns)) throw new Error('The API returned invalid asset history.');
        if (!Array.isArray(data.warranties)) throw new Error('The API did not return the warranty list.');
        return data;
    },
    async getAsset(id, signal) {
        return item(await read(assetPath(id), signal), 'asset');
    },
    createMaster: async (group, payload) => item(await write('post', base + '/masters/' + encodeURIComponent(group), payload), 'master record'),
    updateMaster: async (group, id, payload) =>
        item(await write('put', base + '/masters/' + encodeURIComponent(group) + '/' + encodeURIComponent(id), payload), 'master record'),
    createAsset: async payload => item(await write('post', base, payload), 'asset'),
    updateAsset: async (id, payload) => item(await write('put', assetPath(id), payload), 'asset'),
    createProcurement: async payload => item(await write('post', base + '/procurements', payload), 'procurement draft'),
    updateProcurement: async (id, payload) =>
        item(await write('put', base + '/procurements/' + encodeURIComponent(id), payload), 'procurement draft'),
    createWarranty: async payload => item(await write('post', base + '/warranties', payload), 'warranty'),
    updateWarranty: async (id, payload) => item(await write('put', warrantyPath(id), payload), 'warranty'),
    warrantyDocuments: (id, signal) => read(warrantyDocumentPath(id), signal),
    async uploadWarrantyDocument(id, file) {
        const extension = file.name.split('.').pop().toLowerCase();
        const mimeType = warrantyFileTypes[extension];
        if (!mimeType) throw new Error('Choose a PDF, PNG, JPEG, XLSX, or CSV file.');
        return item(await write('post', warrantyDocumentPath(id), file, {
            'Content-Type': mimeType,
            'X-Document-Filename': encodeURIComponent(file.name),
        }), 'warranty document');
    },
    async downloadWarrantyDocument(id, documentId) {
        const path = warrantyDocumentPath(id) + '/' + encodeURIComponent(documentId) + '/download';
        const { data } = await apiClient.get(path, { responseType: 'blob' });
        return data;
    },
    assignAsset: (id, payload) => write('post', assetPath(id) + '/assignments', payload),
    returnAsset: (id, payload) => write('post', assetPath(id) + '/returns', payload),
    // Transfer and disposal approval workflow (Phase 2 PRD §5.8, §5.15). Decisions need a configured approver.
    approvalOverview: signal => read(base + '/approval-overview', signal),
    approvalSettings: signal => read(base + '/approval-settings', signal),
    saveApprovalSettings: payload => write('put', base + '/approval-settings', payload),
    async listTransfers(signal) {
        const data = await read(base + '/transfers', signal);
        if (!Array.isArray(data?.items)) throw new Error('The API returned an invalid transfer list.');
        return data.items;
    },
    createTransfer: async payload => item(await write('post', base + '/transfers', payload), 'transfer request'),
    transferAction: async (id, action, payload = {}) =>
        item(await write('post', base + '/transfers/' + encodeURIComponent(id) + '/' + action, payload), 'transfer request'),
    async listDisposals(signal) {
        const data = await read(base + '/disposals', signal);
        if (!Array.isArray(data?.items)) throw new Error('The API returned an invalid disposal list.');
        return data.items;
    },
    createDisposal: async payload => item(await write('post', base + '/disposals', payload), 'disposal request'),
    disposalAction: async (id, action, payload = {}) =>
        item(await write('post', base + '/disposals/' + encodeURIComponent(id) + '/' + action, payload), 'disposal request'),
};
