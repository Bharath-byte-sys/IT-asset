import { apiClient } from './client.js';

const reportsPath = '/reports';
const downloadTypes = {
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pdf: 'application/pdf',
};
const pathFor = type => reportsPath + '/' + encodeURIComponent(type);
const validColumns = columns => Array.isArray(columns) && columns.length > 0
    && columns.every(column => typeof column?.key === 'string' && typeof column.label === 'string');

async function catalog(signal) {
    const { data } = await apiClient.get(reportsPath + '/catalog', { signal });
    if (!data?.filters || !Array.isArray(data.reports)
        || !data.reports.every(report => typeof report?.type === 'string' && validColumns(report.columns))) {
        throw new Error('The API did not return a valid report catalog.');
    }
    return data;
}

async function list(type, params, signal) {
    const { data } = await apiClient.get(pathFor(type), { params, signal });
    const page = data?.pagination;
    if (data?.type !== type || !validColumns(data.columns) || !Array.isArray(data.rows)
        || ![page?.page, page?.pageSize, page?.total, page?.totalPages].every(Number.isSafeInteger)) {
        throw new Error('The API did not return the requested report.');
    }
    return data;
}

async function download(type, format, filters, signal) {
    const contentType = downloadTypes[format];
    if (!contentType) throw new Error('Select an available export format.');
    const { data, headers } = await apiClient.get(pathFor(type) + '/export', {
        params: { ...filters, format }, responseType: 'blob', signal,
    });
    if (!(data instanceof Blob) || !data.size || headers['content-type']?.split(';')[0].trim().toLowerCase() !== contentType) {
        throw new Error('The API did not return the requested export file.');
    }
    return data;
}

export const reportsApi = { catalog, list, download };
