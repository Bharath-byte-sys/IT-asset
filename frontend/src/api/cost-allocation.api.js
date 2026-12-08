import { ApiError, apiClient } from './client.js';

const path = '/cost-allocation';
const subscriptionPath = id => path + '/subscriptions/' + encodeURIComponent(id);

async function catalog(signal) {
    const { data } = await apiClient.get(path + '/catalog', { signal });
    if (!Array.isArray(data?.subscriptions) || !Array.isArray(data.departments)
        || typeof data.actions?.configure !== 'boolean') {
        throw new Error('The API did not return a valid cost allocation catalog.');
    }
    return data;
}

async function rules(id, signal) {
    const { data } = await apiClient.get(subscriptionPath(id) + '/rules', { signal });
    if (!Array.isArray(data?.items) || !data.items.every(item => Array.isArray(item.targets))) {
        throw new Error('The API did not return saved allocation rules.');
    }
    return data.items;
}

async function write(path, body) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    return (await apiClient.post(path, body, { headers: { 'X-CSRF-Token': csrfToken } })).data;
}

async function saveRule(id, draft) {
    const data = await write(subscriptionPath(id) + '/rules', draft);
    const saved = data?.item;
    if (saved?.id == null || saved.method !== draft.method || saved.effectiveFrom !== draft.effectiveFrom
        || saved.effectiveTo !== draft.effectiveTo) {
        throw new ApiError('The API did not confirm the saved rule. Reload the rules before retrying.',
            undefined, 'COST_ALLOCATION_SAVE_UNCONFIRMED');
    }
    return saved;
}

async function preview(id, month, signal) {
    const { data } = await apiClient.get(subscriptionPath(id) + '/preview',
        { signal, params: { month, recognitionMethod: 'calendar_days' } });
    if (String(data?.subscriptionId) !== String(id) || data.month !== month
        || ![data.lines, data.totals, data.issues].every(Array.isArray)) {
        throw new Error('The API did not return the requested monthly allocation preview.');
    }
    return data;
}

function matchesLedger(data, id, month, statuses) {
    return String(data?.subscriptionId) === String(id) && data.month === month
        && statuses.includes(data.status) && Array.isArray(data.items);
}

async function ledger(id, month, signal) {
    const { data } = await apiClient.get(subscriptionPath(id) + '/ledger', { signal, params: { month } });
    if (!matchesLedger(data, id, month, ['unposted', 'posted', 'closed'])) {
        throw new Error('The API did not return the requested ledger status.');
    }
    if (data.sample != null && (data.sample.dataClass !== 'sample' || data.sample.month !== month
        || !['unposted', 'posted', 'closed'].includes(data.sample.status) || !Array.isArray(data.sample.items)
        || !Array.isArray(data.sample.months))) {
        throw new Error('The API did not return the requested SAMPLE ledger.');
    }
    const samplePreview = data.samplePreview;
    if (samplePreview != null && (samplePreview.dataClass !== 'sample' || samplePreview.month !== month
        || !Array.isArray(samplePreview.items) || typeof samplePreview.canPost !== 'boolean')) {
        throw new Error('The API did not return the requested SAMPLE allocation preview.');
    }
    return data;
}

async function postSampleMonth(id, month) {
    const data = await write(subscriptionPath(id) + '/ledger/sample-post', { month });
    if (data?.dataClass !== 'sample' || !matchesLedger(data, id, month, ['posted'])) {
        throw new ApiError('The API did not confirm the SAMPLE posting. Check the SAMPLE ledger before retrying.',
            undefined, 'COST_ALLOCATION_SAVE_UNCONFIRMED');
    }
    return data;
}

async function writeLedger(id, month, action, expectedStatus) {
    const data = await write(subscriptionPath(id) + '/ledger/' + action, { month });
    if (!matchesLedger(data, id, month, [expectedStatus])) {
        throw new ApiError('The API did not confirm the month change. Check the ledger before retrying.',
            undefined, 'COST_ALLOCATION_SAVE_UNCONFIRMED');
    }
    return data;
}

async function overview(month, signal) {
    const { data } = await apiClient.get(path + '/overview', { signal, params: { month } });
    if (data?.month !== month || !Array.isArray(data.rules) || !Array.isArray(data.items)
        || !data.totals || !['estimatedMonthly', 'posted', 'unallocated'].every(key => Array.isArray(data.totals[key]))) {
        throw new Error('The API did not return the requested cost allocation overview.');
    }
    return data;
}

export const costAllocationApi = {
    catalog, overview, rules, saveRule, preview, ledger, postSampleMonth,
    postMonth: (id, month) => writeLedger(id, month, 'post', 'posted'),
    closeMonth: (id, month) => writeLedger(id, month, 'close', 'closed'),
};
