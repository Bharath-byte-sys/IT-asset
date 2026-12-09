import { expect, it } from 'vitest';
import { changeDashboardFilter, dashboardQuery } from '../src/modules/dashboard/staff-dashboard-filters.js';

it('choosing a financial year clears the calendar year and month', () => {
    const next = changeDashboardFilter({ calendarYear: '2026', month: '5', buhId: '7' }, 'financialYear', '2026-27');
    expect(next).toEqual({ calendarYear: '', month: '', buhId: '7', financialYear: '2026-27' });
    expect(dashboardQuery(next).toString()).toBe('financialYear=2026-27&buhId=7');
});

it('choosing a calendar year or month clears the financial year', () => {
    expect(changeDashboardFilter({ financialYear: '2026-27' }, 'calendarYear', '2026').financialYear).toBe('');
    expect(changeDashboardFilter({ financialYear: '2026-27' }, 'month', '4').financialYear).toBe('');
    expect(changeDashboardFilter({ financialYear: '2026-27' }, 'month', '').financialYear).toBe('2026-27');
});
