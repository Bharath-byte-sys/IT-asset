'use strict';

const path = require("node:path");
const { stat } = require('node:fs/promises');
const { verifyEmployeeIdentities } = require("./employee-import-core.js");
const { inspectImportSchema, mysqlEmployeeImportStore } = require("./employee-import-mysql.js");
const { EXPECTED_EMPLOYEE_COUNT, readEmployeeSource } = require("./employee-import-source.js");
const privateImports = path.resolve(__dirname, '../../private-imports');
const WORKBOOK = path.join(privateImports, 'All Employees Master Data - Live.xlsx');
const REQUESTED_WORKBOOK = path.join(privateImports, 'All Employees Master Data - Live (1).xlsx');
const APPROVED_SHA256 = '70483d33aef6e300020bd9f353f6921e411452b2e3aefd63062855ae29edc5e7';
class OrganizationSourceError extends Error {
}
async function readApprovedEmployeeWorkbook() {
    let selected = REQUESTED_WORKBOOK;
    try {
        await stat(selected);
    }
    catch (error) {
        if (error.code !== 'ENOENT') throw new OrganizationSourceError('Could not inspect the approved workbook.');
        selected = WORKBOOK;
    }
    const source = await readEmployeeSource(selected);
    if (source.sha256 !== APPROVED_SHA256) {
        throw new OrganizationSourceError('The employee workbook does not match the approved SHA-256.');
    }
    if (source.issues.length || source.rows.length !== EXPECTED_EMPLOYEE_COUNT) {
        throw new OrganizationSourceError('The approved workbook must contain 126 validated employee rows.');
    }
    return source;
}
async function verifyWorkbookEmployees(db, source, lock = false) {
    const [[connection]] = await db.raw('SELECT @@SESSION.sql_mode AS sql_mode');
    if (connection.sql_mode.split(',').includes('NO_BACKSLASH_ESCAPES')) {
        throw new OrganizationSourceError('The SQL mode is incompatible with the connection escaping.');
    }
    await inspectImportSchema(db, { includeStaging: false });
    const verified = await verifyEmployeeIdentities(source, mysqlEmployeeImportStore(db, lock));
    if (verified.employeeTableCount !== EXPECTED_EMPLOYEE_COUNT
        || verified.verifiedIdentities !== EXPECTED_EMPLOYEE_COUNT) {
        throw new OrganizationSourceError('Employees must match all 126 workbook identities exactly.');
    }
    return verified;
}

module.exports = {
  OrganizationSourceError,
  readApprovedEmployeeWorkbook,
  verifyWorkbookEmployees,
};
