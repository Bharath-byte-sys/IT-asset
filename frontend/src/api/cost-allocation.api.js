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

async function saveRule(id, draft) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient.post(subscriptionPath(id) + '/rules', draft, { headers: { 'X-CSRF-Token': csrfToken } });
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

async function ledger(id, month, signal) {
    const { data } = await apiClient.get(subscriptionPath(id) + '/ledger', { signal, params: { month } });
    if (String(data?.subscriptionId) !== String(id) || data.month !== month
        || !['unposted', 'posted', 'closed'].includes(data.status) || !Array.isArray(data.items)) {
        throw new Error('The API did not return the requested ledger status.');
    }
    return data;
}

async function demoCatalog(signal) {
    const { data } = await apiClient.get(path + '/demo/catalog', { signal });
    if (!Array.isArray(data?.subscriptions) || !Array.isArray(data.methods)
        || !data.subscriptions.every(item => item.id != null && Array.isArray(item.departments)
            && Array.isArray(item.defaultRule?.targets) && data.methods.includes(item.defaultRule.method))) {
        throw new Error('The API did not return valid demo scenarios.');
    }
    return data;
}

async function demoPreview(id, draft, signal) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf', { signal });
    const { data } = await apiClient.post(subscriptionPath(id) + '/demo-preview', draft, {
        signal, headers: { 'X-CSRF-Token': csrfToken },
    });
    if (data?.mode !== 'demo_snapshot' || String(data.subscriptionId) !== String(id) || !/^\d{4}-\d{2}-\d{2}$/u.test(data.asOf)
        || (draft.month && data.month !== draft.month)
        || !data.metrics || !data.seats || ![data.lines, data.totals, data.issues].every(Array.isArray)) {
        throw new Error('The API did not return the requested demo preview.');
    }
    return data;
}

export const costAllocationApi = { catalog, rules, saveRule, preview, ledger, demoCatalog, demoPreview };
