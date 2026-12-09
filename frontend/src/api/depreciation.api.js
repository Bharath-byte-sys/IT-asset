import { apiClient } from './client.js';

const base = '/physical-assets/depreciation';
const policy = id => base + '/policies/' + encodeURIComponent(id);
const schedule = id => base + '/schedules/' + encodeURIComponent(id);

async function read(path, signal) {
    return (await apiClient.get(path, { signal })).data;
}

async function change(method, url, data) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    return (await apiClient.request({ method, url, data, headers: { 'X-CSRF-Token': csrfToken } })).data;
}

function item(response) {
    if (!response?.item || typeof response.item !== 'object') throw new Error('The API did not return the depreciation record.');
    return response.item;
}

export const depreciationApi = {
    async overview(signal) {
        const data = await read(base, signal);
        if (!['policies', 'schedules', 'assets', 'categories'].every(key => Array.isArray(data?.[key]))) {
            throw new Error('The API returned an invalid depreciation overview.');
        }
        return data;
    },
    createPolicy: async body => item(await change('post', base + '/policies', body)),
    updatePolicy: async (id, body) => item(await change('put', policy(id), body)),
    approvePolicy: async (id, approvalReference) => item(await change('post', policy(id) + '/approve', { approvalReference })),
    retirePolicy: async id => item(await change('post', policy(id) + '/retire', {})),
    deletePolicy: id => change('delete', policy(id)),
    capitalizeAsset: async (id, body) => item(await change('post', base + '/assets/' + encodeURIComponent(id) + '/capitalize', body)),
    preview: async body => item(await change('post', base + '/preview', body)),
    createSchedule: async body => item(await change('post', base + '/schedules', body)),
    schedule: async (id, signal) => item(await read(schedule(id), signal)),
    async postPeriod(id, periodStart) {
        const response = await change('post', schedule(id) + '/post', { periodStart });
        return { item: item(response), alreadyPosted: response.alreadyPosted === true };
    },
};
