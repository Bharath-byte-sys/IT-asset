import { apiClient } from './client.js';

const notificationsPath = '/notifications';

function validPagination(pagination) {
    return [pagination?.page, pagination?.pageSize, pagination?.total, pagination?.totalPages]
        .every(Number.isSafeInteger);
}

async function mutate(method, path, payload = {}) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, { headers: { 'X-CSRF-Token': csrfToken } });
    return data;
}

export const notificationsApi = {
    async list(params = {}, signal) {
        const { data } = await apiClient.get(notificationsPath, { params, signal });
        if (!Array.isArray(data?.items) || !Array.isArray(data?.availableTypes) ||
            !Number.isSafeInteger(data?.unreadCount) || !validPagination(data?.pagination)) {
            throw new Error('The API did not return notifications.');
        }
        return data;
    },
    markRead(id) {
        return mutate('post', notificationsPath + '/' + encodeURIComponent(id) + '/read');
    },
    markAllRead() {
        return mutate('post', notificationsPath + '/mark-all-read');
    },
    async settings(signal) {
        const { data } = await apiClient.get(notificationsPath + '/settings', { signal });
        if (!Array.isArray(data?.renewalReminderDays) || typeof data?.configuration !== 'object') {
            throw new Error('The API did not return notification settings.');
        }
        return data;
    },
    saveSettings(settings) {
        return mutate('put', notificationsPath + '/settings', settings);
    },
};
