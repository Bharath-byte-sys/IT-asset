import { apiClient } from './client.js';

const base = '/physical-assets';
const assetPath = id => base + '/' + encodeURIComponent(id);
const masterPath = group => base + '/masters/' + encodeURIComponent(group === 'specificationAttributes' ? 'specification-attributes' : group);
const clearanceBase = base + '/clearances';
const clearancePath = id => clearanceBase + '/' + encodeURIComponent(id);
const warrantyPath = id => base + '/warranties/' + encodeURIComponent(id);
const amcBase = base + '/amc';
const amcPath = id => amcBase + '/' + encodeURIComponent(id);
const warrantyDocumentPath = id => warrantyPath(id) + '/documents';
const procurementDocumentPath = id => base + '/procurements/' + encodeURIComponent(id) + '/documents';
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
    createMaster: async (group, payload) => item(await write('post', masterPath(group), payload), 'master record'),
    updateMaster: async (group, id, payload) =>
        item(await write('put', masterPath(group) + '/' + encodeURIComponent(id), payload), 'master record'),
    createAsset: async payload => item(await write('post', base, payload), 'asset'),
    updateAsset: async (id, payload) => item(await write('put', assetPath(id), payload), 'asset'),
    createProcurement: async payload => item(await write('post', base + '/procurements', payload), 'procurement draft'),
    updateProcurement: async (id, payload) =>
        item(await write('put', base + '/procurements/' + encodeURIComponent(id), payload), 'procurement draft'),
    decideProcurement: async (id, action, payload) =>
        item(await write('post', base + '/procurements/' + encodeURIComponent(id) + '/' + action, payload), 'procurement'),
    async listClearances(signal) {
        const data = await read(clearanceBase, signal);
        if (!Array.isArray(data?.items) || !data.actions) throw new Error('The API did not return the clearance list.');
        return data;
    },
    async clearanceEmployees(signal) {
        const data = await read(clearanceBase + '/employees', signal);
        if (!Array.isArray(data?.items)) throw new Error('The API did not return employees for clearance.');
        return data.items;
    },
    clearancePreview: (id, signal) => read(clearanceBase + '/employees/' + encodeURIComponent(id), signal),
    getClearance: async (id, signal) => item(await read(clearancePath(id), signal), 'clearance'),
    createClearance: async payload => item(await write('post', clearanceBase, payload), 'clearance'),
    updateClearance: async (id, payload) => item(await write('put', clearancePath(id), payload), 'clearance'),
    finalizeClearance: async id => item(await write('post', clearancePath(id) + '/finalize', {}), 'clearance'),
    cancelClearance: async (id, reason) => item(await write('post', clearancePath(id) + '/cancel', { reason }), 'clearance'),
    approveClearanceException: async (id, reason) =>
        item(await write('post', clearancePath(id) + '/exception', { reason }), 'clearance'),
    changeClearanceItem: async (id, itemId, action, reason) =>
        item(await write('post', clearancePath(id) + '/items/' + encodeURIComponent(itemId) + '/' + action, { reason }), 'clearance'),
    createVerification: async payload =>
        item(await write('post', base + '/verifications', payload), 'physical verification'),
    createMaintenance: async payload => item(await write('post', base + '/maintenance-requests', payload), 'maintenance request'),
    updateMaintenance: async (id, payload) =>
        item(await write('put', base + '/maintenance-requests/' + encodeURIComponent(id), payload), 'maintenance request'),
    createWarranty: async payload => item(await write('post', base + '/warranties', payload), 'warranty'),
    updateWarranty: async (id, payload) => item(await write('put', warrantyPath(id), payload), 'warranty'),
    async listAmc(signal, report) {
        const data = await read(amcBase + (report ? '?report=' + encodeURIComponent(report) : ''), signal);
        if (!Array.isArray(data?.items) || !data.actions) throw new Error('The API returned an invalid AMC list.');
        return data;
    },
    getAmc: async (id, signal) => item(await read(amcPath(id), signal), 'AMC contract'),
    createAmc: async payload => item(await write('post', amcBase, payload), 'AMC contract'),
    updateAmc: async (id, payload) => item(await write('put', amcPath(id), payload), 'AMC contract'),
    changeAmcStatus: async (id, payload) => item(await write('post', amcPath(id) + '/status', payload), 'AMC status'),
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
    procurementDocuments: (id, signal) => read(procurementDocumentPath(id), signal),
    async uploadProcurementDocument(id, file, documentType = 'invoice') {
        const mimeType = warrantyFileTypes[file.name.split('.').pop().toLowerCase()];
        if (!mimeType) throw new Error('Choose a PDF, PNG, JPEG, XLSX, or CSV file.');
        return item(await write('post', procurementDocumentPath(id), file, {
            'Content-Type': mimeType,
            'X-Document-Filename': encodeURIComponent(file.name),
            'X-Document-Type': documentType,
        }), 'procurement document');
    },
    async downloadProcurementDocument(id, documentId) {
        const { data } = await apiClient.get(procurementDocumentPath(id) + '/' + encodeURIComponent(documentId) + '/download',
            { responseType: 'blob' });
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
