const idFields = ['buhId', 'divisionId', 'departmentId', 'vendorId'];
const subscriptionStatuses = ['draft', 'pending_approval', 'active', 'suspended', 'expired', 'cancelled', 'archived'];

export function queryChoice(params, field, choices) {
    const value = params.get(field);
    return choices.includes(value) ? value : '';
}

export function dashboardDestination(params, statusKey = 'status') {
    const values = {};
    for (const key of idFields) {
        const id = params.get(key);
        if (id && /^[1-9]\d{0,9}$/u.test(id) && Number(id) <= 4294967295) values[key] = id;
    }
    const status = queryChoice(params, statusKey, subscriptionStatuses);
    if (status) values[statusKey] = status;
    if (params.get('portfolio') === 'true') values.portfolio = 'true';
    return values;
}

export function queryDate(params, field) {
    const value = params.get(field);
    if (!value || !/^[1-9]\d{3}-\d{2}-\d{2}$/u.test(value)) return '';
    const date = new Date(value + 'T00:00:00.000Z');
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : '';
}
