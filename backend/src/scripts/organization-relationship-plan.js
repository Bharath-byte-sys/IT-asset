'use strict';

class OrganizationRelationshipError extends Error {
    constructor(message) {
        super(message);
        this.name = "OrganizationRelationshipError";
    }
}
function engineeringSuffix(division) {
    if (division === 'Power Engineering (S)') return 'S';
    if (division === 'Power Engineering (L)') return 'L';
    return null;
}

function engineeringDepartmentParts(name) {
    let base = name.trimEnd();
    const suffixes = new Set();
    let match;
    while ((match = /\s*\(([SL])\)$/iu.exec(base))) {
        suffixes.add(match[1].toUpperCase());
        base = base.slice(0, match.index).trimEnd();
    }
    return { base, suffixes };
}

function targetDepartmentName(division, department) {
    const suffix = engineeringSuffix(division);
    if (suffix === null) return department;
    const { base, suffixes } = engineeringDepartmentParts(department);
    if (!base.trim() || [...suffixes].some(existing => existing !== suffix)) {
        throw new OrganizationRelationshipError('Department has a conflicting Power Engineering suffix: ' + JSON.stringify(department) + '.');
    }
    return base + ' (' + suffix + ')';
}

function matchesDepartment(mapping, existingName) {
    const suffix = engineeringSuffix(mapping.divisionName);
    if (suffix === null) return mapping.sourceDepartment === existingName;
    const { base, suffixes } = engineeringDepartmentParts(existingName);
    return [...suffixes].every(existing => existing === suffix)
        && base + ' (' + suffix + ')' === mapping.departmentName;
}

