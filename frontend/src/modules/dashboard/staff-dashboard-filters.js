import { dashboardSlugs } from '../../api/dashboard.api.js';

const cohortFields = ['buhId', 'divisionId', 'departmentId', 'vendorId'];
const dashboardFields = ['financialYear', 'calendarYear', 'month', ...cohortFields, 'status'];
export function dashboardQuery(values) {
    const params = new URLSearchParams();
    for (const key of dashboardFields) {
        const value = values instanceof URLSearchParams ? values.get(key) : values[key];
        if (value != null && value !== '') params.set(key, value);
    }
    return params;
}

export function changeDashboardFilter(filters, key, value) {
    const next = { ...filters, [key]: value };
    if (key === 'buhId') next.divisionId = '';
    if (key === 'buhId' || key === 'divisionId') next.departmentId = '';
    // A financial year and a calendar year or month describe different periods, so choosing one clears the other.
    if (key === 'financialYear' && value) { next.calendarYear = ''; next.month = ''; }
    if ((key === 'calendarYear' || key === 'month') && value) next.financialYear = '';
    return next;
}

export function getDashboardDestinations(role, filters, capabilities) {
    const home = '/dashboard/' + dashboardSlugs[role];
    const isAdmin = role === 'admin';
    const hasSubscriptions = isAdmin || capabilities.includes('subscriptions.view');
    const hasLicenses = capabilities.includes('licenses.view');
    const hasReports = isAdmin || capabilities.includes('reports.view');
    const cohort = Object.fromEntries(cohortFields.flatMap(key => filters[key] == null ? [] : [[key, filters[key]]]));
    function destination(path, params, permitted = true) {
        if (!permitted) return null;
        const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null && value !== ''));
        return home + path + (query.size ? '?' + query : '');
    }
    const subscriptionFilters = { ...cohort, subscriptionStatus: filters.status };
    return {
        vendors: destination(isAdmin ? '/vendors-products/vendors' : '/vendors', {
            ...subscriptionFilters, status: 'active',
        }, hasSubscriptions),
        subscriptions: filters.status && filters.status !== 'active' ? null
            : destination('/subscriptions', { ...cohort, status: 'active' }, hasSubscriptions),
        draftSubscriptions: destination('/subscriptions', { ...cohort, status: 'draft' }, isAdmin),
        pools: destination('/licenses/pools', { ...subscriptionFilters, eligibility: 'operational' }, hasLicenses),
        allocations: destination('/licenses/allocations', { ...subscriptionFilters, status: 'allocated', portfolio: true }, hasLicenses),
        renewals: filters.status && filters.status !== 'active' ? null
            : destination('/subscriptions/renewals', { ...cohort, status: 'active', days: 30, portfolio: true }, hasSubscriptions),
        schedule: destination('/subscriptions/renewals', { ...cohort, status: filters.status ?? 'active', portfolio: true }, hasSubscriptions),
        expired: filters.status && filters.status !== 'expired' ? null
            : destination('/subscriptions', { ...cohort, status: 'expired' }, hasSubscriptions),
        report(type, scope = {}) {
            return destination('/reports', {
                report: type,
                from: filters.from,
                to: filters.to,
                ...cohort,
                ...scope,
                status: filters.status,
            }, hasReports);
        },
    };
}
