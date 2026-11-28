'use strict';

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { executeEmployeeImport, ImportValidationError, planEmployeeImport, verifyEmployeeIdentities, verifyEmployeeImport } = require("../src/scripts/employee-import-core.js");
const { EXPECTED_EMPLOYEE_COUNT } = require("../src/scripts/employee-import-source.js");
function employeeSource() {
    const rows = Array.from({ length: EXPECTED_EMPLOYEE_COUNT }, (_, index) => ({
        excelRowNumber: index + 2,
        employeeCode: String(index + 1).padStart(5, "0"),
        fullName: index === 0 ? "  Synthetic e\u0301 Name  " : "Synthetic Name " + (index + 1),
        workEmail: "Synthetic+" + (index + 1) + "@Example.test",
        divisionRaw: index === EXPECTED_EMPLOYEE_COUNT - 1 ? null : " Devision  ",
        departmentRaw: " Department  ",
    }));
    return {
        sha256: "a".repeat(64),
        filename: "synthetic.xlsx",
        rows,
        rowsFound: rows.length,
        issues: [],
        missingDivisionRows: [127],
        missingDepartmentRows: [],
        distinctDivisions: 1,
        distinctDivisionDepartments: 1,
        uniqueEmployeeCodes: rows.length,
        uniqueWorkEmails: rows.length,
    };
}
function memoryDatabase(initial = {}, options = {}) {
    let committed = structuredClone({
        employees: initial.employees ?? [],
        staging: initial.staging ?? [],
    });
    let stagingReads = 0;
    // Model case-insensitive lookups for the ASCII fixture keys. The planner
    // still receives original database strings and compares them exactly.
    function store(state) {
        return {
            async readEmployees(rows) {
                const matches = rows.flatMap((row) => state.employees
                    .filter((employee) => employee.employee_code.toLowerCase() === row.employeeCode.toLowerCase()
                    || employee.work_email.toLowerCase() === row.workEmail.toLowerCase())
                    .map((employee) => ({ ...employee, excel_row_number: row.excelRowNumber })));
                return { total: state.employees.length, matches, duplicateIssues: [] };
            },
            async readStaging(hash) {
                stagingReads += 1;
                return state.staging.filter((row) => row.source_file_hash === hash);
            },
            async insertEmployees(rows) {
                state.employees.push(...structuredClone(rows));
            },
            async insertStaging(rows) {
                options.beforeStagingWrite?.(state);
                state.staging.push(...structuredClone(rows));
                options.afterStagingWrite?.(state);
            },
        };
    }
    return {
        snapshot: () => structuredClone(committed),
        reader: () => store(committed),
        stagingReadCount: () => stagingReads,
        async transaction(callback) {
            const draft = structuredClone(committed);
            const result = await callback(store(draft));
            committed = draft;
            return result;
        },
    };
}
test("a dry-run plan maps original fields without changing employees or staging", async () => {
    const source = employeeSource();
    const database = memoryDatabase();
    const plan = await planEmployeeImport(source, database.reader(), false);
    assert.deepEqual(plan.issues, []);
    assert.equal(plan.total, 0);
    assert.equal(plan.employeesToInsert.length, EXPECTED_EMPLOYEE_COUNT);
    assert.equal(plan.stagingToInsert.length, EXPECTED_EMPLOYEE_COUNT);
    assert.deepEqual(plan.employeesToInsert, source.rows);
    assert.deepEqual(plan.stagingToInsert[0], {
        source_file_hash: source.sha256,
        source_filename: source.filename,
        excel_row_number: 2,
        employee_code: "00001",
        full_name: "  Synthetic e\u0301 Name  ",
        work_email: "Synthetic+1@Example.test",
        division_raw: " Devision  ",
        department_raw: " Department  ",
    });
    assert.equal(plan.stagingToInsert.at(-1)?.excel_row_number, 127);
    assert.equal(plan.stagingToInsert.at(-1)?.division_raw, null);
    assert.equal(database.stagingReadCount(), 0);
    assert.deepEqual(database.snapshot(), { employees: [], staging: [] });
});
test("a conflicting existing name or email owner prevents all inserts", async () => {
    const source = employeeSource();
    const initial = [
        { employee_code: "00001", full_name: "Other synthetic name", work_email: source.rows[0].workEmail },
        { employee_code: "99999", full_name: "Unrelated synthetic identity", work_email: source.rows[1].workEmail.toLowerCase() },
    ];
    const database = memoryDatabase({ employees: initial });
    const plan = await planEmployeeImport(source, database.reader(), true);
    assert.ok(plan.issues.some(({ row, field }) => row === 2 && field === "Full Name"));
    assert.ok(plan.issues.some(({ row, field }) => row === 3 && field === "Work Email"));
    assert.doesNotMatch(JSON.stringify(plan.issues), /Other synthetic name|Unrelated synthetic identity|@example\.test/i);
    await assert.rejects(executeEmployeeImport(source, database.transaction), ImportValidationError);
    assert.deepEqual(database.snapshot(), { employees: initial, staging: [] });
});
test("an import stages already-present identities and repeating it leaves both tables unchanged", async () => {
    const source = employeeSource();
    const first = source.rows[0];
    const existing = {
        employee_code: first.employeeCode,
        full_name: first.fullName,
        work_email: first.workEmail,
    };
    const otherSourceRow = {
        ...existing,
        excel_row_number: first.excelRowNumber,
        source_file_hash: "b".repeat(64),
        source_filename: "other-synthetic.xlsx",
        division_raw: null,
        department_raw: null,
    };
    const database = memoryDatabase({ employees: [existing], staging: [otherSourceRow] });
    const firstImport = await executeEmployeeImport(source, database.transaction);
    assert.deepEqual(firstImport, {
        employeeTableCountBefore: 1,
        employeesInserted: EXPECTED_EMPLOYEE_COUNT - 1,
        employeesAlreadyPresent: 1,
        stagingRowsInserted: EXPECTED_EMPLOYEE_COUNT,
        stagingRowsAlreadyPresent: 0,
    });
    const firstSnapshot = database.snapshot();
    assert.deepEqual(firstSnapshot.employees[0], existing);
    assert.deepEqual(firstSnapshot.staging[0], otherSourceRow);
    assert.deepEqual(await verifyEmployeeImport(source, database.reader()), {
        employeeTableCount: EXPECTED_EMPLOYEE_COUNT,
        verifiedIdentities: EXPECTED_EMPLOYEE_COUNT,
        verifiedSourceRows: EXPECTED_EMPLOYEE_COUNT,
    });
    const repeatedImport = await executeEmployeeImport(source, database.transaction);
    assert.deepEqual(repeatedImport, {
        employeeTableCountBefore: EXPECTED_EMPLOYEE_COUNT,
        employeesInserted: 0,
        employeesAlreadyPresent: EXPECTED_EMPLOYEE_COUNT,
        stagingRowsInserted: 0,
        stagingRowsAlreadyPresent: EXPECTED_EMPLOYEE_COUNT,
    });
    assert.deepEqual(database.snapshot(), firstSnapshot);
});
test("a staging write failure rolls back employee inserts", async () => {
    const database = memoryDatabase({}, {
        beforeStagingWrite(draft) {
            assert.equal(draft.employees.length, EXPECTED_EMPLOYEE_COUNT);
            assert.deepEqual(draft.employees[0], {
                employee_code: "00001",
                full_name: "  Synthetic e\u0301 Name  ",
                work_email: "Synthetic+1@Example.test",
            });
            throw new Error("Synthetic staging write failure");
        },
    });
    await assert.rejects(executeEmployeeImport(employeeSource(), database.transaction), /Synthetic staging write failure/);
    assert.deepEqual(database.snapshot(), { employees: [], staging: [] });
});
test("a staging value changed during insertion prevents the transaction from committing", async () => {
    const database = memoryDatabase({}, {
        afterStagingWrite(draft) {
            draft.staging.at(-1).division_raw = "";
        },
    });
    await assert.rejects(executeEmployeeImport(employeeSource(), database.transaction), (error) => {
        assert.ok(error instanceof ImportValidationError);
        assert.ok(error.issues.some(({ row, field }) => row === 127 && field === "Devision"));
        return true;
    });
    assert.deepEqual(database.snapshot(), { employees: [], staging: [] });
});
test("verification reports changed employee and staging fields even when counts match", async () => {
    const source = employeeSource();
    const database = memoryDatabase();
    await executeEmployeeImport(source, database.transaction);
    const changed = database.snapshot();
    changed.employees[0].full_name = changed.employees[0].full_name.trim();
    changed.employees[1].work_email = changed.employees[1].work_email.toLowerCase();
    changed.staging[2].employee_code = "3";
    changed.staging[3].department_raw = changed.staging[3].department_raw.trim();
    changed.staging.at(-1).division_raw = "";
    const readback = memoryDatabase(changed);
    await assert.rejects(verifyEmployeeImport(source, readback.reader()), (error) => {
        assert.ok(error instanceof ImportValidationError);
        assert.deepEqual(error.issues.map(({ row, field }) => [row, field]).sort(), [
            [2, "Full Name"],
            [3, "Work Email"],
            [4, "Employee Number"],
            [5, "Department"],
            [127, "Devision"],
        ].sort());
        assert.doesNotMatch(JSON.stringify(error.issues), /Synthetic|@example\.test/iu);
        return true;
    });
});
test("identity verification uses only employee reads and reports exact differences", async () => {
    const source = employeeSource();
    const employees = source.rows.map(({ employeeCode, fullName, workEmail }) => ({
        employee_code: employeeCode,
        full_name: fullName,
        work_email: workEmail,
    }));
    const { readEmployees } = memoryDatabase({ employees }).reader();
    assert.deepEqual(await verifyEmployeeIdentities(source, { readEmployees }), {
        employeeTableCount: EXPECTED_EMPLOYEE_COUNT,
        verifiedIdentities: EXPECTED_EMPLOYEE_COUNT,
    });
    employees[0].full_name = employees[0].full_name.trim();
    employees[1].work_email = employees[1].work_email.toLowerCase();
    employees[3].work_email = "Other@Example.test";
    employees.push({
        employee_code: "99999",
        full_name: "Other Synthetic Name",
        work_email: source.rows[3].workEmail,
    });
    employees.splice(2, 1);
    const readback = memoryDatabase({ employees }).reader();
    await assert.rejects(verifyEmployeeIdentities(source, { readEmployees: readback.readEmployees }), (error) => {
        assert.ok(error instanceof ImportValidationError);
        assert.deepEqual(error.issues.map(({ row, field }) => [row, field]), [
            [2, "Full Name"],
            [3, "Work Email"],
            [4, "Employee Number"],
            [5, "Employee Number / Work Email"],
        ]);
        assert.doesNotMatch(JSON.stringify(error.issues), /Synthetic|@example\.test/iu);
        return true;
    });
});
test("identity verification rejects source and MySQL collation issues", async () => {
    const source = employeeSource();
    const sourceIssue = { row: 2, field: "Employee Number", reason: "Synthetic workbook validation issue." };
    await assert.rejects(verifyEmployeeIdentities({ ...source, issues: [sourceIssue] }, {
        async readEmployees() {
            assert.fail("A workbook with validation issues must be rejected before database reads.");
        },
    }), (error) => {
        assert.ok(error instanceof ImportValidationError);
        assert.deepEqual(error.issues, [sourceIssue]);
        return true;
    });
    const duplicateIssue = {
        row: 2, field: "Work Email", reason: "Duplicate under the MySQL unique key collation.",
    };
    await assert.rejects(verifyEmployeeIdentities(source, {
        async readEmployees(rows) {
            return {
                total: rows.length,
                duplicateIssues: [duplicateIssue],
                matches: rows.map(({ excelRowNumber, employeeCode, fullName, workEmail }) => ({
                    excel_row_number: excelRowNumber, employee_code: employeeCode, full_name: fullName, work_email: workEmail,
                })),
            };
        },
    }), (error) => {
        assert.ok(error instanceof ImportValidationError);
        assert.deepEqual(error.issues, [duplicateIssue]);
        return true;
    });
});
test("the staging migration creates one separate table with a unique workbook row key", async () => {
    const migration = require("../database/migrations/20261118000007_create_employee_import_staging.cjs");
    const statements = [];
    await migration.up({ raw(sql) { statements.push(sql); } });
    assert.equal(migration.config.transaction, false);
    assert.equal(statements.length, 1);
    const sql = statements[0].trim();
    assert.match(sql, /^CREATE TABLE employee_import_staging \(/u);
    assert.match(sql, /ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4/u);
    assert.match(sql, /source_file_hash CHAR\(64\).*NOT NULL/u);
    assert.match(sql, /division_raw LONGTEXT NULL/u);
    assert.match(sql, /department_raw LONGTEXT NULL/u);
    assert.match(sql, /UNIQUE KEY \w+ \(source_file_hash, excel_row_number\)/u);
    assert.doesNotMatch(sql, /;|\b(?:ALTER|REFERENCES|INSERT INTO)\b/iu);
});
