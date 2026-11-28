'use strict';

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { deriveOrganizationNames } = require("../src/scripts/organization-master-source.js");
function sourceRow(excelRowNumber, divisionRaw, departmentRaw) {
    return {
        excelRowNumber,
        employeeCode: String(excelRowNumber),
        fullName: "Synthetic employee",
        workEmail: `synthetic+${excelRowNumber}@example.test`,
        divisionRaw,
        departmentRaw,
    };
}
test("deduplicates only identical names and preserves the original text", () => {
    const firstSpelling = " Caf\u00e9 ";
    const secondSpelling = " Cafe\u0301 ";
    const names = deriveOrganizationNames([
        sourceRow(2, firstSpelling, "Quality"),
        sourceRow(3, secondSpelling, "Quality"),
        sourceRow(4, firstSpelling, "Quality"),
        sourceRow(5, firstSpelling, " quality "),
    ]);
    assert.deepEqual(names, {
        divisions: [firstSpelling, secondSpelling],
        departments: ["Quality", " quality "],
        divisionDepartmentCount: 3,
        missingDivisionRows: [],
    });
});
test("keeps names even when the other organization cell is blank", () => {
    const names = deriveOrganizationNames([
        sourceRow(5, "Payroll", null),
        sourceRow(6, "Information Technology", "\t"),
        sourceRow(7, "  ", "Casual Staff"),
        sourceRow(8, "", ""),
        sourceRow(127, null, "Internal Services"),
    ]);
    assert.deepEqual(names, {
        divisions: ["Payroll", "Information Technology"],
        departments: ["Casual Staff", "Internal Services"],
        divisionDepartmentCount: 0,
        missingDivisionRows: [7, 8, 127],
    });
});
test("counts exact division and department pairs even when names contain separators", () => {
    const names = deriveOrganizationNames([
        sourceRow(2, "A|B", "C"),
        sourceRow(3, "A", "B|C"),
        sourceRow(4, "A\u0000B", "C"),
        sourceRow(5, "A", "B\u0000C"),
        sourceRow(6, "A", "B|C"),
    ]);
    assert.equal(names.divisionDepartmentCount, 4);
    assert.deepEqual(names.divisions, ["A|B", "A", "A\u0000B"]);
    assert.deepEqual(names.departments, ["C", "B|C", "B\u0000C"]);
});
