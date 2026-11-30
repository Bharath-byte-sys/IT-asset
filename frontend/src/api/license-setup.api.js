import { ApiError, apiClient } from './client.js';

async function list(signal, params) {
    const { data } = await apiClient.get('/licenses/pools', { signal, params });
    const page = data?.pagination;
    if (!Array.isArray(data?.types) || !Array.isArray(data.pools) ||
        !['page', 'pageSize', 'totalPages', 'total'].every(key => Number.isInteger(page?.[key])) ||
        !data.actions ||
        !['create', 'createType', 'revise'].every(action => typeof data.actions[action] === 'boolean')) {
        throw new Error('The API did not return a valid license pool register.');
    }
    return data;
}

async function readOptions(path, signal, params) {
    const { data } = await apiClient.get(path, { signal, params });
    if (!Array.isArray(data?.items) || !Number.isInteger(data.pagination?.page)
        || typeof data.pagination?.hasNext !== 'boolean') {
        throw new Error('The API did not return valid choices.');
    }
    return data;
}

async function listTypes(signal) {
    const { data } = await apiClient.get('/licenses/types', { signal });
    if (!Array.isArray(data?.items)) throw new Error('The API did not return a valid license type list.');
    return data.items;
}

async function save(path, payload, expected, method = 'post') {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, { headers: { 'X-CSRF-Token': csrfToken } });
    const item = data?.item;
    const match = expected && Object.entries(expected).every(([name, value]) => Number(item?.[name]) === value);
    if (item?.id == null || (expected && !match)) {
        throw new ApiError('The API did not confirm the saved record. Reload setup before retrying.',
            undefined, 'LICENSE_SETUP_UNCONFIRMED');
    }
    return item;
}

async function reviseCapacity(id, payload, previousPeriodId) {
    const item = await save('/licenses/pools/' + encodeURIComponent(id) + '/revise-capacity',
        payload, { id: Number(id), purchasedQuantity: payload.purchasedQuantity });
    const financialPeriodId = String(item.financialPeriodId);
    if (!/^[1-9]\d*$/u.test(financialPeriodId) || financialPeriodId === String(previousPeriodId)) {
        throw new ApiError('The API did not confirm a new financial period. Reload setup before retrying.',
            undefined, 'LICENSE_SETUP_UNCONFIRMED');
    }
    return item;
}

export const licenseSetupApi = {
    list,
    listTypes,
    filterOptions: (signal, params) => readOptions('/licenses/pools/filter-options', signal, params),
    subscriptionOptions: (signal, params) => readOptions('/licenses/pools/subscription-options', signal, params),
    createType: payload => save('/licenses/types', payload),
    updateType: (id, payload) => save('/licenses/types/' + encodeURIComponent(id), payload, { id: Number(id) }, 'patch'),
    createPool: (payload, purchasedQuantity) => save('/licenses/pools', payload, {
        subscriptionId: payload.subscriptionId, licenseTypeId: payload.licenseTypeId, purchasedQuantity,
    }),
    reviseCapacity,
};
