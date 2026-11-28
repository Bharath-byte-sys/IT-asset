import { apiClient } from './client.js';

async function listResponse(path, signal, params) {
    const { data } = await apiClient.get(path, { signal, params });
    if (!Array.isArray(data?.items)) throw new Error('The API returned an invalid catalog list.');
    return data;
}

async function list(path, signal, params) {
    return (await listResponse(path, signal, params)).items;
}

const vendorPath = id => '/vendors/' + encodeURIComponent(id);
const productPath = id => '/products/' + encodeURIComponent(id);
const matchesId = (item, id) => item?.id != null && (id == null || String(item.id) === String(id));

async function getVendor(id, signal) {
    const { data } = await apiClient.get(vendorPath(id), { signal });
    if (!matchesId(data?.item, id) || !Array.isArray(data.item.contacts)
        || !Array.isArray(data.item.products) || !Array.isArray(data.item.subscriptions)) {
        throw new Error('The API returned invalid vendor details.');
    }
    return data;
}

async function getProduct(id, signal) {
    const { data } = await apiClient.get(productPath(id), { signal });
    if (!matchesId(data?.item, id)) throw new Error('The API returned invalid product details.');
    return data;
}

async function save(method, path, payload, id, resource = 'vendor') {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, { headers: { 'X-CSRF-Token': csrfToken } });
    if (!matchesId(data?.item, id)) throw new Error('The API did not confirm the saved ' + resource + '.');
    return data.item;
}

export const vendorApi = {
    listVendors: signal => list('/vendors', signal),
    async vendorChoices(signal, criteria) {
        const response = await listResponse('/vendors', signal, { ...criteria, choices: 'active' });
        if (!Number.isSafeInteger(response.pagination?.page) || typeof response.pagination.hasNext !== 'boolean') {
            throw new Error('The API did not return a vendor choice page.');
        }
        return response;
    },
    listVendorDirectory: (signal, filters) => listResponse('/vendors', signal, filters),
    getVendor,
    addVendor: payload => save('post', '/vendors', payload),
    updateVendor: (id, payload) => save('patch', vendorPath(id), payload, id),
    updateVendorStatus: (id, status, reason) => save('patch', vendorPath(id) + '/status', { status, reason }, id),
    listProductLicenseTypes: signal => list('/products/license-types', signal),
    listProducts: (signal, { vendorId } = {}) => listResponse('/products', signal, { vendorId }),
    getProduct,
    addProduct: payload => save('post', '/products', payload, undefined, 'product'),
    updateProduct: (id, payload) => save('put', productPath(id), payload, id, 'product'),
    listProductCategories: signal => list('/product-categories', signal),
};
