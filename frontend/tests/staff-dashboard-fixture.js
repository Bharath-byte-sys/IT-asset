export const staffDashboardGrants = {
    admin: ['dashboard.admin.view', 'users.manage', 'roles.manage', 'settings.manage', 'employees.view',
        'requests.monitor', 'licenses.view', 'licenses.allocate', 'licenses.revoke'],
    it_manager: ['dashboard.it_manager.view', 'subscriptions.view', 'subscriptions.create', 'subscriptions.update',
        'requests.submit', 'licenses.view', 'licenses.allocate', 'licenses.revoke', 'reports.view'],
    business_user: ['dashboard.business_user.view'],
};

const liveLicense = {
    status: 'ready', activePools: 2, purchased: 14, assigned: 9, pending: 2, occupied: 11, available: 3,
    utilization: 64.29, unallocatedPercentage: 21.43,
};

export function staffDashboardFixture(options = {}) {
    const license = { ...liveLicense, ...options.license };
    const asOf = '2026-11-27';
    return {
        asOf,
        filters: { from: '2026-01-01', to: asOf, ...options.filters },
        filterOptions: {
            financialYearStartMonth: 4,
            financialYears: ['2026-27', '2025-26'],
            calendarYears: [2025, 2026],
            buhs: [{ id: 7, name: 'Fixture BUH' }, { id: 10, name: 'Second BUH' }],
            divisions: [{ id: 8, name: 'Fixture Division', buhId: 7 }, { id: 11, name: 'Second Division', buhId: 10 }],
            departments: [{ id: 9, name: 'Fixture Department', divisionId: 8 }, { id: 12, name: 'Second Department', divisionId: 11 }],
            vendors: [{ id: 1, name: 'Fixture Supplier' }],
            statuses: ['active', 'draft', 'expired'],
        },
        operational: { status: 'ready', activeVendors: 19, activeSubscriptions: 1,
            renewalsDue30: 1, expiredSubscriptions: 2, ...options.operational, license },
        financial: { status: 'ready',
            recurringByCurrency: [{ currency: 'INR', contractualRecurringCost: '10000.00',
                monthlyEquivalentCost: '10000.00', annualizedRecurringCost: '120000.00' }],
            invoiceByCurrency: [], invoicePeriod: { from: '2026-11-01', to: asOf },
            oneTimeByCurrency: [], forecastByCurrency: [], unusedLicenseByCurrency: [],
            missingPeriodCount: 0, excludedDemoCount: 0, ...options.financial,
        },
        charts: {
            expenditure: { status: 'empty', monthly: [], buhs: [], divisions: [], departments: [], vendors: [],
                categories: [], byCurrency: [], ...options.expenditure },
            license: { ...license, items: [{ ...license, subscriptionId: 20, subscriptionName: 'Fixture Software' }] },
            renewals: { status: 'ready', items: [{ subscriptionId: 20, subscriptionName: 'Fixture Software',
                vendorName: 'Fixture Supplier', renewalDate: '2026-12-03', daysUntilRenewal: 6, renewalStatus: 'upcoming' }] },
        },
    };
}