function recordExistingDepartment(mapping, row, action) {
    mapping.departmentId = row.id;
    mapping.previousDepartmentName = row.department_name;
    mapping.previousDivisionId = row.division_id;
    mapping.action = action;
}
function departmentKey(divisionId, departmentName) {
    return JSON.stringify([divisionId, departmentName]);
}
function indexDivisions(divisions) {
    const byName = new Map();
    const ids = new Set();
    for (const division of divisions) {
        if (ids.has(division.id) || byName.has(division.division_name)) {
            throw new OrganizationRelationshipError("Duplicate division ID or name for " + JSON.stringify(division.division_name) + ".");
        }
        ids.add(division.id);
        byName.set(division.division_name, division);
    }
    return byName;
}
function indexEmployees(employees) {
    const byCode = new Map();
    const ids = new Set();
    for (const employee of employees) {
        if (ids.has(employee.id) || byCode.has(employee.employee_code)) {
            throw new OrganizationRelationshipError("Duplicate employee ID or code in the database.");
        }
        ids.add(employee.id);
        byCode.set(employee.employee_code, employee);
    }
    return byCode;
}
function matchDepartments(departments, mappings) {
    const ids = new Set();
    const unscoped = new Map();
    for (const department of departments) {
        const { id, department_name: name, division_id: divisionId } = department;
        if (ids.has(id)) {
            throw new OrganizationRelationshipError("Duplicate department ID for " + JSON.stringify(name) + ".");
        }
        ids.add(id);
        if (divisionId === null) {
            if (unscoped.has(name)) {
                throw new OrganizationRelationshipError("Duplicate unscoped department " + JSON.stringify(name) + ".");
            }
            unscoped.set(name, department);
            continue;
        }
        const matches = mappings.filter(mapping => mapping.divisionId === divisionId && matchesDepartment(mapping, name));
        if (matches.length !== 1) {
            throw new OrganizationRelationshipError("Unexpected or ambiguous scoped department " + JSON.stringify(name) + ".");
        }
        const [mapping] = matches;
        if (mapping.departmentId !== null) {
            throw new OrganizationRelationshipError("Duplicate scoped department " + JSON.stringify(name) + " in " + JSON.stringify(mapping.divisionName) + ".");
        }
        recordExistingDepartment(mapping, department, name === mapping.departmentName ? 'existing' : 'rename');
    }
    // Scope the most specific names first. Reuse a shared legacy ID only once.
    const candidates = [...unscoped].map(([name, department]) => ({
        department,
        mappings: mappings.filter(mapping => matchesDepartment(mapping, name)),
    })).sort((left, right) => left.mappings.length - right.mappings.length || left.department.id - right.department.id);
    for (const candidate of candidates) {
        // Mappings are ordered by division ID, after accounting for scoped records.
        const mapping = candidate.mappings.find(mapping => mapping.departmentId === null);
        if (mapping === undefined) {
            throw new OrganizationRelationshipError("No available division for unscoped department " + JSON.stringify(candidate.department.department_name) + ".");
        }
        recordExistingDepartment(mapping, candidate.department, 'reuse');
    }
}
function planOrganizationRelationships(source, divisions, departments, employees) {
    const divisionsByName = indexDivisions(divisions);
    const employeesByCode = indexEmployees(employees);
    const matchedRows = new Set();
    const targets = new Map();
    const resolved = [];
    const unresolvedRows = [];
    for (const { excelRowNumber, employeeCode, divisionRaw, departmentRaw } of source) {
        if (matchedRows.has(excelRowNumber)) {
            throw new OrganizationRelationshipError("Duplicate source Excel row " + excelRowNumber + ".");
        }
        matchedRows.add(excelRowNumber);
        const employee = employeesByCode.get(employeeCode);
        if (employee === undefined) {
            throw new OrganizationRelationshipError("No unmatched employee for Excel row " + excelRowNumber + ".");
        }
        employeesByCode.delete(employeeCode);
        const hasDivision = divisionRaw !== null && /\S/u.test(divisionRaw);
        const division = hasDivision ? divisionsByName.get(divisionRaw) : undefined;
        if (hasDivision && division === undefined) {
            throw new OrganizationRelationshipError("No exact division match for Excel row " + excelRowNumber + ".");
        }
        if (division === undefined || departmentRaw === null || !/\S/u.test(departmentRaw)) {
            if (employee.department_id !== null) {
                throw new OrganizationRelationshipError("Unresolved Excel row " + excelRowNumber + " already has a department assignment.");
            }
            unresolvedRows.push(excelRowNumber);
            continue;
        }
        const departmentName = targetDepartmentName(division.division_name, departmentRaw);
        const key = departmentKey(division.id, departmentName);
        let target = targets.get(key);
        if (target === undefined) {
            target = {
                divisionId: division.id,
                divisionName: division.division_name,
                sourceDepartment: departmentRaw,
                departmentName,
                departmentId: null,
                previousDepartmentName: null,
                previousDivisionId: null,
                action: "insert",
                employeeCount: 0,
            };
            targets.set(key, target);
        }
        else if (target.sourceDepartment !== departmentRaw) {
            throw new OrganizationRelationshipError("Multiple source departments map to " + JSON.stringify(departmentName) + " in "
                + JSON.stringify(division.division_name) + " at Excel row " + excelRowNumber + ".");
        }
        target.employeeCount += 1;
        resolved.push({ employee, excelRowNumber, target });
    }
    if (employeesByCode.size !== 0) {
        throw new OrganizationRelationshipError("The database contains employees with no matching source row.");
    }
    const mappings = [...targets.values()].sort((left, right) => left.divisionId - right.divisionId);
    matchDepartments(departments, mappings);
    const assignments = resolved.map(({ employee, excelRowNumber, target }) => {
        const alreadyAssigned = employee.department_id !== null;
        if (alreadyAssigned && employee.department_id !== target.departmentId) {
            throw new OrganizationRelationshipError("Conflicting department assignment for Excel row " + excelRowNumber + ".");
        }
        return { employeeId: employee.id, employeeCode: employee.employee_code, excelRowNumber, previousDepartmentId: employee.department_id, target, alreadyAssigned };
    });
    return { mappings, assignments, unresolvedRows };
}

module.exports = {
  OrganizationRelationshipError,
  planOrganizationRelationships,
};
