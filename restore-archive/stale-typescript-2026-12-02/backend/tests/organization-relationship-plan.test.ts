import assert from "node:assert/strict";
import { test } from "node:test";
import type { EmployeeSourceRow } from "../src/scripts/employee-import-source";
import {
  OrganizationRelationshipError,
  planOrganizationRelationships,
} from "../src/scripts/organization-relationship-plan";

function row(
  excelRowNumber: number,
  divisionRaw: string | null,
  departmentRaw: string | null,
): EmployeeSourceRow {
  return {
    excelRowNumber,
    employeeCode: String(excelRowNumber).padStart(5, "0"),
    fullName: "Synthetic employee",
    workEmail: `synthetic+${excelRowNumber}@example.test`,
    divisionRaw,
    departmentRaw,
  };
}

function employeesFor(source: EmployeeSourceRow[], departmentIds: Record<number, number> = {}) {
  return source.map(({ excelRowNumber, employeeCode }) => ({
    id: 1000 + excelRowNumber,
    employee_code: employeeCode,
    department_id: departmentIds[excelRowNumber] ?? null,
  }));
}

const smallPower = "Power Engineering (S)";
const largePower = "Power Engineering (L)";
const research = "Research & Development";

test("renames the exact R&D name in the two Power Engineering divisions only", () => {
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

  const { mappings, assignments, unresolvedRows } = planOrganizationRelationships(
    source, divisions, departments, employeesFor(source),
  );

  assert.deepEqual(unresolvedRows, []);
  assert.equal(mappings.length, 4);
  const targets = new Map(assignments.map(({ excelRowNumber, target }) => [excelRowNumber, target]));
  assert.equal(targets.get(2)?.departmentName, research);
  assert.equal(targets.get(3)?.departmentName, research + "(S)");
  assert.equal(targets.get(4)?.departmentName, research + "(L)");
  assert.equal(targets.get(5)?.departmentName, "Research and Development");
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

  const { mappings, assignments, unresolvedRows } = planOrganizationRelationships(
    source, divisions, departments, employeesFor(source),
  );

  assert.deepEqual(unresolvedRows, []);
  assert.deepEqual(
    [...mappings].sort((first, second) => first.divisionId - second.divisionId),
    [
      {
        divisionId: 5,
        divisionName: "Operations",
        sourceDepartment: "Training",
        departmentName: "Training",
        departmentId: 91,
        action: "reuse",
        employeeCount: 1,
      },
      {
        divisionId: 19,
        divisionName: "Field",
        sourceDepartment: "Training",
        departmentName: "Training",
        departmentId: null,
        action: "insert",
        employeeCount: 2,
      },
    ],
  );
  assert.deepEqual(
    assignments.map(({ employeeId, target, alreadyAssigned }) => [employeeId, target.divisionId, alreadyAssigned]).sort(),
    [[1002, 19, false], [1003, 5, false], [1004, 19, false]].sort(),
  );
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
    { id: 91, department_name: research + "(S)", division_id: 1 },
    { id: 92, department_name: research + "(L)", division_id: 2 },
  ];

  const { mappings, assignments, unresolvedRows } = planOrganizationRelationships(
    source, divisions, departments, employeesFor(source, { 2: 91, 3: 92 }),
  );

  assert.deepEqual(unresolvedRows, [127]);
  assert.deepEqual(mappings.map(({ action }) => action), ["existing", "existing"]);
  assert.deepEqual(
    assignments.map(({ excelRowNumber, target, alreadyAssigned }) => [excelRowNumber, target.departmentId, alreadyAssigned])
      .sort(),
    [[2, 91, true], [3, 92, true]].sort(),
  );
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

  assert.throws(
    () => planOrganizationRelationships(source, divisions, departments, employeesFor(source, { 2: 92, 3: 92 })),
    OrganizationRelationshipError,
  );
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

  assert.throws(
    () => planOrganizationRelationships(source, divisions, departments, employeesFor(source)),
    OrganizationRelationshipError,
  );
});

test("refuses duplicate global rows for a single source department", () => {
  const source = [row(2, "Operations", "Training")];
  const divisions = [{ id: 1, division_name: "Operations" }];
  const departments = [
    { id: 91, department_name: "Training", division_id: null },
    { id: 92, department_name: "Training", division_id: null },
  ];

  assert.throws(
    () => planOrganizationRelationships(source, divisions, departments, employeesFor(source)),
    OrganizationRelationshipError,
  );
});

test("refuses an unscoped department name with no nonblank source division", () => {
  const source = [row(127, null, "Unassigned")];
  const departments = [{ id: 93, department_name: "Unassigned", division_id: null }];

  assert.throws(
    () => planOrganizationRelationships(source, [], departments, employeesFor(source)),
    OrganizationRelationshipError,
  );
});
