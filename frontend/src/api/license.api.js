import { apiClient } from './client.js';

const allocationPath = '/licenses/allocations';
const bulkPath = allocationPath + '/bulk';
const exitQueuePath = '/licenses/exit-queue';
const licenseChangeKey = 'assetcentral.license-allocations-changed';
const licenseChangeEvent = 'license-allocations-changed';
const isCount = value => Number.isSafeInteger(value) && value >= 0;

async function listAllocations(signal, query) {
    const params = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== ''));
    const { data } = await apiClient.get(allocationPath, { signal, params });
    const summary = data?.summary;
    if (!Array.isArray(data?.items) || !Array.isArray(data?.filterOptions?.licenseTypes)
        || !Array.isArray(data?.filterOptions?.statuses)
        || ![data?.total, data?.page, data?.pageSize,
            summary?.totalPurchased, summary?.totalAllocated, summary?.totalAvailable].every(isCount)
        || data.page < 1 || data.pageSize < 1) {
        throw new Error('The API did not return a valid license allocation list.');
    }
    return data;
}

async function getAllocation(id, signal) {
    const { data } = await apiClient.get(allocationPath + '/' + encodeURIComponent(id), { signal });
    if (data?.item?.id == null || String(data.item.id) !== String(id)) {
        throw new Error('The API did not return the requested allocation.');
    }
    return data.item;
}

// One page of license pools or employees for a searchable dropdown: `{ items, pagination: { page, hasNext } }`.
async function lookupAllocations(kind, signal, { q = '', page = 1 } = {}) {
    const { data } = await apiClient.get(allocationPath + '/lookups', { signal, params: { kind, q, page } });
    if (!Array.isArray(data?.items)) throw new Error('The API did not return a valid license lookup.');
    return { items: data.items, pagination: { page, hasNext: data.pagination?.hasNext === true } };
}

// Tell this tab and other open tabs that saved seats changed. The value carries no data; each view reads the API again.
function notifyLicenseChange() {
    window.dispatchEvent(new Event(licenseChangeEvent));
    try {
        window.localStorage.setItem(licenseChangeKey, window.crypto.randomUUID());
    } catch {
        // Without storage, other tabs recalculate on their next load.
    }
}

export function subscribeToLicenseChanges(listener) {
    function otherTab(event) {
        if (event.key === licenseChangeKey) listener();
    }
    window.addEventListener(licenseChangeEvent, listener);
    window.addEventListener('storage', otherTab);
    return () => {
        window.removeEventListener(licenseChangeEvent, listener);
        window.removeEventListener('storage', otherTab);
    };
}

async function mutate(path, payload) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient.post(path, payload, { headers: { 'X-CSRF-Token': csrfToken } });
    notifyLicenseChange();
    return data;
}

async function listBulkSources(signal) {
    const { data } = await apiClient.get(bulkPath + '/sources', { signal });
    if (!Array.isArray(data?.items)) {
        throw new Error('The API did not return any source subscription options.');
    }
    return data.items;
}

async function previewBulkAllocation(subscriptionId, poolId, signal) {
    const { data } = await apiClient.get(bulkPath + '/preview', {
        signal, params: { subscriptionId, ...(poolId && { poolId }) },
    });
    if (String(data?.subscription?.id) !== String(subscriptionId) || !Array.isArray(data?.pools)
        || !Array.isArray(data?.rows) || typeof data?.revision !== 'string') {
        throw new Error('The API did not return a valid allocation preview.');
    }
    return data;
}

async function confirmBulkAllocation(payload) {
    const data = await mutate(bulkPath + '/confirm', payload);
    if (!Array.isArray(data?.items) || data.items.length !== payload.sourceKeys.length
        || data.items.some(item => !Number.isSafeInteger(Number(item?.id)) || Number(item.id) <= 0)) {
        throw new Error('The API did not confirm the selected license allocations.');
    }
    return data.items;
}

// Bulk allocation by department: list departments, list their employees for a pool, then save many seats at once.
async function listBulkDepartments(signal) {
    const { data } = await apiClient.get(bulkPath + '/departments', { signal });
    if (!Array.isArray(data?.items)) throw new Error('The API did not return the departments.');
    return data.items;
}

async function listBulkEmployees(poolId, departmentIds, signal) {
    const { data } = await apiClient.get(bulkPath + '/employees', {
        signal, params: { departmentIds: departmentIds.join(','), ...(poolId && { poolId }) },
    });
    if (!Array.isArray(data?.items)) throw new Error('The API did not return the department employees.');
    return data.items;
}

async function allocateEmployees(payload) {
    const data = await mutate(bulkPath + '/employees', payload);
    if (!Array.isArray(data?.items) || data.items.length !== payload.employeeIds.length
        || data.items.some(item => !Number.isSafeInteger(Number(item?.id)) || Number(item.id) <= 0)) {
        throw new Error('The API did not confirm the selected license allocations.');
    }
    return data.items;
}

async function listExitQueue(signal, query) {
    const params = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== ''));
    const { data } = await apiClient.get(exitQueuePath, { signal, params });
    const summary = data?.summary;
    if (!Array.isArray(data?.items) || ![data.total, data.page, data.pageSize, summary?.employeesAwaitingDeallocation,
        summary?.outstandingLicenses, summary?.assignedLicenses, summary?.pendingReservations].every(isCount) ||
        !data.page || !data.pageSize) {
        throw new Error('The API did not return a valid Exit Queue.');
    }
    return data;
}

async function revokeAll(employeeId, payload) {
    const data = await mutate(exitQueuePath + '/' + encodeURIComponent(employeeId) + '/revoke-all', payload);
    if (!isCount(data?.reclaimedCount)) throw new Error('The API did not confirm the license reclamation.');
    return data;
}

async function saveAllocation(path, payload, existingId) {
    const data = await mutate(path, payload);
    if (!Number.isSafeInteger(Number(data?.item?.id)) || Number(data.item.id) <= 0 ||
        (existingId != null && String(data.item.id) !== String(existingId))) {
        throw new Error('The API did not confirm the license change.');
    }
    return data.item;
}

export const licenseApi = {
    listAllocations,
    getAllocation,
    lookupAllocations,
    listBulkSources,
    previewBulkAllocation,
    confirmBulkAllocation,
    listBulkDepartments,
    listBulkEmployees,
    allocateEmployees,
    listExitQueue,
    revokeAll,
    allocate: payload => saveAllocation(allocationPath, payload),
    revoke: (id, payload) => saveAllocation(allocationPath + '/' + encodeURIComponent(id) + '/revoke', payload, id),
    reassign: (id, payload) => saveAllocation(allocationPath + '/' + encodeURIComponent(id) + '/reassign', payload),
};
