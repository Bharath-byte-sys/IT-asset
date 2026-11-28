'use strict';

class ImportValidationError extends Error {
    issues;
    constructor(issues) {
        super('Employee import validation failed.');
        this.issues = issues;
    }
}
const identityFields = {
    employee_code: 'Employee Number',
    full_name: 'Full Name',
    work_email: 'Work Email',
};
const stagingFields = {
    ...identityFields,
    source_file_hash: 'Source file hash',
    source_filename: 'Source filename',
    division_raw: 'Devision',
    department_raw: 'Department',
};
function employeeIdentity(row) {
    return {
        employee_code: row.employeeCode,
        full_name: row.fullName,
        work_email: row.workEmail,
    };
}
function stagedEmployee(source, row) {
    return {
        ...employeeIdentity(row),
        excel_row_number: row.excelRowNumber,
        source_file_hash: source.sha256,
        source_filename: source.filename,
        division_raw: row.divisionRaw,
        department_raw: row.departmentRaw,
    };
}
function compareFields(expected, actual, labels, row, reason) {
    const issues = [];
    for (const key of Object.keys(labels)) {
        if (expected[key] !== actual[key])
            issues.push({ row, field: labels[key], reason });
    }
    return issues;
}
async function readEmployeeMatches(source, store) {
    const { total, matches, duplicateIssues } = await store.readEmployees(source.rows);
    const issues = [...source.issues, ...duplicateIssues];
    const employeeMatches = new Map();
    for (const match of matches) {
        const group = employeeMatches.get(match.excel_row_number) ?? [];
        group.push(match);
        employeeMatches.set(match.excel_row_number, group);
    }
    return { total, issues, employeeMatches };
}
function compareEmployeeIdentity(row, matches) {
    if (matches.length === 0)
        return null;
    if (matches.length > 1) {
        return [{
                row: row.excelRowNumber, field: 'Employee Number / Work Email',
                reason: 'The two identifiers match different employees in MySQL.',
            }];
    }
    return compareFields(employeeIdentity(row), matches[0], identityFields, row.excelRowNumber, 'Stored employee value differs from Excel.');
}
function missingEmployeeIssue({ excelRowNumber }) {
    return { row: excelRowNumber, field: 'Employee Number', reason: 'Employee is missing from MySQL.' };
}
async function verifyEmployeeIdentities(source, store) {
    if (source.issues.length)
        throw new ImportValidationError(source.issues);
    const { total, issues, employeeMatches } = await readEmployeeMatches(source, store);
    for (const row of source.rows) {
        const differences = compareEmployeeIdentity(row, employeeMatches.get(row.excelRowNumber) ?? []);
        issues.push(...(differences ?? [missingEmployeeIssue(row)]));
    }
    if (issues.length)
        throw new ImportValidationError(issues);
    return { employeeTableCount: total, verifiedIdentities: source.rows.length };
}
async function planEmployeeImport(source, store, stagingExists) {
    const { total, issues, employeeMatches } = await readEmployeeMatches(source, store);
    const existingStage = stagingExists ? await store.readStaging(source.sha256) : [];
    const stageByRow = new Map();
    for (const staged of existingStage) {
        if (stageByRow.has(staged.excel_row_number)) {
            issues.push({ row: staged.excel_row_number, field: 'Staging row', reason: 'Duplicate stored source row.' });
        }
        stageByRow.set(staged.excel_row_number, staged);
    }
    let alreadyPresent = 0;
    let alreadyStaged = 0;
    const employeesToInsert = [];
    const stagingToInsert = [];
    for (const row of source.rows) {
        const identityDifferences = compareEmployeeIdentity(row, employeeMatches.get(row.excelRowNumber) ?? []);
        if (identityDifferences === null) {
            employeesToInsert.push(row);
        }
        else {
            issues.push(...identityDifferences);
            if (identityDifferences.length === 0)
                alreadyPresent++;
        }
        const expected = stagedEmployee(source, row);
        const staged = stageByRow.get(row.excelRowNumber);
        if (staged) {
            const differences = compareFields(expected, staged, stagingFields, row.excelRowNumber, 'Stored staging value differs from Excel.');
            issues.push(...differences);
            if (differences.length === 0)
                alreadyStaged++;
            stageByRow.delete(row.excelRowNumber);
        }
        else {
            stagingToInsert.push(expected);
        }
    }
    for (const row of stageByRow.keys()) {
        issues.push({ row, field: 'Staging row', reason: 'Stored row has no matching row in the workbook.' });
    }
    return { total, alreadyPresent, alreadyStaged, employeesToInsert, stagingToInsert, issues };
}
async function verifyEmployeeImport(source, store) {
    const plan = await planEmployeeImport(source, store, true);
    const issues = [
        ...plan.issues,
        ...plan.employeesToInsert.map(missingEmployeeIssue),
        ...plan.stagingToInsert.map(({ excel_row_number }) => ({
            row: excel_row_number, field: 'Staging row', reason: 'Original row is missing from staging.',
        })),
    ];
    if (issues.length)
        throw new ImportValidationError(issues);
    return { employeeTableCount: plan.total, verifiedIdentities: plan.alreadyPresent, verifiedSourceRows: plan.alreadyStaged };
}
async function executeEmployeeImport(source, transaction) {
    if (source.issues.length)
        throw new ImportValidationError(source.issues);
    return transaction(async (store) => {
        const plan = await planEmployeeImport(source, store, true);
        if (plan.issues.length)
            throw new ImportValidationError(plan.issues);
        const employees = plan.employeesToInsert.map(employeeIdentity);
        if (employees.length)
            await store.insertEmployees(employees);
        if (plan.stagingToInsert.length)
            await store.insertStaging(plan.stagingToInsert);
        await verifyEmployeeImport(source, store);
        return {
            employeeTableCountBefore: plan.total,
            employeesInserted: employees.length,
            employeesAlreadyPresent: plan.alreadyPresent,
            stagingRowsInserted: plan.stagingToInsert.length,
            stagingRowsAlreadyPresent: plan.alreadyStaged,
        };
    });
}

module.exports = {
  ImportValidationError,
  verifyEmployeeIdentities,
  planEmployeeImport,
  verifyEmployeeImport,
  executeEmployeeImport,
};
