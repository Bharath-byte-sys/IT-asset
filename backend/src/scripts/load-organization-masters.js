'use strict';

const { closeDatabase, getDatabase } = require("../config/database.js");
const { OrganizationSourceError, readApprovedEmployeeWorkbook, verifyWorkbookEmployees } = require("./organization-workbook.js");
const { deriveOrganizationNames } = require("./organization-master-source.js");
const DATABASE = 'it_asset_management';
const COLLATION = 'utf8mb4_0900_as_ci';
const targets = [
    { table: 'divisions', column: 'division_name', requireUnique: true },
    { table: 'departments', column: 'department_name', requireUnique: false },
];
class OrganizationValidationError extends Error {
}
function validatedNames(source) {
    if (source.issues.length || source.rows.length !== 126) {
        throw new OrganizationValidationError('The workbook must have 126 validated employee rows.');
    }
    const names = deriveOrganizationNames(source.rows);
    if (names.divisions.length !== 12 || names.departments.length !== 31 || names.divisionDepartmentCount !== 35) {
        throw new OrganizationValidationError('Expected 12 divisions, 31 departments, and 35 valid pairs. Found '
            + JSON.stringify({
                divisions: names.divisions.length,
                departments: names.departments.length,
                pairs: names.divisionDepartmentCount,
            }));
    }
    if (names.missingDivisionRows.length !== 1 || names.missingDivisionRows[0] !== 127) {
        throw new OrganizationValidationError('Expected the only missing division on Excel row 127.');
    }
    return names;
}
async function checkNameCollisions(db, target, names) {
    if (names.some((name) => [...name].length > 150)) {
        throw new OrganizationValidationError(target.table + ' contains a source name exceeding VARCHAR(150).');
    }
    // Compare with MySQL's collation both as-is and with whitespace folded.
    // Comparisons never change the strings passed to INSERT.
    const comparisonValues = names.map((name) => ({ name, spacing: name.trim().replace(/\s+/gu, ' ') }));
    const [collisions] = await db.raw(`
    WITH source_names AS (
      SELECT source_position,
        CONVERT(exact_name USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS exact_name,
        CONVERT(spaced_name USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS spaced_name
      FROM JSON_TABLE(?, '$[*]' COLUMNS (
        source_position FOR ORDINALITY,
        exact_name VARCHAR(150) PATH '$.name',
        spaced_name VARCHAR(150) PATH '$.spacing'
      )) AS workbook_names
    )
    SELECT a.source_position AS first_row, b.source_position AS second_row
    FROM source_names AS a JOIN source_names AS b ON a.source_position < b.source_position
      AND (a.exact_name = b.exact_name OR a.spaced_name = b.spaced_name)
  `, [JSON.stringify(comparisonValues)]);
    if (collisions.length) {
        const pairs = collisions.map(({ first_row, second_row }) => [names[first_row - 1], names[second_row - 1]]);
        throw new OrganizationValidationError(target.table + ' has MySQL collation or spacing conflicts: ' + JSON.stringify(pairs));
    }
}
async function inspectTable(db, target) {
    const info = { TABLE_SCHEMA: DATABASE, TABLE_NAME: target.table };
    const table = await db.withSchema('information_schema').from('TABLES').where(info).select('ENGINE as engine').first();
    if (!table)
        return false;
    const columns = await db.withSchema('information_schema').from('COLUMNS').where(info)
        .select('COLUMN_NAME as name', 'COLUMN_TYPE as type', 'IS_NULLABLE as nullable', 'COLLATION_NAME as collation', 'EXTRA as extra', 'COLUMN_KEY as column_key');
    const id = columns.find(({ name }) => name === 'id');
    const name = columns.find(({ name }) => name === target.column);
    if (table.engine !== 'InnoDB' || columns.length !== 2
        || id?.type !== 'int unsigned' || id?.column_key !== 'PRI' || id?.extra !== 'auto_increment'
        || name?.type !== 'varchar(150)' || name?.nullable !== 'NO' || name?.collation !== COLLATION
        || (target.requireUnique && name?.column_key !== 'UNI')) {
        throw new OrganizationValidationError('Unexpected schema for ' + target.table + '.');
    }
    return true;
}
async function planTable(db, target, names, lock) {
    await checkNameCollisions(db, target, names);
    const exists = await inspectTable(db, target);
    if (!exists && lock)
        throw new OrganizationValidationError('Apply the migration for ' + target.table + ' first.');
    const existing = new Set();
    if (exists) {
        const query = db(target.table).select({ name: target.column }).orderBy('id');
        const rows = await (lock ? query.forUpdate() : query);
        const allowed = new Set(names);
        for (const { name } of rows) {
            if (!allowed.has(name)) {
                throw new OrganizationValidationError(target.table + ' contains a name that differs from the source: ' + JSON.stringify(name));
            }
            if (existing.has(name)) {
                throw new OrganizationValidationError(target.table + ' already contains a duplicate: ' + JSON.stringify(name));
            }
            existing.add(name);
        }
        const trigger = await db.withSchema('information_schema').from('TRIGGERS')
            .where({ TRIGGER_SCHEMA: DATABASE, EVENT_OBJECT_TABLE: target.table, EVENT_MANIPULATION: 'INSERT' })
            .select('TRIGGER_NAME').first();
        if (trigger)
            throw new OrganizationValidationError('An insert trigger on ' + target.table + ' requires review.');
    }
    return { target, exists, existingCount: existing.size, missing: names.filter((name) => !existing.has(name)) };
}
async function plansFor(db, names, lock) {
    const divisions = await planTable(db, targets[0], names.divisions, lock);
    const departments = await planTable(db, targets[1], names.departments, lock);
    return [divisions, departments];
}
async function main() {
    try {
        const args = process.argv.slice(2);
        const execute = args.length === 1 && args[0] === '--execute';
        if (!execute && !(args.length === 0 || (args.length === 1 && args[0] === '--dry-run'))) {
            throw new OrganizationValidationError('Use --dry-run or --execute.');
        }
        const source = await readApprovedEmployeeWorkbook();
        const names = validatedNames(source);
        const database = getDatabase();
        if (!execute) {
            const plan = await database.transaction(async (db) => {
                await verifyWorkbookEmployees(db, source);
                return plansFor(db, names, false);
            }, { readOnly: true });
            console.info(JSON.stringify({
                mode: 'dry-run', sourceSha256: source.sha256, employees: source.rows.length, ...names,
                tables: plan.map((item) => ({
                    name: item.target.table, exists: item.exists,
                    alreadyPresent: item.existingCount, namesToInsert: item.missing.length,
                })),
            }, null, 2));
            return;
        }
        const results = await database.transaction(async (db) => {
            await verifyWorkbookEmployees(db, source);
            const plan = await plansFor(db, names, true);
            for (const { target, missing } of plan) {
                if (missing.length)
                    await db(target.table).insert(missing.map((name) => ({ [target.column]: name })));
            }
            const verified = await plansFor(db, names, true);
            if (verified.some(({ missing }) => missing.length)) {
                throw new OrganizationValidationError('Stored organization names do not match the verified source.');
            }
            return plan.map(({ target, existingCount, missing }) => ({
                name: target.table, alreadyPresent: existingCount, inserted: missing.length, verified: existingCount + missing.length,
            }));
        }, { isolationLevel: 'repeatable read' });
        console.info(JSON.stringify({ committed: true, sourceSha256: source.sha256, results }, null, 2));
    }
    catch (error) {
        process.exitCode = 1;
        if (error instanceof OrganizationValidationError || error instanceof OrganizationSourceError)
            console.error(error.message);
        else {
            const code = error && typeof error === 'object' && 'code' in error
                && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'VERIFICATION_FAILED';
            console.error('Organization loading stopped (' + code + ').');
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
if (require.main === module)
    void main();
