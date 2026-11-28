import { apiClient } from "./client.js";
export const dashboardSlugs = {
    admin: 'admin',
    it_manager: 'it-manager',
    business_user: 'business-user',
};
export async function getDashboard(role, signal) {
    return (await apiClient.get('/dashboards/' + dashboardSlugs[role], { signal, params: { view: 'access' } })).data;
}

export async function getStaffDashboardOverview(role, search, signal) {
    const path = '/dashboards/' + dashboardSlugs[role] + '/overview';
    const { data } = await apiClient.get(search ? path + '?' + search : path, { signal });
    if (!data?.asOf || !data.filterOptions || !data.filters || !data.operational || !data.financial || !data.charts) {
        throw new Error('The API returned an invalid staff dashboard.');
    }
    return data;
}

const businessUserPath = '/dashboards/' + dashboardSlugs.business_user;

export async function getBusinessUserScope(signal) {
    const { data } = await apiClient.get(businessUserPath + '/scope', { signal });
    const validGrants = Array.isArray(data?.grants) && data.grants.length > 0 &&
        data.grants.every(grant => ['buh', 'division', 'department'].includes(grant.level) &&
            grant.id != null && Boolean(grant.name));
    const legacyBuh = data?.headName && data?.buh?.name;
    if ((!validGrants && !legacyBuh) || !Array.isArray(data.divisions) || !Array.isArray(data.departments))
        throw new Error('The API returned invalid organization scope.');
    return data;
}

export async function getBusinessUserReport(filters, signal) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
        if (value) query.set(key, value);
    }
    const path = businessUserPath + '/report';
    const { data } = await apiClient.get(query.size ? path + '?' + query : path, { signal });
    if (!data?.expenditure || !data?.activeSubscriptions)
        throw new Error('The API returned an invalid report.');
    return data;
}
