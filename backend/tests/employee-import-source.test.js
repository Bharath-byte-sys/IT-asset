'use strict';

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtemp, readFile, rm, rmdir } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { Workbook } = require("exceljs");
const { EXPECTED_EMPLOYEE_COUNT, readEmployeeSource } = require("../src/scripts/employee-import-source.js");
const WORKBOOK_FILENAME = "synthetic-employees.xlsx";
async function writeWorkbook(t, changeWorksheet) {
    const directory = await mkdtemp(join(tmpdir(), "asset-employee-import-"));
    const filePath = join(directory, WORKBOOK_FILENAME);
    t.after(async () => {
        await rm(filePath, { force: true });
        await rmdir(directory);
    });
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet("All Employees Master Data");
    worksheet.addRow(["Employee Number", "Full Name", "Work Email", "Devision", "Department"]);
    for (let number = 1; number <= EXPECTED_EMPLOYEE_COUNT; number += 1) {
        worksheet.addRow([
            String(number).padStart(5, "0"),
            number === 1 ? "  Synthetic e\u0301 Name  " : `Synthetic Name ${number}`,
            `Synthetic+${number}@Example.test`,
            number === EXPECTED_EMPLOYEE_COUNT ? null : `Division ${number % 2}`,
            ` Department ${number % 3} `,
        ]);
    }
    changeWorksheet?.(worksheet);
    await workbook.xlsx.writeFile(filePath);
    return filePath;
}
test("preserves the original text and checksum and reports the missing division", async (t) => {
    const filePath = await writeWorkbook(t);
    const original = await readFile(filePath);
    const source = await readEmployeeSource(filePath);
    assert.equal(source.filename, WORKBOOK_FILENAME);
    assert.equal(source.sha256, createHash("sha256").update(original).digest("hex"));
    assert.deepEqual(await readFile(filePath), original);
    assert.deepEqual(source.issues, []);
    assert.equal(source.rowsFound, 126);
    assert.equal(source.rows.length, 126);
    assert.equal(source.uniqueEmployeeCodes, 126);
    assert.equal(source.uniqueWorkEmails, 126);
    assert.equal(source.distinctDivisions, 2);
    assert.equal(source.distinctDivisionDepartments, 6);
    assert.deepEqual(source.missingDivisionRows, [127]);
    assert.deepEqual(source.missingDepartmentRows, []);
    assert.deepEqual(source.rows[0], {
        excelRowNumber: 2,
        employeeCode: "00001",
        fullName: "  Synthetic e\u0301 Name  ",
        workEmail: "Synthetic+1@Example.test",
        divisionRaw: "Division 1",
        departmentRaw: " Department 1 ",
    });
    assert.equal(source.rows.at(-1)?.excelRowNumber, 127);
    assert.equal(source.rows.at(-1)?.divisionRaw, null);
});
test("preserves present empty strings and spaces in optional columns", async (t) => {
    const filePath = await writeWorkbook(t, (worksheet) => {
        worksheet.getCell("D126").value = "";
        worksheet.getCell("E126").value = "   ";
    });
    const source = await readEmployeeSource(filePath);
    assert.deepEqual(source.issues, []);
    assert.deepEqual(source.missingDivisionRows, [126, 127]);
    assert.deepEqual(source.missingDepartmentRows, [126]);
    assert.equal(source.rows[124].divisionRaw, "");
    assert.equal(source.rows[124].departmentRaw, "   ");
    assert.equal(source.rows[125].divisionRaw, null);
});
test("reports duplicate values, unsupported types, lengths and extra cells by row and field", async (t) => {
    const filePath = await writeWorkbook(t, (worksheet) => {
        worksheet.getCell("A3").value = worksheet.getCell("A2").value;
        worksheet.getCell("C4").value = worksheet.getCell("C2").value;
        worksheet.getCell("A5").value = 5;
        worksheet.getCell("C6").value = "synthetic@example.test ";
        worksheet.getCell("D7").value = { formula: '"Division 1"', result: "Division 1" };
        worksheet.getCell("E8").value = true;
        worksheet.getCell("F9").value = "Unexpected column";
        worksheet.getCell("B10").value = " ";
        worksheet.getCell("A11").value = "x".repeat(41);
        worksheet.getCell("B12").value = "🌱".repeat(201);
        worksheet.getCell("C13").value = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}`;
        worksheet.getCell("B14").value = "🌱".repeat(200);
        worksheet.spliceRows(127, 1);
    });
    const source = await readEmployeeSource(filePath);
    assert.equal(source.rowsFound, 125);
    assert.deepEqual(source.issues.map(({ row, field }) => [row, field]).sort(), [
        [0, "employee rows"],
        [2, "Employee Number"],
        [2, "Work Email"],
        [3, "Employee Number"],
        [4, "Work Email"],
        [5, "Employee Number"],
        [6, "Work Email"],
        [7, "Devision"],
        [8, "Department"],
        [9, "F9"],
        [10, "Full Name"],
        [11, "Employee Number"],
        [12, "Full Name"],
        [13, "Work Email"],
    ].sort());
});
test("requires the exact worksheet and exact header spelling", async (t) => {
    const wrongSheet = await writeWorkbook(t, (worksheet) => {
        worksheet.name = "All Employees Master Data Copy";
    });
    const wrongHeader = await writeWorkbook(t, (worksheet) => {
        worksheet.getCell("D1").value = "Division";
        worksheet.getCell("F1").value = "Extra heading";
    });
    const sheetResult = await readEmployeeSource(wrongSheet);
    const headerResult = await readEmployeeSource(wrongHeader);
    assert.deepEqual(sheetResult.issues.map(({ row, field }) => [row, field]), [[1, "worksheet"]]);
    assert.deepEqual(headerResult.issues.map(({ row, field }) => [row, field]), [[1, "Devision"], [1, "F1"]]);
    assert.equal(headerResult.rowsFound, 126);
    assert.deepEqual(headerResult.rows, []);
});
