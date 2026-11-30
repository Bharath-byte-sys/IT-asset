import { apiClient } from './client.js';

async function listResponse(path, signal) {
    const { data } = await apiClient.get(path, { signal });
    if (!Array.isArray(data?.items)) throw new Error('The API returned an invalid organization list.');
    return data;
}

async function list(path, signal) {
    return (await listResponse(path, signal)).items;
}

function filteredList(path, signal, filters) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
        if (value != null) query.set(key, value);
    }
    return list(query.size ? path + '?' + query.toString() : path, signal);
}

async function getBuh(id, signal) {
    const { data } = await apiClient.get('/org/buh/' + encodeURIComponent(id), { signal });
    const item = data?.item;
    if (String(item?.id) !== String(id) || !Array.isArray(item?.divisions)) {
        throw new Error('The API returned invalid BUH details.');
    }
    return { ...item, actions: data.actions };
}

async function save(method, path, payload, idKey = 'id') {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient[method](path, payload, {
        headers: { 'X-CSRF-Token': csrfToken },
    });
    if (!data?.item || typeof data.item !== 'object' || data.item[idKey] == null) {
        throw new Error('The API did not confirm the saved organization record.');
    }
    return data.item;
}

const costCentersPath = '/org/cost-centers';
const costCenterPath = id => costCentersPath + '/' + encodeURIComponent(id);
async function listCostCenters(signal, filters = {}) {
    const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value != null && value !== ''));
    const { data } = await apiClient.get(costCentersPath, { signal, params });
    if (!Array.isArray(data?.items) || !data.summary || !data.pagination) {
        throw new Error('The API returned an invalid cost center list.');
    }
    return data;
}
async function getCostCenter(id, signal) {
    const { data } = await apiClient.get(costCenterPath(id), { signal });
    if (String(data?.item?.id) !== String(id) || !Array.isArray(data.item.subscriptions)) {
        throw new Error('The API returned invalid cost center details.');
    }
    return data;
}

async function getEmployeeOrganizationHistory(id, signal) {
    const { data } = await apiClient.get('/employees/' + encodeURIComponent(id) + '/organization-history', { signal });
    if (!Array.isArray(data?.items) || !/^\d{4}-\d{2}-\d{2}$/u.test(data.currentDate) ||
        (data.earliestEffectiveDate != null && !/^\d{4}-\d{2}-\d{2}$/u.test(data.earliestEffectiveDate))) {
        throw new Error('The API returned invalid organization history.');
    }
    return data;
}

// Draft forms use lookup-only data for Manager accounts.
const subscriptionLookupsPath = '/subscriptions/lookups';
export const subscriptionOrganizationApi = {
    listBuhs: signal => list(subscriptionLookupsPath + '/buhs', signal),
    listDivisions: (signal, { buhId } = {}) => filteredList(subscriptionLookupsPath + '/divisions', signal, { buhId }),
    listDepartments: (signal, { buhId, divisionId } = {}) =>
        filteredList(subscriptionLookupsPath + '/departments', signal, { buhId, divisionId }),
};

export const organizationApi = {
    listBuhs: signal => list('/org/buh', signal),
    listBuhDirectory: signal => listResponse('/org/buh', signal),
    listDivisionDirectory: signal => listResponse('/org/divisions', signal),
    listDepartmentDirectory: signal => listResponse('/org/departments', signal),
    getBuh,
    listDivisions: (signal, { buhId } = {}) => filteredList('/org/divisions', signal, { buhId }),
    listDepartments: (signal, { buhId, divisionId } = {}) =>
        filteredList('/org/departments', signal, { buhId, divisionId }),
    getEmployeeOrganizationHistory,
    async transferEmployee(id, payload) {
        const item = await save('post', '/employees/' + encodeURIComponent(id) + '/transfer', payload);
        if (String(item.id) !== String(id) || String(item.department?.id) !== String(payload.departmentId) ||
            String(item.division?.id) !== String(payload.divisionId) || String(item.buh?.id) !== String(payload.buhId)) {
            throw new Error('The API did not confirm the employee transfer.');
        }
        return item;
    },
    listEmployees: (signal, { buhId, divisionId, departmentId } = {}) =>
        filteredList('/employees', signal, { buhId, divisionId, departmentId }),
    async markEmployeeExited(id, payload) {
        const item = await save('post', '/employees/' + encodeURIComponent(id) + '/exit', payload, 'employeeId');
        if (String(item.employeeId) !== String(id) || item.exitDate !== payload.exitDate ||
            !Number.isSafeInteger(item.flaggedAllocations) || item.flaggedAllocations < 0) {
            throw new Error('The API did not confirm the employee exit.');
        }
        return item;
    },
    addBuh: payload => save('post', '/org/buh', payload),
    updateBuh: (id, payload) => save('put', '/org/buh/' + id, payload),
    async addDivision(payload) {
        const item = await save('post', '/org/divisions', payload);
        if (String(item.buh?.id) !== String(payload.buhId)) {
            throw new Error('The API did not confirm the new division ownership. Refresh the directory.');
        }
        return item;
    },
    async updateDivision(id, payload) {
        const item = await save('put', '/org/divisions/' + id, payload);
        if (String(item.id) !== String(id) ||
            (Object.hasOwn(payload, 'buhId') && String(item.buh?.id ?? null) !== String(payload.buhId)) ||
            (payload.divisionName && item.divisionName !== payload.divisionName)) {
            throw new Error('The API did not confirm the division ownership. Recheck the Parent BUH and try again.');
        }
        return item;
    },
    listCostCenters,
    getCostCenter,
    addCostCenter: payload => save('post', costCentersPath, payload),
    updateCostCenter: (id, payload) => save('put', costCenterPath(id), payload),
    updateCostCenterStatus: (id, status) => save('patch', costCenterPath(id) + '/status', { status }),
    addDepartment: payload => save('post', '/org/departments', payload),
    updateDepartment: (id, payload) => save('put', '/org/departments/' + id, payload),
    updateDepartmentStatus: (id, payload) => save('patch', '/org/departments/' + id + '/status', payload),
    updateDivisionStatus: (id, payload) => save('patch', '/org/divisions/' + id + '/status', payload),
};
