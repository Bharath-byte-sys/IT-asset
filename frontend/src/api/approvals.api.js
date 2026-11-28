import { apiClient } from './client.js';

const approvalsPath = '/approvals';
const approvalPath = id => approvalsPath + '/' + encodeURIComponent(id);

async function list(params, signal) {
    const { data } = await apiClient.get(approvalsPath, { params, signal });
    const pagination = data?.pagination;
    if (!Array.isArray(data?.items) || !data.summary ||
        ![pagination?.page, pagination?.pageSize, pagination?.total, pagination?.totalPages].every(Number.isSafeInteger)) {
        throw new Error('The API did not return approval requests.');
    }
    return data;
}

function requestItem(data, id) {
    if (String(data?.item?.id) !== String(id) || !Array.isArray(data.item.history)) {
        throw new Error('The API did not return the requested approval record.');
    }
    return data.item;
}

async function read(path, signal) {
    const { data } = await apiClient.get(path, { signal });
    return data;
}

async function mutate(method, path, payload) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, { headers: { 'X-CSRF-Token': csrfToken } });
    return data;
}

export const approvalsApi = {
    list,
    detail: async (id, signal) => requestItem(await read(approvalPath(id), signal), id),
    decision: async (id, action, remarks) =>
        requestItem(await mutate('post', approvalPath(id) + '/' + action, remarks ? { remarks } : {}), id),
    forSubscription: async (id, signal) => {
        const data = await read('/subscriptions/' + encodeURIComponent(id) + '/approval-history', signal);
        if (!Array.isArray(data?.items)) throw new Error('The API did not return subscription approval history.');
        return data.items;
    },
    settings: signal => read(approvalsPath + '/settings', signal),
    saveSettings: settings => mutate('put', approvalsPath + '/settings', settings),
    notifications: signal => read(approvalsPath + '/notifications', signal),
    markRead: id => mutate('post', approvalsPath + '/notifications/' + encodeURIComponent(id) + '/read', {}),
};
