import { apiClient } from './client.js';

const auditPath = '/audit-logs';

function validPagination(pagination) {
    return [pagination?.page, pagination?.pageSize, pagination?.total, pagination?.totalPages]
        .every(Number.isSafeInteger);
}

export const auditApi = {
    async list(params, signal) {
        const { data } = await apiClient.get(auditPath, { params, signal });
        if (!Array.isArray(data?.items) || !validPagination(data?.pagination) ||
            !Array.isArray(data?.filterOptions?.users) || !Array.isArray(data?.filterOptions?.modules) ||
            !Array.isArray(data?.filterOptions?.actions)) {
            throw new Error('The API did not return audit log entries.');
        }
        return data;
    },
    async export(params) {
        const response = await apiClient.get(auditPath + '/export', { params, responseType: 'blob' });
        const contentDisposition = response.headers['content-disposition'] ?? '';
        const match = /filename\*?=(?:UTF-8''|["']?)([^"';]+)/iu.exec(contentDisposition);
        return { blob: response.data, filename: match ? decodeURIComponent(match[1]) : 'audit-logs.xlsx' };
    },
};
