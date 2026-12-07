export function catalogChoices(query, catalog) {
    if (!query.has('kind')) return catalog;
    const kind = query.get('kind');
    const parent = { products: 'vendorId', costCenters: 'departmentId' }[kind];
    const q = query.get('q')?.toLowerCase();
    const page = Number(query.get('page') ?? 1);
    const choices = kind === 'products' && !query.has('vendorId') ? (catalog.products ?? []).map(product => ({
        ...product, vendorName: catalog.vendors?.find(vendor => vendor.id === product.vendorId)?.vendorName,
    })) : catalog[kind] ?? [];
    const items = choices.filter(item => (!parent || (kind === 'products' && !query.has(parent)) || String(item[parent]) === query.get(parent))
        && item.status !== 'inactive'
        && (!q || [item.id, item.fullName, item.vendorName, item.productName, item.costCenterName, item.costCenterCode]
            .some(value => value != null && String(value).toLowerCase().includes(q))));
    return { items: items.slice((page - 1) * 25, page * 25), pagination: { page, hasNext: items.length > page * 25 } };
}
