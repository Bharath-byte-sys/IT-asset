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

function validExpenditureSeries(rows, series, allowUnassigned) {
    return Array.isArray(rows) && rows.every(row => {
        if (!isCurrency(row?.currency) || !isMoney(row.amount)) return false;
        if (series === 'monthly') return typeof row.month === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(row.month);
        if (row.id != null) return row.name == null || typeof row.name === 'string';
        return allowUnassigned && typeof row.name === 'string' && Boolean(row.name.trim());
    });
}

function validExpenditure(expenditure, includeUnassignedDepartments = false) {
    const unassigned = includeUnassignedDepartments ? ['buhs', 'divisions', 'departments'] : ['buhs', 'divisions'];
    return ['ready', 'empty', 'forbidden'].includes(expenditure?.status)
        && expenditureSeries.every(key => validExpenditureSeries(expenditure[key], key, unassigned.includes(key)));
}

export async function getStaffDashboardOverview(role, search, signal) {
    const path = '/dashboards/' + dashboardSlugs[role] + '/overview';
    const { data } = await apiClient.get(search ? path + '?' + search : path, { signal });
    if (!data?.asOf || !data.filterOptions || !data.filters || !data.operational || !data.financial || !data.charts) {
        throw new Error('The API returned an invalid staff dashboard.');
    }
    const expenditure = data.charts.expenditure;
    if (!validExpenditure(expenditure, expenditure?.source === 'sample')) {
        throw new Error('The API returned invalid approved expenses data.');
    }
    if (Object.hasOwn(expenditure, 'directVendors') && !validExpenditureSeries(expenditure.directVendors, 'vendors', false)) {
        throw new Error('The API returned invalid vendor billing data.');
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
    // Demonstration figures come only from the dedicated fixture environment and must stay separate and labelled.
    if (data.demoExpenditure != null && (!['demo', 'sample'].includes(data.demoExpenditure.source) || !data.demoExpenditure.label
        || !validExpenditure(data.demoExpenditure)))
        throw new Error('The API returned invalid demonstration data.');
    return data;
}

const isCount = value => Number.isSafeInteger(value) && value >= 0;
const validMoneyRows = rows => Array.isArray(rows) && rows.every(row => isCurrency(row?.currency) && isMoney(row.amount));
const assetCountKeys = ['totalAssets', 'assignedAssets', 'availableAssets', 'underRepairAssets'];

function validAssetSummary(summary) {
    const { kpis, charts, reports } = summary ?? {};
    return kpis && assetCountKeys.every(key => isCount(kpis[key]))
        && isCount(kpis.warrantyExpiringSoon) && isCount(kpis.warrantyNotRecorded)
        && validMoneyRows(kpis.procurementCost)
        && ['available', 'not_available'].includes(kpis.netBookValue?.status) && validMoneyRows(kpis.netBookValue.amounts)
        && charts && ['categories', 'departments', 'divisions', 'acquisitionTrend', 'warrantyExpiryTrend']
            .every(key => Array.isArray(charts[key]) && charts[key].every(row => isCount(row?.count)))
        && validMoneyRows(charts.monthlyProcurement) && validMoneyRows(charts.maintenanceExpenditure)
        && reports && ['employeeAllocation', 'departmentInventory', 'divisionInventory', 'buhInventory', 'procurement', 'assets']
            .every(key => Array.isArray(reports[key]));
}

function validAssetReport(data) {
    return ['ready', 'empty'].includes(data?.status) && typeof data.asOf === 'string' && isCount(data.warrantyWarningDays)
        && validAssetSummary(data.operational) && validAssetSummary(data.official)
        && data.operational.reports.assets.length === data.operational.kpis.totalAssets
        && data.official.reports.assets.every(asset => asset?.isSample === false)
        && data.sample && assetCountKeys.every(key => isCount(data.sample.counts?.[key]))
        && Array.isArray(data.sample.assets) && data.sample.assets.every(asset => asset?.isSample === true);
}

export async function getBusinessUserPhysicalAssets(filters, signal) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
        if (value) query.set(key, value);
    }
    const path = businessUserPath + '/physical-assets';
    const { data } = await apiClient.get(query.size ? path + '?' + query : path, { signal });
    if (!validAssetReport(data))
        throw new Error('The API returned an invalid physical asset report.');
    return data;
}

// Phase 1 SAMPLE scenarios restricted to the signed-in BUH's organization (read-only, labelled SAMPLE in the UI).
export async function getBusinessUserSampleScenarios(signal) {
    const { data } = await apiClient.get('/dashboards/business-user/demo-preview', { signal });
    if (data?.dataClass !== 'DEMO' || typeof data.available !== 'boolean' || !Array.isArray(data.scenarios)
        || !data.scenarios.every(item => Array.isArray(item.lines) && Array.isArray(item.months) && item.subscription && item.organization)) {
        throw new Error('The API did not return valid sample scenarios.');
    }
    return data;
}
