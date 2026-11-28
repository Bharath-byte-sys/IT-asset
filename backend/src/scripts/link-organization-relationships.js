'use strict';

const { createHash } = require('node:crypto');
const { readFile, realpath, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { closeDatabase, getDatabase } = require("../config/database.js");
const { OrganizationSourceError, readApprovedEmployeeWorkbook, verifyWorkbookEmployees } = require("./organization-workbook.js");
const { OrganizationRelationshipError, planOrganizationRelationships } = require("./organization-relationship-plan.js");
const DATABASE = 'it_asset_management';
async function inspectLinks(db) {
    const links = [
        { table: 'departments', column: 'division_id', parent: 'divisions' },
        { table: 'employees', column: 'department_id', parent: 'departments' },
        { table: 'divisions', column: 'buh_id', parent: 'buh_master' },
    ];
    const columns = await db.withSchema('information_schema').from('COLUMNS')
        .where('TABLE_SCHEMA', DATABASE).whereIn('TABLE_NAME', links.map(({ table }) => table))
        .select('TABLE_NAME as table_name', 'COLUMN_NAME as column_name', 'COLUMN_TYPE as column_type', 'IS_NULLABLE as nullable', 'COLLATION_NAME as collation');
    const foreignKeys = await db.withSchema('information_schema').from('KEY_COLUMN_USAGE')
        .where('TABLE_SCHEMA', DATABASE).whereIn('TABLE_NAME', links.map(({ table }) => table))
        .whereNotNull('REFERENCED_TABLE_NAME')
        .select('TABLE_NAME as table_name', 'COLUMN_NAME as column_name', 'REFERENCED_TABLE_SCHEMA as parent_schema', 'REFERENCED_TABLE_NAME as parent_table', 'REFERENCED_COLUMN_NAME as parent_column');
    const applied = links.map(({ table, column, parent }) => {
        const definition = columns.find((row) => row.table_name === table && row.column_name === column);
        if (!definition)
            return false;
        const references = foreignKeys.filter((row) => row.table_name === table && row.column_name === column);
        const [reference] = references;
        if (definition.column_type !== 'int unsigned' || definition.nullable !== 'YES'
            || references.length !== 1 || reference.parent_schema !== DATABASE
            || reference.parent_table !== parent || reference.parent_column !== 'id') {
            throw new OrganizationRelationshipError('Unexpected relationship schema for ' + table + '.' + column + '.');
        }
        return true;
    });
    const name = columns.find((row) => row.table_name === 'departments' && row.column_name === 'department_name');
    if (name?.column_type !== 'varchar(150)' || name.collation !== 'utf8mb4_0900_as_ci') {
        throw new OrganizationRelationshipError('Unexpected department name type or collation.');
    }
    const indexRows = await db.withSchema('information_schema').from('STATISTICS')
        .where({ TABLE_SCHEMA: DATABASE, TABLE_NAME: 'departments', NON_UNIQUE: 0 })
        .select('INDEX_NAME as index_name', 'COLUMN_NAME as column_name', 'SUB_PART as sub_part')
        .orderBy('SEQ_IN_INDEX');
    const keys = new Map();
    for (const { index_name, column_name, sub_part } of indexRows) {
        const parts = keys.get(index_name) ?? [];
        parts.push(sub_part === null ? column_name : '');
        keys.set(index_name, parts);
    }
    const indexes = [...keys.values()].map((parts) => parts.join(','));
    if (indexes.includes('department_name')) {
        throw new OrganizationRelationshipError('A global department name index conflicts with scoped departments.');
    }
    if (applied[0] && !indexes.includes('division_id,department_name')) {
        throw new OrganizationRelationshipError('The scoped department unique key is missing.');
    }
    const tables = await db.withSchema('information_schema').from('TABLES')
        .select('TABLE_NAME as table_name', 'ENGINE as engine')
        .where('TABLE_SCHEMA', DATABASE).whereIn('TABLE_NAME', ['employees', 'departments', 'divisions', 'buh_master']);
    if (tables.length !== 4 || tables.some(({ engine }) => engine !== 'InnoDB')) {
        throw new OrganizationRelationshipError('The organization tables must all exist and use InnoDB.');
    }
    return { departmentDivisionLink: applied[0], employeeDepartmentLink: applied[1], divisionBuhLink: applied[2] };
}
async function checkScopedNameCollisions(db, mappings) {
    if (mappings.some(({ departmentName }) => [...departmentName].length > 150)) {
        throw new OrganizationRelationshipError('A department name exceeds VARCHAR(150).');
    }
    const rows = mappings.map(({ divisionId, departmentName }) => ({
        divisionId, departmentName, spacing: departmentName.trim().replace(/\s+/gu, ' '),
    }));
    const [collisions] = await db.raw(`
    WITH scoped_names AS (
      SELECT source_position, division_id,
        CONVERT(display_name USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS display_name,
        CONVERT(spaced_name USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS spaced_name
      FROM JSON_TABLE(?, '$[*]' COLUMNS (
        source_position FOR ORDINALITY,
        division_id INT UNSIGNED PATH '$.divisionId',
        display_name VARCHAR(150) PATH '$.departmentName',
        spaced_name VARCHAR(150) PATH '$.spacing'
      )) AS comparison_rows
    )
    SELECT a.source_position, b.source_position
    FROM scoped_names AS a JOIN scoped_names AS b ON a.source_position < b.source_position
      AND a.division_id = b.division_id
      AND (a.display_name = b.display_name OR a.spaced_name = b.spaced_name)
  `, [JSON.stringify(rows)]);
    if (collisions.length) {
        throw new OrganizationRelationshipError('Some departments conflict within a division under the MySQL collation or whitespace comparison.');
    }
}
async function readPlan(db, source, lock) {
    await verifyWorkbookEmployees(db, source, lock);
    const schema = await inspectLinks(db);
    if (lock && !Object.values(schema).every(Boolean)) {
        throw new OrganizationRelationshipError('Apply the reviewed relationship migrations before executing the backfill.');
    }
    const divisionsQuery = db('divisions').select('id', 'division_name').orderBy('id');
    const departmentsQuery = db('departments')
        .select('id', 'department_name', ...(schema.departmentDivisionLink ? ['division_id'] : [])).orderBy('id');
    const employeesQuery = db('employees')
        .select('id', 'employee_code', ...(schema.employeeDepartmentLink ? ['department_id'] : [])).orderBy('id');
    const divisions = await (lock ? divisionsQuery.forShare() : divisionsQuery);
    const departments = (await (lock ? departmentsQuery.forUpdate() : departmentsQuery))
        .map((department) => ({ ...department, division_id: department.division_id ?? null }));
    const employees = (await (lock ? employeesQuery.forUpdate() : employeesQuery))
        .map((employee) => ({ ...employee, department_id: employee.department_id ?? null }));
    if (divisions.length !== 12)
        throw new OrganizationRelationshipError('Expected 12 existing divisions.');
    if (departments.length < 31 || departments.length > 35) {
        throw new OrganizationRelationshipError('Expected between 31 existing and 35 fully scoped departments.');
    }
    const plan = planOrganizationRelationships(source.rows, divisions, departments, employees);
    if (plan.mappings.length !== 35 || plan.assignments.length !== 125
        || plan.unresolvedRows.length !== 1 || plan.unresolvedRows[0] !== 127) {
        throw new OrganizationRelationshipError('Expected 35 mappings, 125 assignments and only Excel row 127 unresolved.');
    }
    if (departments.length + plan.mappings.filter(({ action }) => action === 'insert').length !== 35) {
        throw new OrganizationRelationshipError('The plan must preserve current departments and finish with 35 scoped departments.');
    }
    await checkScopedNameCollisions(db, plan.mappings);
    const trigger = await db.withSchema('information_schema').from('TRIGGERS')
        .where('TRIGGER_SCHEMA', DATABASE)
        .where((query) => query
        .where({ EVENT_OBJECT_TABLE: 'employees', EVENT_MANIPULATION: 'UPDATE' })
        .orWhere((department) => department.where('EVENT_OBJECT_TABLE', 'departments')
        .whereIn('EVENT_MANIPULATION', ['INSERT', 'UPDATE'])))
        .select('TRIGGER_NAME').first();
    if (trigger)
        throw new OrganizationRelationshipError('A trigger on the affected writes requires review.');
    return { schema, plan, counts: { employees: employees.length, divisions: divisions.length, departments: departments.length } };
}
function summarize(plan) {
    return {
        validPairs: plan.mappings.length,
        departmentsUnchanged: plan.mappings.filter(({ action }) => action === 'existing').length,
        departmentsToRename: plan.mappings.filter(({ previousDepartmentName, departmentName }) =>
            previousDepartmentName !== null && previousDepartmentName !== departmentName).length,
        departmentsToScope: plan.mappings.filter(({ action }) => action === 'reuse').length,
        departmentsToInsert: plan.mappings.filter(({ action }) => action === 'insert').length,
        employeeAssignmentsToSet: plan.assignments.filter(({ alreadyAssigned }) => !alreadyAssigned).length,
        alreadyVerifiedEmployeeAssignments: plan.assignments.filter(({ alreadyAssigned }) => alreadyAssigned).length,
        unresolvedExcelRows: plan.unresolvedRows,
    };
}
async function applyPlan(db, plan) {
    const ids = new Map();
    for (const target of plan.mappings) {
        const { action, divisionId, departmentName, previousDepartmentName, previousDivisionId, departmentId } = target;
        if (action === 'insert') {
            const [inserted] = await db('departments').insert({ division_id: divisionId, department_name: departmentName });
            if (!Number.isSafeInteger(Number(inserted)) || Number(inserted) < 1) {
                throw new OrganizationRelationshipError('MySQL did not return a department ID.');
            }
            ids.set(target, Number(inserted));
            continue;
        }
        if (departmentId === null)
            throw new OrganizationRelationshipError('An existing department ID is missing.');
        if (action === 'reuse' || action === 'rename') {
            const updated = await db('departments')
                .where({ id: departmentId, department_name: previousDepartmentName, division_id: previousDivisionId })
                .update({ division_id: divisionId, department_name: departmentName });
            if (updated !== 1)
                throw new OrganizationRelationshipError('A department changed after the plan was built.');
        }
        ids.set(target, departmentId);
    }
    for (const { employeeId, employeeCode, excelRowNumber, target, alreadyAssigned } of plan.assignments) {
        if (alreadyAssigned)
            continue;
        const departmentId = ids.get(target);
        if (departmentId === undefined)
            throw new OrganizationRelationshipError('Missing target for Excel row ' + excelRowNumber + '.');
        const updated = await db('employees').where({ id: employeeId, employee_code: employeeCode }).whereNull('department_id')
            .update({ department_id: departmentId });
        if (updated !== 1)
            throw new OrganizationRelationshipError('The assignment for Excel row ' + excelRowNumber + ' changed.');
    }
}

const privateImports = path.resolve(__dirname, '../../private-imports');
const projectRoot = path.resolve(__dirname, '../../..');
const sha256Pattern = /^[0-9a-f]{64}$/i;

function parseArguments(args) {
    if (args.length === 0 || (args.length === 1 && args[0] === '--dry-run')) {
        return { mode: 'dry-run' };
    }
    if (args.length === 3 && args[0] === '--dry-run' && args[1] === '--report'
        && /^organization-[a-z0-9-]+\.json$/i.test(args[2])) {
        return { mode: 'dry-run', reportName: args[2] };
    }
    if (args.length === 7 && args[0] === '--execute' && args[1] === '--approved-plan'
        && sha256Pattern.test(args[2]) && args[3] === '--backup'
        && path.isAbsolute(args[4]) && args[5] === '--backup-sha256' && sha256Pattern.test(args[6])) {
        return { mode: 'execute', approvedPlan: args[2].toLowerCase(), backup: args[4], backupSha256: args[6].toLowerCase() };
    }
    throw new OrganizationRelationshipError(
        'Use --dry-run [--report organization-<name>.json], or after approval use --execute --approved-plan <SHA256> --backup <absolute SQL dump path> --backup-sha256 <SHA256>.'
    );
}

async function verifyBackup(file, approvedSha256) {
    let absolutePath;
    let bytes;
    try {
        absolutePath = await realpath(file);
        const relativePath = path.relative(projectRoot, absolutePath);
        if ((!relativePath || (!relativePath.startsWith('..' + path.sep) && !path.isAbsolute(relativePath))) || !/\.sql$/i.test(absolutePath)) {
            throw new OrganizationRelationshipError('The reviewed SQL dump must be stored outside the project.');
        }
        bytes = await readFile(absolutePath);
    }
    catch (error) {
        if (error instanceof OrganizationRelationshipError) throw error;
        throw new OrganizationRelationshipError('The reviewed SQL dump could not be read.');
    }
    if (createHash('sha256').update(bytes).digest('hex') !== approvedSha256) {
        throw new OrganizationRelationshipError('The backup checksum does not match the reviewed dump.');
    }
    const sql = bytes.toString('utf8').replace(/\r\n/g, '\n');
    const quote = String.fromCharCode(96);
    const tables = ['buh_master', 'divisions', 'departments', 'employees', 'knex_migrations', 'knex_migrations_lock',
        'permissions', 'role_permissions', 'roles', 'sessions', 'users'];
    const completed = /(?:^|\n)-- Dump completed on [^\n]+\s*$/u.test(sql);
    if (!completed || !sql.includes('USE ' + quote + DATABASE + quote + ';')
        || tables.some(table => !sql.includes('\nCREATE TABLE ' + quote + table + quote + ' (\n'))) {
        throw new OrganizationRelationshipError('The reviewed SQL dump is missing the expected schema or completion marker.');
    }
    for (const [table, column, parent] of [
        ['departments', 'division_id', 'divisions'], ['employees', 'department_id', 'departments'], ['divisions', 'buh_id', 'buh_master'],
    ]) {
        const start = sql.indexOf('\nCREATE TABLE ' + quote + table + quote + ' (\n');
        const end = sql.indexOf('\n) ENGINE=', start);
        const foreignKey = 'FOREIGN KEY (' + quote + column + quote + ') REFERENCES ' + quote + parent + quote + ' (' + quote + 'id' + quote + ')';
        if (end === -1 || !sql.slice(start, end).includes(foreignKey)) {
            throw new OrganizationRelationshipError('The reviewed SQL dump does not include the current organization foreign keys.');
        }
    }
}

function buildReview(source, { schema, plan, counts }) {
    const changes = summarize(plan);
    const sourceByRow = new Map(source.rows.map(row => [row.excelRowNumber, row]));
    const report = {
        database: DATABASE,
        sourceFilename: source.filename,
        sourceSha256: source.sha256,
        schema,
        before: counts,
        after: { ...counts, departments: counts.departments + changes.departmentsToInsert, linkedEmployees: plan.assignments.length },
        changes,
        departments: plan.mappings,
        employees: plan.assignments.map(({ employeeId, employeeCode, excelRowNumber, previousDepartmentId, target, alreadyAssigned }) => ({
            employeeId, employeeCode, excelRowNumber, previousDepartmentId,
            divisionId: target.divisionId, divisionName: target.divisionName,
            proposedDepartmentId: target.departmentId,
            proposedDepartmentName: target.departmentName,
            action: alreadyAssigned ? 'unchanged' : 'link',
        })),
        unresolved: plan.unresolvedRows.map(excelRowNumber => {
            const { employeeCode, departmentRaw } = sourceByRow.get(excelRowNumber);
            return { excelRowNumber, employeeCode, departmentRaw, missing: 'Division', action: 'leave department_id NULL' };
        }),
        buh: { action: 'unchanged', pending: 'Official BUH codes, division ownership and head decisions are separate approvals.' },
    };
    const planSha256 = createHash('sha256').update(JSON.stringify(report)).digest('hex');
    return { planSha256, ...report };
}

async function writePrivateReport(reportName, report) {
    try {
        await writeFile(path.join(privateImports, reportName), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
    catch (error) {
        if (error.code === 'EEXIST') {
            throw new OrganizationRelationshipError('The report already exists. Choose a new private report filename.');
        }
        throw new OrganizationRelationshipError('Could not write the private review report.');
    }
}

async function main() {
    try {
        const options = parseArguments(process.argv.slice(2));
        const source = await readApprovedEmployeeWorkbook();
        const unresolved = source.rows.find(({ excelRowNumber }) => excelRowNumber === 127);
        if (unresolved?.divisionRaw !== null || unresolved.departmentRaw !== 'Research & Development') {
            throw new OrganizationRelationshipError('The workbook does not match the expected unresolved source record.');
        }
        const db = getDatabase();
        if (options.mode === 'dry-run') {
            const report = await db.transaction(async tx => buildReview(source, await readPlan(tx, source, false)), { readOnly: true });
            if (options.reportName) await writePrivateReport(options.reportName, report);
            console.info(JSON.stringify({
                mode: 'dry-run', planSha256: report.planSha256, sourceFilename: report.sourceFilename,
                schema: report.schema, before: report.before, after: report.after,
                ...report.changes, privateReport: options.reportName ? 'backend/private-imports/' + options.reportName : null,
                buh: report.buh,
            }, null, 2));
            return;
        }
        await verifyBackup(options.backup, options.backupSha256);
        const result = await db.transaction(async tx => {
            const preview = await readPlan(tx, source, true);
            const report = buildReview(source, preview);
            if (options.approvedPlan !== report.planSha256) {
                throw new OrganizationRelationshipError('The reviewed mapping no longer matches the current database. Run a new dry run.');
            }
            await applyPlan(tx, preview.plan);
            const verified = await readPlan(tx, source, true);
            const checked = summarize(verified.plan);
            if (checked.departmentsToScope || checked.departmentsToInsert || checked.departmentsToRename || checked.employeeAssignmentsToSet) {
                throw new OrganizationRelationshipError('The stored relationships failed the exact readback check.');
            }
            return { planSha256: report.planSha256, changes: report.changes, before: report.before, after: verified.counts, verified: checked };
        }, { isolationLevel: 'repeatable read' });
        console.info(JSON.stringify({ committed: true, ...result }, null, 2));
    }
    catch (error) {
        process.exitCode = 1;
        if (error instanceof OrganizationRelationshipError || error instanceof OrganizationSourceError)
            console.error(error.message);
        else {
            const code = error && typeof error === 'object' && 'code' in error
                && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'VERIFICATION_FAILED';
            console.error('Organization relationship processing stopped (' + code + ').');
        }
    }
    finally {
        try {
            await closeDatabase();
        }
        catch {
            process.exitCode = 1;
            console.error('Could not close the database pool.');
        }
    }
}

if (require.main === module) void main();
