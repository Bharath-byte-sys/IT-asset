'use strict';

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { OrganizationRelationshipError, planOrganizationRelationships } = require("../src/scripts/organization-relationship-plan.js");
function row(excelRowNumber, divisionRaw, departmentRaw) {
    return {
        excelRowNumber,
        employeeCode: String(excelRowNumber).padStart(5, "0"),
        fullName: "Synthetic employee",
        workEmail: `synthetic+${excelRowNumber}@example.test`,
        divisionRaw,
        departmentRaw,
    };
}
function employeesFor(source, departmentIds = {}) {
    return source.map(({ excelRowNumber, employeeCode }) => ({
        id: 1000 + excelRowNumber,
        employee_code: employeeCode,
        department_id: departmentIds[excelRowNumber] ?? null,
    }));
}
const smallPower = "Power Engineering (S)";
const largePower = "Power Engineering (L)";
const research = "Research & Development";
test("suffixes all Power Engineering departments and preserves other divisions", () => {
    const divisions = [
        { id: 14, division_name: smallPower },
        { id: 8, division_name: largePower },
        { id: 22, division_name: "Other Engineering" },
    ];
    const source = [
        row(2, "Other Engineering", research),
        row(3, smallPower, research),
        row(4, largePower, research),
        row(5, smallPower, "Research and Development"),
    ];
    const departments = [
        { id: 91, department_name: research, division_id: null },
        { id: 92, department_name: "Research and Development", division_id: null },
    ];
    const { mappings, assignments, unresolvedRows } = planOrganizationRelationships(source, divisions, departments, employeesFor(source));
    assert.deepEqual(unresolvedRows, []);
    assert.equal(mappings.length, 4);
    const targets = new Map(assignments.map(({ excelRowNumber, target }) => [excelRowNumber, target]));
    assert.equal(targets.get(2)?.departmentName, research);
    assert.equal(targets.get(3)?.departmentName, research + " (S)");
    assert.equal(targets.get(4)?.departmentName, research + " (L)");
    assert.equal(targets.get(5)?.departmentName, "Research and Development (S)");
    assert.equal(targets.get(2)?.divisionId, 22);
    assert.equal(targets.get(3)?.divisionId, 14);
    assert.equal(targets.get(4)?.divisionId, 8);
    assert.equal(targets.get(5)?.divisionId, 14);
    assert.equal(targets.get(4)?.departmentId, 91);
    assert.equal(targets.get(4)?.action, "reuse");
    assert.equal(targets.get(3)?.action, "insert");
    assert.equal(targets.get(2)?.action, "insert");
    assert.equal(targets.get(5)?.departmentId, 92);
});
test("reuses a global department once in the lowest matching division and scopes the other copies", () => {
    const source = [
        row(2, "Field", "Training"),
        row(3, "Operations", "Training"),
        row(4, "Field", "Training"),
    ];
    const divisions = [
        { id: 19, division_name: "Field" },
        { id: 5, division_name: "Operations" },
    ];
    const departments = [{ id: 91, department_name: "Training", division_id: null }];
    const { mappings, assignments, unresolvedRows } = planOrganizationRelationships(source, divisions, departments, employeesFor(source));
    assert.deepEqual(unresolvedRows, []);
    assert.deepEqual([...mappings].sort((first, second) => first.divisionId - second.divisionId), [
        {
            divisionId: 5,
            divisionName: "Operations",
            sourceDepartment: "Training",
            departmentName: "Training",
            departmentId: 91,
            previousDepartmentName: "Training",
            previousDivisionId: null,
            action: "reuse",
            employeeCount: 1,
        },
        {
            divisionId: 19,
            divisionName: "Field",
            sourceDepartment: "Training",
            departmentName: "Training",
            departmentId: null,
            previousDepartmentName: null,
            previousDivisionId: null,
            action: "insert",
            employeeCount: 2,
        },
    ]);
    assert.deepEqual(assignments.map(({ employeeId, target, alreadyAssigned }) => [employeeId, target.divisionId, alreadyAssigned]).sort(), [[1002, 19, false], [1003, 5, false], [1004, 19, false]].sort());
});
test("accepts a completed plan without new writes and leaves blank-division rows unlinked", () => {
    const source = [
        row(2, smallPower, research),
        row(3, largePower, research),
        row(127, null, research),
    ];
    const divisions = [
        { id: 1, division_name: smallPower },
        { id: 2, division_name: largePower },
    ];
    const departments = [
        { id: 91, department_name: research + " (S)", division_id: 1 },
        { id: 92, department_name: research + " (L)", division_id: 2 },
    ];
    const { mappings, assignments, unresolvedRows } = planOrganizationRelationships(source, divisions, departments, employeesFor(source, { 2: 91, 3: 92 }));
    assert.deepEqual(unresolvedRows, [127]);
    assert.deepEqual(mappings.map(({ action }) => action), ["existing", "existing"]);
    assert.deepEqual(assignments.map(({ excelRowNumber, target, alreadyAssigned }) => [excelRowNumber, target.departmentId, alreadyAssigned])
        .sort(), [[2, 91, true], [3, 92, true]].sort());
});
test("refuses an employee's conflicting preexisting department assignment", () => {
    const source = [
        row(2, "Operations", "Training"),
        row(3, "Field", "Training"),
    ];
    const divisions = [
        { id: 1, division_name: "Operations" },
        { id: 2, division_name: "Field" },
    ];
    const departments = [
        { id: 91, department_name: "Training", division_id: 1 },
        { id: 92, department_name: "Training", division_id: 2 },
    ];
    assert.throws(() => planOrganizationRelationships(source, divisions, departments, employeesFor(source, { 2: 92, 3: 92 })), OrganizationRelationshipError);
});
test("refuses an existing department relationship with no source counterpart", () => {
    const source = [
        row(2, "Operations", "Training"),
        row(3, "Field", "Training"),
        row(4, "Engineering", "Testing"),
    ];
    const divisions = [
        { id: 1, division_name: "Operations" },
        { id: 2, division_name: "Field" },
        { id: 3, division_name: "Engineering" },
    ];
    const departments = [
        { id: 91, department_name: "Training", division_id: 1 },
        { id: 92, department_name: "Training", division_id: 2 },
        { id: 93, department_name: "Training", division_id: 3 },
        { id: 94, department_name: "Testing", division_id: 3 },
    ];
    assert.throws(() => planOrganizationRelationships(source, divisions, departments, employeesFor(source)), OrganizationRelationshipError);
});
test("refuses duplicate global rows for a single source department", () => {
    const source = [row(2, "Operations", "Training")];
    const divisions = [{ id: 1, division_name: "Operations" }];
    const departments = [
        { id: 91, department_name: "Training", division_id: null },
        { id: 92, department_name: "Training", division_id: null },
    ];
    assert.throws(() => planOrganizationRelationships(source, divisions, departments, employeesFor(source)), OrganizationRelationshipError);
});
test("refuses an unscoped department name with no nonblank source division", () => {
    const source = [row(127, null, "Unassigned")];
    const departments = [{ id: 93, department_name: "Unassigned", division_id: null }];
    assert.throws(() => planOrganizationRelationships(source, [], departments, employeesFor(source)), OrganizationRelationshipError);
});

test("reuses each legacy ID only once and repairs spaced and unspaced suffixes in a scoped division", () => {
    const source = [row(2, smallPower, "Business Centre"), row(3, largePower, "Business Centre")];
    const divisions = [{ id: 2, division_name: smallPower }, { id: 3, division_name: largePower }];
    const departments = [
        { id: 61, department_name: "Business Centre", division_id: null },
        { id: 65, department_name: "Business Centre(L) (L)", division_id: 3 },
    ];
    const plan = planOrganizationRelationships(source, divisions, departments, employeesFor(source, { 3: 65 }));
    assert.deepEqual(plan.mappings.map(target => [target.departmentName, target.departmentId, target.action]), [
        ['Business Centre (S)', 61, 'reuse'], ['Business Centre (L)', 65, 'rename'],
    ]);
    assert.equal(plan.assignments[1].alreadyAssigned, true);
});

test("rejects a workbook department bearing another engineering division's suffix", () => {
    const source = [row(2, smallPower, "Sales (L)")];
    assert.throws(
        () => planOrganizationRelationships(source, [{ id: 2, division_name: smallPower }], [], employeesFor(source)),
        /conflicting Power Engineering suffix/
    );
});
