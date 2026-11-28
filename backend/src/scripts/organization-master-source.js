'use strict';

function isNonblankName(value) {
    return value !== null && /\S/u.test(value);
}
function deriveOrganizationNames(rows) {
    const divisions = new Set();
    const departments = new Set();
    const divisionDepartments = new Set();
    const missingDivisionRows = [];
    for (const { excelRowNumber, divisionRaw, departmentRaw } of rows) {
        const department = isNonblankName(departmentRaw) ? departmentRaw : null;
        if (department !== null) {
            departments.add(department);
        }
        if (!isNonblankName(divisionRaw)) {
            missingDivisionRows.push(excelRowNumber);
            continue;
        }
        divisions.add(divisionRaw);
        if (department !== null) {
            divisionDepartments.add(JSON.stringify([divisionRaw, department]));
        }
    }
    return {
        divisions: [...divisions],
        departments: [...departments],
        divisionDepartmentCount: divisionDepartments.size,
        missingDivisionRows,
    };
}

module.exports = {
  deriveOrganizationNames,
};
