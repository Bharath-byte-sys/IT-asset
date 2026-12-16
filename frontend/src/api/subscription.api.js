import { ApiError, apiClient } from './client.js';

const subscriptionPath = '/subscriptions';
const domainPath = subscriptionPath + '/domains';

async function listSubscriptions(signal, { archivedOnly, filters, register } = {}) {
    const params = { ...filters, ...register, ...(archivedOnly && { status: 'archived' }) };
    const { data } = await apiClient.get(subscriptionPath, { signal, params });
    if (!Array.isArray(data?.items)) throw new Error('The API returned an invalid subscriptions list.');
    if (data.pagination && !['page', 'pageSize', 'total', 'totalPages'].every(key => Number.isSafeInteger(data.pagination[key]))) {
        throw new Error('The API returned an invalid subscription page.');
    }
    return data;
}

function itemOf(data, id) {
    if (data?.item?.id == null || (id != null && String(data.item.id) !== String(id))) {
        throw new Error('The API did not return the requested subscription.');
    }
    return data.item;
}

async function getSubscription(id, signal, basePath = subscriptionPath) {
    const { data } = await apiClient.get(basePath + '/' + encodeURIComponent(id), { signal });
    return { item: itemOf(data, id), actions: data.actions };
}

async function save(method, id, draft, basePath = subscriptionPath) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const path = id == null ? basePath : basePath + '/' + encodeURIComponent(id);
    const { data } = await apiClient[method](path, draft, { headers: { 'X-CSRF-Token': csrfToken } });
    const item = itemOf(data, id);
    const savedCenterId = item.costCenterId == null ? null : Number(item.costCenterId);
    const savedVendorId = Number(item.vendorId);
    const savedProductId = Number(item.productId);
    // The server fills missing catalogue values with placeholders or the product's vendor.
    if (item.status !== 'draft' || !Number.isSafeInteger(savedVendorId) || savedVendorId < 1
        || !Number.isSafeInteger(savedProductId) || savedProductId < 1
        || (draft.vendorId != null && savedVendorId !== draft.vendorId)
        || (draft.productId != null && savedProductId !== draft.productId)
        || (Object.hasOwn(draft, 'costCenterId') && savedCenterId !== draft.costCenterId)) {
        throw new Error('The API did not confirm the saved draft. Refresh the directory before retrying.');
    }
    return item;
}

async function updateCommercialMetadata(id, metadata, basePath = subscriptionPath) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const path = basePath + '/' + encodeURIComponent(id);
    const { data } = await apiClient.patch(path, metadata, { headers: { 'X-CSRF-Token': csrfToken } });
    const item = itemOf(data, id);
    if (Object.hasOwn(metadata, 'costCenterId')
        && (!Object.hasOwn(item, 'costCenterId') || (item.costCenterId == null ? null : Number(item.costCenterId)) !== metadata.costCenterId)) {
        throw new Error('The API did not confirm the saved Cost Center. Reopen the subscription before retrying.');
    }
    return item;
}

async function amendmentOptions(id, signal) {
    const { data } = await apiClient.get(subscriptionPath + '/' + encodeURIComponent(id) + '/amendment', { signal });
    if (typeof data?.available !== 'boolean') throw new Error('The API did not return contract revision options.');
    return data;
}

async function submitAmendment(id, revision) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient.post(subscriptionPath + '/' + encodeURIComponent(id) + '/amendment', revision,
        { headers: { 'X-CSRF-Token': csrfToken } });
    if (!data?.item?.id || data.item.status !== 'pending') throw new Error('The API did not confirm the contract amendment. Check Approval Requests.');
    return data;
}

async function updateSourceEntries(id, revision, entries) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const path = subscriptionPath + '/' + encodeURIComponent(id) + '/source-entries';
    const { data } = await apiClient.patch(path, { revision, entries }, { headers: { 'X-CSRF-Token': csrfToken } });
    const item = itemOf(data, id);
    if (!Array.isArray(item.sourceEntries) || typeof item.revision !== 'string' || !item.revision) {
        throw new Error('The API did not confirm the saved source entries. Reopen the subscription before retrying.');
    }
    return item;
}

