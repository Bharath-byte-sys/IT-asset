import { apiClient } from './client.js';

const usersPath = '/admin/users';
const rolesPath = '/admin/roles';
const userPath = id => usersPath + '/' + encodeURIComponent(id);

async function read(path, signal, params) {
    const { data } = await apiClient.get(path, { params, signal });
    return data;
}

async function mutate(method, path, payload) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient.request({ method, url: path, data: payload,
        headers: { 'X-CSRF-Token': csrfToken } });
    return data;
}

function returnedItem(data, subject) {
    if (data?.item?.id == null) throw new Error('The API did not confirm the ' + subject + '.');
    return data.item;
}

export const userAccessApi = {
    async listUsers(params, signal) {
        const { items, pagination, ...options } = await read(usersPath, signal, params);
        if (!Array.isArray(items) || ![pagination?.page, pagination?.pageSize, pagination?.total, pagination?.totalPages]
            .every(Number.isSafeInteger)) throw new Error('The API did not return a user list.');
        return { items, pagination, ...options };
    },
    async getUser(id, signal) {
        const data = await read(userPath(id), signal);
        return { ...data, item: returnedItem(data, 'user account') };
    },
    async getLookups(q, signal, page) {
        const data = await read(usersPath + '/lookups', signal, { ...(q && { q }), ...(page > 1 && { page }) });
        if (!Array.isArray(data?.employees) || !Array.isArray(data?.roles)) {
            throw new Error('The API did not return account choices.');
        }
        return data;
    },
    // One page of eligible employees for the searchable "Linked employee" dropdown.
    async employeeChoices(signal, { q = '', page = 1 } = {}) {
        const data = await userAccessApi.getLookups(q, signal, page);
        return { items: data.employees, pagination: { page, hasNext: data.pagination?.hasNext === true } };
    },
    async addUser(payload) {
        const data = await mutate('post', usersPath, payload);
        return { ...data, item: returnedItem(data, 'created user') };
    },
    editUser: (id, payload) => mutate('patch', userPath(id), payload).then(data => returnedItem(data, 'saved user')),
    async setStatus(id, payload) {
        const data = await mutate('patch', userPath(id) + '/status', payload);
        return { ...data, item: returnedItem(data, 'account status') };
    },
    async resetPassword(id, payload) {
        const result = await mutate('post', userPath(id) + '/password-reset', payload);
        if (result?.status !== 'initiated') throw new Error('The API did not confirm the password reset request.');
        return result;
    },
    async getScopes(id, signal) {
        const data = await read(userPath(id) + '/scopes', signal);
        if (!Array.isArray(data?.items)) throw new Error('The API did not return organization scopes.');
        return data.items;
    },
    async getScopeOptions(signal) {
        const data = await read('/admin/organization-scope-options', signal);
        if (![data?.buhs, data?.divisions, data?.departments].every(Array.isArray)) {
            throw new Error('The API did not return organization choices.');
        }
        return data;
    },
    addScope: (id, payload) => mutate('post', userPath(id) + '/scopes', payload)
        .then(data => returnedItem(data, 'added organization scope')),
    async revokeScope(id, scopeId, payload) {
        const data = await mutate('delete', userPath(id) + '/scopes/' + encodeURIComponent(scopeId), payload);
        if (String(data?.id) !== String(scopeId)) throw new Error('The API did not confirm scope revocation.');
    },
    async listRoles(signal) {
        const data = await read(rolesPath, signal);
        if (!Array.isArray(data?.roles) || !Array.isArray(data?.permissions)) {
            throw new Error('The API did not return the permission matrix.');
        }
        return data;
    },
    setPermissions: (id, payload) => mutate('put', rolesPath + '/' + encodeURIComponent(id) + '/permissions', payload)
        .then(data => returnedItem(data, 'updated role')),
};
