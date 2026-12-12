import { apiClient } from './client.js';

const path = '/renewals';
const termPath = id => path + '/terms/' + encodeURIComponent(id);

function detailItem(data, id) {
    if (!data?.item || String(data.item.termId) !== String(id)) {
        throw new Error('The API did not return the requested renewal.');
    }
    return data.item;
}

async function list(params, signal) {
    const { data } = await apiClient.get(path, { params, signal });
    const page = data?.pagination;
    if (!Array.isArray(data?.items) || !data.summary
        || ![page?.page, page?.pageSize, page?.total, page?.totalPages].every(Number.isSafeInteger)) {
        throw new Error('The API did not return the renewal schedule.');
    }
    return data;
}

async function detail(id, signal) {
    const { data } = await apiClient.get(termPath(id), { signal });
    const item = detailItem(data, id);
    return { ...item,
        canReview: item.canReview === true && data.actions?.review === true && !item.isDemo,
        canRestart: item.canRestart === true && data.actions?.review === true && !item.isDemo,
        canCancel: item.canCancel === true && data.actions?.cancel === true && !item.isDemo,
        canSubmit: item.canSubmit === true && data.actions?.submit === true && !item.isDemo,
        canComplete: item.canComplete === true && data.actions?.complete === true && !item.isDemo,
    };
}

async function update(id, action, draft) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient.post(termPath(id) + '/' + action, draft, { headers: { 'X-CSRF-Token': csrfToken } });
    const saved = detailItem(data, id);
    const status = { review: 'review_required', submit: 'review_required', decision: 'cancelled', complete: 'renewed' }[action];
    if (saved.renewalStatus !== status || (action === 'submit' && (data.approvalRequestId ?? saved.approvalRequestId) == null)) {
        throw new Error('The API did not confirm the saved renewal status. Reload before retrying.');
    }
    return saved;
}

export const renewalsApi = {
    list, detail,
    review: (id, draft) => update(id, 'review', draft),
    submitReview: (id, revision) => update(id, 'submit', { revision }),
    complete: (id, draft) => update(id, 'complete', draft),
    cancelReview: (id, draft) => update(id, 'decision', { ...draft, decision: 'cancelled' }),
};
