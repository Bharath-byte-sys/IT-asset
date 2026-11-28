const readSortField = {
    buh: employee => employee.buh?.buhName,
    division: employee => employee.division?.divisionName,
    department: employee => employee.department?.departmentName,
    reportingManager: employee => employee.reportingManager?.fullName,
};
const compare = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function employeeDirectoryFixture(people, actions = {}, params = {}) {
    const items = people.map(employee => ({
        ...employee,
        employmentStatus: employee.employmentStatus ?? (employee.exitDate ? 'exited' : employee.isActive ? 'active' : 'inactive'),
    }));
    const summary = { total: items.length, active: 0, inactive: 0, exited: 0 };
    for (const employee of items) summary[employee.employmentStatus]++;
    const query = params.q?.toLowerCase();
    const filtered = items.filter(employee => (!params.status || employee.employmentStatus === params.status)
        && (!query || [employee.fullName, employee.employeeCode, employee.workEmail].some(value => value?.toLowerCase().includes(query)))
        && ['buh', 'division', 'department'].every(key => !params[key + 'Id'] || String(employee[key]?.id) === String(params[key + 'Id'])));
    const pageSize = Number(params.pageSize) || Math.max(1, filtered.length);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const page = Math.max(1, Math.min(totalPages, Number(params.page) || 1));
    if (params.sort) {
        const sortValue = readSortField[params.sort] ?? (employee => employee[params.sort]);
        const dir = params.direction === 'desc' ? -1 : 1;
        filtered.sort((left, right) => dir * compare.compare(sortValue(left) ?? '', sortValue(right) ?? '') || left.id - right.id);
    }
    return { items: filtered.slice((page - 1) * pageSize, page * pageSize), actions, summary,
        pagination: { page, pageSize, total: filtered.length, totalPages } };
}
