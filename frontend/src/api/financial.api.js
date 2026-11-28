import { apiClient } from './client.js';

export async function getFinancialDetails({ subscriptionId, poolId, signal, month }) {
    const isPool = poolId != null;
    const id = isPool ? poolId : subscriptionId;
    const path = (isPool ? '/licenses/pools/' : '/subscriptions/') + encodeURIComponent(id) + '/financial';
    const { data } = await apiClient.get(path, {
        signal,
        ...(month && { params: { month, recognitionMethod: 'calendar_days' } }),
    });
    if (String(isPool ? data?.poolId : data?.subscriptionId) !== String(id)
        || !Array.isArray(data?.history) || !Array.isArray(data?.invoiceTotals)) {
        throw new Error('The API did not return the requested financial details.');
    }
    return data;
}
