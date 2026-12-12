import axios from 'axios';
import { announceDataChange } from './data-changes.js';
export class ApiError extends Error {
    status;
    code;
    constructor(message, status, code) {
        super(message);
        this.status = status;
        this.code = code;
        this.name = 'ApiError';
    }
}
export const apiClient = axios.create({
    baseURL: import.meta.env.VITE_API_BASE_URL || '/api/v1',
    timeout: 15_000,
    withCredentials: true,
});
const downloadContentTypes = new Set([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

apiClient.interceptors.response.use((response) => {
    announceDataChange(response.config);
    const contentType = response.headers['content-type'];
    const mediaType = typeof contentType === 'string' ? contentType.toLowerCase().split(';')[0].trim() : '';
    if (response.config.responseType === 'blob' && downloadContentTypes.has(mediaType)) return response;
    if (mediaType !== 'application/json') {
        throw new ApiError('The server did not return an API response.');
    }
    return response;
}, async (error) => {
    if (axios.isAxiosError(error) && error.response) {
        const { data, status } = error.response;
        let details = data?.error;
        if (typeof Blob !== 'undefined' && data instanceof Blob && data.type.startsWith('application/json')) {
            try {
                details = JSON.parse(await data.text())?.error;
            } catch {
                // The HTTP status remains available for invalid error bodies.
            }
        }
        throw new ApiError(details?.message || 'The request could not be completed. Try again.', status, details?.code);
    }
    throw new ApiError('Could not reach the API. Check your connection and that the server is running, then try again.');
});