async function activateLicensePurchase(id, purchase) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const path = subscriptionPath + '/' + encodeURIComponent(id) + '/activate-license-purchase';
    const { data } = await apiClient.post(path, purchase, { headers: { 'X-CSRF-Token': csrfToken } });
    const item = data?.item;
    const poolConfirmed = purchase.licenseTypeId == null ? item?.poolId === null : Number(item?.poolId) > 0;
    if (String(item?.subscriptionId) !== String(id) || item.status !== 'active' ||
        Number(item.purchasedQuantity) !== (purchase.purchasedQuantity ?? 0) || !poolConfirmed) {
        throw new ApiError('The API did not confirm activation. Reload the subscription before retrying.',
            undefined, 'SUBSCRIPTION_ACTIVATION_UNCONFIRMED');
    }
    return item;
}

async function submitForApproval(id, purchase) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const path = subscriptionPath + '/' + encodeURIComponent(id) + '/submit';
    const { data } = await apiClient.post(path, purchase, { headers: { 'X-CSRF-Token': csrfToken } });
    if (!['pending_approval', 'active'].includes(data?.subscriptionStatus) ||
        (data.subscriptionStatus === 'pending_approval' && (data.item?.id == null || String(data.item.subscriptionId) !== String(id)))) {
        throw new ApiError('The API did not confirm submission. Reload the subscription before retrying.',
            undefined, 'SUBSCRIPTION_APPROVAL_UNCONFIRMED');
    }
    return data;
}

async function previewOpeningPurchase(id, purchase) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const path = subscriptionPath + '/' + encodeURIComponent(id) + '/opening-purchase/preview';
    return (await apiClient.post(path, purchase, { headers: { 'X-CSRF-Token': csrfToken } })).data;
}

export const subscriptionApi = {
    listSubscriptions,
    listCatalog: signal => loadCatalog(subscriptionPath, signal, 'subscription'),
    catalogChoices: (signal, params) => loadCatalogChoices(subscriptionPath, signal, params),
    getSubscription,
    activateLicensePurchase,
    previewOpeningPurchase,
    submitForApproval,
    updateCommercialMetadata,
    amendmentOptions,
    submitAmendment,
    updateSourceEntries,
    createDraft: draft => save('post', null, draft),
    updateDraft: (id, draft) => save('patch', id, draft),
};

async function listDomains(signal, query) {
    const params = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== ''));
    const { data } = await apiClient.get(domainPath, { signal, params });
    const pagination = data?.pagination;
    const summary = data?.summary;
    if (!Array.isArray(data?.items) || !Array.isArray(summary?.byVendor)
        || ![pagination?.page, pagination?.pageSize, pagination?.total, pagination?.totalPages,
            summary?.total, summary?.upcomingRenewals].every(Number.isSafeInteger)) {
        throw new Error('The API did not return a valid domain directory.');
    }
    return data;
}

async function loadCatalogChoices(basePath, signal, params) {
    const { data } = await apiClient.get(basePath + '/catalog', { signal, params });
    if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.pagination?.page)
        || typeof data.pagination.hasNext !== 'boolean') {
        throw new Error('The API did not return a catalog choice page.');
    }
    return data;
}

async function loadCatalog(basePath, signal, label) {
    const { data } = await apiClient.get(basePath + '/catalog', { signal });
    if (!Array.isArray(data?.vendors) || !Array.isArray(data?.products)
        || (data.costCenters !== undefined && !Array.isArray(data.costCenters))) {
        throw new Error('The API did not return a valid ' + label + ' catalog.');
    }
    return data;
}

export const domainsApi = {
    list: listDomains,
    listCatalog: signal => loadCatalog(domainPath, signal, 'domain'),
    catalogChoices: (signal, params) => loadCatalogChoices(domainPath, signal, params),
    getSubscription: (id, signal) => getSubscription(id, signal, domainPath),
    updateCommercialMetadata: (id, metadata) => updateCommercialMetadata(id, metadata, domainPath),
    createDraft: draft => save('post', null, draft, domainPath),
    updateDraft: (id, draft) => save('patch', id, draft, domainPath),
};
