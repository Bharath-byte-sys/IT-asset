import { buhNameLabel } from './organizationPages.js';

const idOf = item => item?.id == null ? '' : String(item.id);
const fieldLabels = { buhId: 'BUH', divisionId: 'Division', departmentId: 'Department' };

export function employeeOrganizationIds({ buh, division, department } = {}) {
    return { buhId: idOf(buh), divisionId: idOf(division), departmentId: idOf(department) };
}

function departmentIds(department) {
    return employeeOrganizationIds({ ...department, department });
}

export function initialEmployeeOrganization({ departments, divisions, buhs }, defaults, employee) {
    if (employee) return employeeOrganizationIds(employee);
    const department = departments.find(item => idOf(item) === defaults.departmentId);
    if (department) return departmentIds(department);
    const division = divisions.find(item => idOf(item) === defaults.divisionId
        && (!defaults.buhId || idOf(item.buh) === defaults.buhId)
        && departments.some(department => idOf(department.division) === idOf(item)));
    if (division) return employeeOrganizationIds({ buh: division.buh, division });
    const buh = buhs.find(item => idOf(item) === defaults.buhId
        && departments.some(department => idOf(department.buh) === idOf(item)));
    return employeeOrganizationIds({ buh });
}

export function employeeOrganizationDestination(departments, selection) {
    return departments.find(department => {
        const ids = departmentIds(department);
        return ids.departmentId === selection.departmentId && ids.divisionId === selection.divisionId
            && ids.buhId === selection.buhId;
    });
}

function withCurrent(choices, current) {
    return current && !choices.some(item => idOf(item) === idOf(current)) ? [current, ...choices] : choices;
}

export function EmployeeOrganizationFields({ organization, employee, selection, onChange, disabled }) {
    const departments = withCurrent(organization.departments, employee?.department && {
        ...employee.department, buh: employee.buh, division: employee.division,
    });
    const divisions = withCurrent(organization.divisions, employee?.division && { ...employee.division, buh: employee.buh });
    const buhs = withCurrent(organization.buhs, employee?.buh);
    const availableBuhs = buhs.filter(buh => departments.some(department => idOf(department.buh) === idOf(buh))
        || idOf(employee?.buh) === idOf(buh));
    const availableDivisions = divisions.filter(division => (!selection.buhId || idOf(division.buh) === selection.buhId)
        && (departments.some(department => idOf(department.division) === idOf(division))
            || idOf(employee?.division) === idOf(division)));
    const availableDepartments = departments.filter(department => (!selection.buhId || idOf(department.buh) === selection.buhId)
        && (!selection.divisionId || idOf(department.division) === selection.divisionId));

    function choose(field, id) {
        if (field === 'buhId') {
            const division = availableDivisions.find(item => idOf(item) === selection.divisionId && idOf(item.buh) === id);
            onChange({ buhId: id, divisionId: idOf(division), departmentId: division ? selection.departmentId : '' });
        } else if (field === 'divisionId') {
            const division = availableDivisions.find(item => idOf(item) === id);
            const compatible = availableDepartments.some(item => idOf(item) === selection.departmentId && idOf(item.division) === id);
            onChange({ buhId: division ? idOf(division.buh) : selection.buhId, divisionId: id,
                departmentId: compatible ? selection.departmentId : '' });
        } else {
            const department = availableDepartments.find(item => idOf(item) === id);
            onChange(department ? departmentIds(department) : { ...selection, departmentId: '' });
        }
    }

    const fields = [
        ['buhId', availableBuhs, buhNameLabel],
        ['divisionId', availableDivisions, item => item.divisionName],
        ['departmentId', availableDepartments, item => [item.departmentName, item.division?.divisionName].filter(Boolean).join(' - ')],
    ];
    return <>
        {fields.map(([field, choices, labelFor]) => <label className="organization-field" key={field}>
            {fieldLabels[field]}
            <select value={selection[field]} disabled={disabled || !choices.length} required={!employee && field === 'departmentId'}
                onChange={event => choose(field, event.target.value)}>
                <option value="">Choose a {fieldLabels[field]}</option>
                {choices.map(item => <option key={item.id} value={idOf(item)}>{labelFor(item)}</option>)}
            </select>
        </label>)}
        {!disabled && !availableDepartments.length && <p role="status">No eligible departments match this organization.</p>}
    </>;
}
