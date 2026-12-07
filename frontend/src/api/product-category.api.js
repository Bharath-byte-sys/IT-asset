import { apiClient } from './client.js';

const collection = '/product-categories';
const categoryPath = id => collection + '/' + encodeURIComponent(id);

function categoryResponse(data, id) {
    if (data?.item?.id == null || (id != null && String(data.item.id) !== String(id))) {
        throw new Error('The API returned an invalid product category.');
    }
    return data;
}

async function save(method, path, payload, id) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, { headers: { 'X-CSRF-Token': csrfToken } });
    return categoryResponse(data, id).item;
}

export const productCategoryApi = {
    async list(signal) {
        const { data } = await apiClient.get(collection, { signal });
        if (!Array.isArray(data?.items)) throw new Error('The API returned an invalid product category list.');
        return data;
    },
    async get(id, signal) {
        const { data } = await apiClient.get(categoryPath(id), { signal });
        const detail = categoryResponse(data, id);
        const { products, productCount } = detail.item;
        if (!Array.isArray(products) || productCount !== products.length
            || products.some(product => product?.id == null || typeof product.productName !== 'string')) {
            throw new Error('The API did not return a complete product list. Try again.');
        }
        return detail;
    },
    create: fields => save('post', collection, fields),
    update: (id, fields) => save('put', categoryPath(id), fields, id),
    updateStatus: (id, status) => save('patch', categoryPath(id) + '/status', { status }, id),
};
