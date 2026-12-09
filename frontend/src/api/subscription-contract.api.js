import { apiClient } from './client.js';

const subscriptionPath = id => '/subscriptions/' + encodeURIComponent(id);
const statusRequestsPath = id => subscriptionPath(id) + '/status-change-requests';
const documentPath = (id, documentId) => subscriptionPath(id) + '/documents/' + encodeURIComponent(documentId);
const statuses = new Set(['draft', 'pending_approval', 'active', 'suspended', 'expired', 'cancelled', 'archived']);

async function mutation(method, path, payload, options = {}) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, {
        ...options,
        headers: { ...options.headers, 'X-CSRF-Token': csrfToken },
    });
    return data;
}

async function getCollection(path, signal, params) {
    const { data } = await apiClient.get(path, { signal, params });
    if (!Array.isArray(data?.items) || !data.actions) {
        throw new Error('The API did not return the requested contract records.');
    }
    return data;
}

function savedItem(data, message, id) {
    if (data?.item?.id == null || (id != null && String(data.item.id) !== String(id))) {
        throw new Error(message);
    }
    return data.item;
}

function lifecycle(data) {
    if (!statuses.has(data?.status) || !data.actions || !data.impact) {
        throw new Error('The API did not return the contract lifecycle information.');
    }
    return data;
}

export const contractApi = {
    async lifecycle(id, signal) {
        const { data } = await apiClient.get(subscriptionPath(id) + '/lifecycle', { signal });
        return lifecycle(data);
    },
    async transition(id, action, payload) {
        const expected = { suspend: 'suspended', reactivate: 'active', cancel: 'cancelled', expire: 'expired', archive: 'archived' }[action];
        if (!expected) throw new Error('Choose a supported lifecycle action.');
        const data = lifecycle(await mutation('post', subscriptionPath(id) + '/' + action, payload));
        if (data.status !== expected) throw new Error('The API did not confirm the new contract status.');
        return data;
    },
    async statusChangePreview(id, signal) {
        const { data } = await apiClient.get(statusRequestsPath(id), { signal });
        return lifecycle(data);
    },
    async requestStatusChange(id, payload) {
        const data = await mutation('post', statusRequestsPath(id), payload);
        const message = 'The API did not confirm the status-change request.';
        const item = savedItem(data, message);
        if (item.requestType !== 'status_change' || item.status !== 'pending') throw new Error(message);
        return item;
    },
    documents(id, signal, context) {
        return getCollection(subscriptionPath(id) + '/documents', signal, context);
    },
    async document(id, documentId, signal) {
        const { data } = await apiClient.get(documentPath(id, documentId), { signal });
        return savedItem(data, 'The API did not return the requested document.', documentId);
    },
    async uploadDocument(id, file, { mimeType, ...params }) {
        return savedItem(await mutation('post', subscriptionPath(id) + '/documents', file, {
            params, headers: { 'Content-Type': mimeType, 'X-Document-Filename': encodeURIComponent(file.name) },
        }), 'The API did not confirm the document upload.');
    },
    async downloadDocument(id, documentId, signal) {
        const { data } = await apiClient.get(documentPath(id, documentId) + '/download', { responseType: 'blob', signal });
        return data;
    },
    invoices(id, signal) {
        return getCollection(subscriptionPath(id) + '/invoices', signal);
    },
    async recordInvoice(id, payload) {
        return savedItem(await mutation('post', subscriptionPath(id) + '/invoices', payload),
            'The API did not confirm the invoice.');
    },
    async payInvoice(id, invoiceId, payload) {
        return savedItem(await mutation('patch', subscriptionPath(id) + '/invoices/' + encodeURIComponent(invoiceId) + '/payment', payload),
            'The API did not confirm the payment.', invoiceId);
    },
    adjustments(id, signal) {
        return getCollection(subscriptionPath(id) + '/financial-adjustments', signal);
    },
    async recordAdjustment(id, payload) {
        return savedItem(await mutation('post', subscriptionPath(id) + '/financial-adjustments', payload),
            'The API did not confirm the adjustment.');
    },
};
