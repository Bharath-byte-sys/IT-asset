import { apiClient } from './client.js';

const employeesPath = '/employees';
const employeePath = id => employeesPath + '/' + encodeURIComponent(id);
const importPath = employeesPath + '/import';
const importTypes = {
    csv: 'text/csv',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

async function list(filters, signal) {
    const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ''));
    const { data } = await apiClient.get(employeesPath, { params, signal });
    const page = data?.pagination;
    const summary = data?.summary;
    if (!Array.isArray(data?.items) || !data.actions
        || ![page?.page, page?.pageSize, page?.total, page?.totalPages,
            summary?.total, summary?.active, summary?.inactive, summary?.exited].every(Number.isSafeInteger)) {
        throw new Error('The API did not return a valid employee directory.');
    }
    return data;
}

async function detail(id, signal) {
    const { data } = await apiClient.get(employeePath(id), { signal });
    if (String(data?.item?.id) !== String(id)) throw new Error('The employee details are unavailable.');
    return data.item;
}

async function managers(signal, { q, page, excludeId }) {
    const { data } = await apiClient.get(employeesPath + '/managers', {
        params: { q: q || undefined, page, excludeId }, signal,
    });
    if (!Array.isArray(data?.items) || (page !== undefined && (!Number.isSafeInteger(data.pagination?.page)
        || typeof data.pagination.hasNext !== 'boolean'))) {
        throw new Error('The reporting manager list is unavailable.');
    }
    return data;
}

async function write(method, path, payload, options = {}) {
    const { signal, ...settings } = options;
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf', { signal });
    const { data } = await apiClient[method](path, payload, {
        ...settings, signal, headers: { ...settings.headers, 'X-CSRF-Token': csrfToken },
    });
    return data;
}

async function save(method, path, payload) {
    const data = await write(method, path, payload);
    if (!data?.item?.id) throw new Error('The API did not confirm the saved employee.');
    return data.item;
}

async function template(format) {
    const { data, headers } = await apiClient.get(importPath + '/template', {
        params: { format }, responseType: 'blob',
    });
    if (!(data instanceof Blob) || !data.size
        || headers['content-type']?.split(';')[0].trim().toLowerCase() !== importTypes[format]) {
        throw new Error('The API did not return the requested employee template.');
    }
    return data;
}

async function importFile(mode, file, format, signal, confirmed) {
    const result = await write('post', importPath + '/' + mode, file, {
        signal, params: confirmed, headers: { 'Content-Type': importTypes[format] },
    });
    if (!Array.isArray(result?.rows) || ![result?.totalRows, result?.validCount, result?.invalidCount].every(Number.isSafeInteger)
        || (mode === 'preview' && !/^[0-9a-f]{64}$/u.test(result?.sha256))
        || (mode === 'confirm' && ![result?.importedCount, result?.skippedCount].every(Number.isSafeInteger))) {
        throw new Error('The API did not return valid employee import results.');
    }
    return result;
}

export const employeesApi = {
    list,
    detail,
    managers,
    add: payload => save('post', employeesPath, payload),
    edit: (id, payload) => save('put', employeePath(id), payload),
    deactivate: (id, reason) => save('post', employeePath(id) + '/deactivate', { reason }),
    activate: id => save('post', employeePath(id) + '/activate', {}),
    template,
    preview: (file, format, signal) => importFile('preview', file, format, signal),
    confirm: (file, format, sha256, rowNumbers) =>
        importFile('confirm', file, format, undefined, { sha256, rows: rowNumbers.join(',') }),
};
