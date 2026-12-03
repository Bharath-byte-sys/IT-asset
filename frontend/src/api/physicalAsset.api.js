import { apiClient } from './client.js';

const base = '/physical-assets';
const assetPath = id => base + '/' + encodeURIComponent(id);

async function read(path, signal) {
    const { data } = await apiClient.get(path, { signal });
    return data;
}

async function write(method, path, payload) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, { headers: { 'X-CSRF-Token': csrfToken } });
    return data;
}

function item(data, label) {
    if (!data?.item || typeof data.item !== 'object' || data.item.id == null) throw new Error('The API did not confirm the saved ' + label + '.');
    return data.item;
}

// Phase 2 M4-M5: asset masters, register, assignment and return, persisted in MySQL.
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
    assignAsset: (id, payload) => write('post', assetPath(id) + '/assignments', payload),
    returnAsset: (id, payload) => write('post', assetPath(id) + '/returns', payload),
};
