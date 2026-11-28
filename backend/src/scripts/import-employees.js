'use strict';

const { closeDatabase, getDatabase } = require("../config/database.js");
const { ImportValidationError } = require("./employee-import-core.js");
const { ImportSchemaError } = require("./employee-import-mysql.js");
const { OrganizationSourceError, readApprovedEmployeeWorkbook, verifyWorkbookEmployees } = require("./organization-workbook.js");
async function main() {
    try {
        const args = process.argv.slice(2);
        if (args.includes('--execute')) {
            throw new OrganizationSourceError('The one-time employee import is retired. Use --dry-run to verify the existing employees.');
        }
        if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
            throw new OrganizationSourceError('Use --dry-run to compare employees with the approved workbook.');
        }
        const source = await readApprovedEmployeeWorkbook();
        const database = getDatabase();
        const verified = await database.transaction((db) => verifyWorkbookEmployees(db, source), { readOnly: true });
        console.info(JSON.stringify({
            mode: 'dry-run',
            validationPassed: true,
            sourceFilename: source.filename,
            sourceSha256: source.sha256,
            excelRowsFound: source.rowsFound,
            ...verified,
            missingDivisionRows: source.missingDivisionRows,
        }, null, 2));
    }
    catch (error) {
        process.exitCode = 1;
        if (error instanceof ImportValidationError) {
            console.error(JSON.stringify({ validationPassed: false, issues: error.issues }, null, 2));
        }
        else if (error instanceof OrganizationSourceError || error instanceof ImportSchemaError) {
            console.error(error.message);
        }
        else if (error instanceof Error && error.message === 'The source workbook is missing.') {
            console.error('The approved workbook is missing from backend/private-imports.');
        }
        else {
            const code = error && typeof error === 'object' && 'code' in error
                && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'VERIFICATION_FAILED';
            console.error('Employee verification failed (' + code + ').');
        }
    }
    finally {
        try {
            await closeDatabase();
        }
        catch {
            process.exitCode = 1;
            console.error('Could not close the database connection pool.');
        }
    }
}
if (require.main === module)
    void main();
