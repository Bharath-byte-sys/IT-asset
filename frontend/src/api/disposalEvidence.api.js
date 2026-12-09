import { apiClient } from './client.js';

const documentsPath = id => '/physical-assets/disposals/' + encodeURIComponent(id) + '/documents';
const mimeTypes = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv',
};

export const disposalEvidenceApi = {
    async upload(id, type, file) {
        const mime = mimeTypes[file.name.split('.').pop().toLowerCase()];
        if (!mime) throw new Error('Choose a PDF, PNG, JPEG, XLSX, or CSV document.');
        const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
        await apiClient.post(documentsPath(id), file, { headers: {
            'Content-Type': mime, 'X-CSRF-Token': csrfToken,
            'X-Document-Type': type, 'X-Document-Filename': encodeURIComponent(file.name),
        } });
    },
    async download(id, docId) {
        const { data } = await apiClient.get(documentsPath(id) + '/' + encodeURIComponent(docId) + '/download', { responseType: 'blob' });
        return data;
    },
};
