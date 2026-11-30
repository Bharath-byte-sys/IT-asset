import { apiClient } from "./client.js";
export const dashboardSlugs = {
    admin: 'admin',
    it_manager: 'it-manager',
    business_user: 'business-user',
};
export async function getDashboard(role, signal) {
    return (await apiClient.get('/dashboards/' + dashboardSlugs[role], { signal, params: { view: 'access' } })).data;
}

const expenditureSeries = ['monthly', 'buhs', 'divisions', 'departments', 'vendors', 'categories'];
const isCurrency = value => typeof value === 'string' && /^[A-Z]{3}$/u.test(value);
const isMoney = value => typeof value === 'string' && /^-?\d+(?:\.\d{1,2})?$/u.test(value);

function validExpenditureSeries(rows, series) {
    return Array.isArray(rows) && rows.every(row => {
        if (!isCurrency(row?.currency) || !isMoney(row.amount)) return false;
        if (series === 'monthly') return typeof row.month === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(row.month);
        if (row.id != null) return row.name == null || typeof row.name === 'string';
        return ['buhs', 'divisions'].includes(series) && typeof row.name === 'string' && Boolean(row.name.trim());
    });
}

function validExpenditure(expenditure) {
    return ['ready', 'empty', 'forbidden'].includes(expenditure?.status)
        && expenditureSeries.every(key => validExpenditureSeries(expenditure[key], key));
}

export async function getStaffDashboardOverview(role, search, signal) {
    const path = '/dashboards/' + dashboardSlugs[role] + '/overview';
    const { data } = await apiClient.get(search ? path + '?' + search : path, { signal });
    if (!data?.asOf || !data.filterOptions || !data.filters || !data.operational || !data.financial || !data.charts) {
        throw new Error('The API returned an invalid staff dashboard.');
    }
    const expenditure = data.charts.expenditure;
    if (!validExpenditure(expenditure)) {
        throw new Error('The API returned invalid approved expenditure data.');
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
