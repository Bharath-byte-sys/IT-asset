import type { Knex } from 'knex';
import { closeDatabase, getDatabase } from '../config/database';
import type { EmployeeSource } from './employee-import-core';
import { OrganizationSourceError, readApprovedEmployeeWorkbook, verifyWorkbookEmployees } from './organization-workbook';
import {
  OrganizationRelationshipError, planOrganizationRelationships,
  type Department, type Division, type Employee, type Mapping,
} from './organization-relationship-plan';

const DATABASE = 'it_asset_management';
type Source = EmployeeSource;
type Plan = ReturnType<typeof planOrganizationRelationships>;

async function inspectLinks(db: Knex) {
  const links = [
    { table: 'departments', column: 'division_id', parent: 'divisions' },
    { table: 'employees', column: 'department_id', parent: 'departments' },
  ] as const;
  const columns = await db.withSchema('information_schema').from('COLUMNS')
    .where('TABLE_SCHEMA', DATABASE).whereIn('TABLE_NAME', links.map(({ table }) => table))
    .select('TABLE_NAME as table_name', 'COLUMN_NAME as column_name',
      'COLUMN_TYPE as column_type', 'IS_NULLABLE as nullable', 'COLLATION_NAME as collation');
  const foreignKeys = await db.withSchema('information_schema').from('KEY_COLUMN_USAGE')
    .where('TABLE_SCHEMA', DATABASE).whereIn('TABLE_NAME', links.map(({ table }) => table))
    .whereNotNull('REFERENCED_TABLE_NAME')
    .select('TABLE_NAME as table_name', 'COLUMN_NAME as column_name',
      'REFERENCED_TABLE_SCHEMA as parent_schema', 'REFERENCED_TABLE_NAME as parent_table',
      'REFERENCED_COLUMN_NAME as parent_column');
  const applied = links.map(({ table, column, parent }) => {
    const definition = columns.find((row) => row.table_name === table && row.column_name === column);
    if (!definition) return false;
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
  const keys = new Map<string, string[]>();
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
  return { departmentDivisionLink: applied[0], employeeDepartmentLink: applied[1] };
}

async function checkScopedNameCollisions(db: Knex, mappings: Mapping[]) {
  if (mappings.some(({ departmentName }) => [...departmentName].length > 150)) {
    throw new OrganizationRelationshipError('A department name exceeds VARCHAR(150).');
  }
  const rows = mappings.map(({ divisionId, departmentName }) => ({
    divisionId, departmentName, spacing: departmentName.trim().replace(/\s+/gu, ' '),
  }));
  const [collisions] = await db.raw<[unknown[]]>(`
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

async function readPlan(db: Knex, source: Source, lock: boolean) {
  await verifyWorkbookEmployees(db, source, lock);

  const schema = await inspectLinks(db);
  if (lock && (!schema.departmentDivisionLink || !schema.employeeDepartmentLink)) {
    throw new OrganizationRelationshipError('Apply the reviewed relationship migrations before executing the backfill.');
  }
  const divisionsQuery = db<Division>('divisions').select('id', 'division_name').orderBy('id');
  const departmentsQuery = db<Department>('departments')
    .select('id', 'department_name', ...(schema.departmentDivisionLink ? ['division_id'] : [])).orderBy('id');
  const employeesQuery = db<Employee>('employees')
    .select('id', 'employee_code', ...(schema.employeeDepartmentLink ? ['department_id'] : [])).orderBy('id');
  const divisions = await (lock ? divisionsQuery.forShare() : divisionsQuery);
  const departments = (await (lock ? departmentsQuery.forUpdate() : departmentsQuery))
    .map((department) => ({ ...department, division_id: department.division_id ?? null }));
  const employees = (await (lock ? employeesQuery.forUpdate() : employeesQuery))
    .map((employee) => ({ ...employee, department_id: employee.department_id ?? null }));
  if (divisions.length !== 12) throw new OrganizationRelationshipError('Expected 12 existing divisions.');

  const plan = planOrganizationRelationships(source.rows, divisions, departments, employees);
  if (plan.mappings.length !== 35 || plan.assignments.length !== 125
    || plan.unresolvedRows.length !== 1 || plan.unresolvedRows[0] !== 127) {
    throw new OrganizationRelationshipError('Expected 35 mappings, 125 assignments and only Excel row 127 unresolved.');
  }
  const special = [
    { division: 'Power Engineering (S)', display: 'Research & Development(S)', count: 4 },
    { division: 'Power Engineering (L)', display: 'Research & Development(L)', count: 2 },
  ];
  for (const { division, display, count } of special) {
    const actual = plan.mappings.find((row) => row.divisionName === division
      && row.sourceDepartment === 'Research & Development' && row.departmentName === display);
    if (actual?.employeeCount !== count) {
      throw new OrganizationRelationshipError('The Research & Development source count differs for ' + division + '.');
    }
  }
  await checkScopedNameCollisions(db, plan.mappings);
  const trigger = await db.withSchema('information_schema').from('TRIGGERS')
    .where('TRIGGER_SCHEMA', DATABASE)
    .where((query) => query
      .where({ EVENT_OBJECT_TABLE: 'employees', EVENT_MANIPULATION: 'UPDATE' })
      .orWhere((department) => department.where('EVENT_OBJECT_TABLE', 'departments')
        .whereIn('EVENT_MANIPULATION', ['INSERT', 'UPDATE'])))
    .select('TRIGGER_NAME').first();
  if (trigger) throw new OrganizationRelationshipError('A trigger on the affected writes requires review.');
  return { schema, plan };
}

function summarize(plan: Plan) {
  return {
    validPairs: plan.mappings.length,
    departmentsAlreadyScoped: plan.mappings.filter(({ action }) => action === 'existing').length,
    departmentsToScope: plan.mappings.filter(({ action }) => action === 'reuse').length,
    departmentsToInsert: plan.mappings.filter(({ action }) => action === 'insert').length,
    employeeAssignmentsToSet: plan.assignments.filter(({ alreadyAssigned }) => !alreadyAssigned).length,
    alreadyVerifiedEmployeeAssignments: plan.assignments.filter(({ alreadyAssigned }) => alreadyAssigned).length,
    unresolvedExcelRows: plan.unresolvedRows,
  };
}

async function applyPlan(db: Knex, plan: Plan) {
  const ids = new Map<Mapping, number>();
  for (const target of plan.mappings) {
    const { action, divisionId, departmentName, sourceDepartment, departmentId } = target;
    if (action === 'insert') {
      const [inserted] = await db('departments').insert({ division_id: divisionId, department_name: departmentName });
      if (!Number.isSafeInteger(Number(inserted)) || Number(inserted) < 1) {
        throw new OrganizationRelationshipError('MySQL did not return a department ID.');
      }
      ids.set(target, Number(inserted));
      continue;
    }
    if (departmentId === null) throw new OrganizationRelationshipError('An existing department ID is missing.');
    if (action === 'reuse') {
      const updated = await db('departments').where({ id: departmentId, department_name: sourceDepartment })
        .whereNull('division_id').update({
          division_id: divisionId,
          ...(departmentName !== sourceDepartment ? { department_name: departmentName } : {}),
        });
      if (updated !== 1) throw new OrganizationRelationshipError('A department changed after the plan was built.');
    }
    ids.set(target, departmentId);
  }
  for (const { employeeId, excelRowNumber, target, alreadyAssigned } of plan.assignments) {
    if (alreadyAssigned) continue;
    const departmentId = ids.get(target);
    if (departmentId === undefined) throw new OrganizationRelationshipError('Missing target for Excel row ' + excelRowNumber + '.');
    const updated = await db('employees').where('id', employeeId).whereNull('department_id')
      .update({ department_id: departmentId });
    if (updated !== 1) throw new OrganizationRelationshipError('The assignment for Excel row ' + excelRowNumber + ' changed.');
  }
}

async function main() {
  try {
    const args = process.argv.slice(2);
    const execute = args.length === 1 && args[0] === '--execute';
    if (!execute && !(args.length === 0 || (args.length === 1 && args[0] === '--dry-run'))) {
      throw new OrganizationRelationshipError('Use --dry-run or --execute after approval.');
    }
    const source = await readApprovedEmployeeWorkbook();
    const unresolved = source.rows.find(({ excelRowNumber }) => excelRowNumber === 127);
    if (source.issues.length || source.rows.length !== 126
      || unresolved?.divisionRaw !== null || unresolved.departmentRaw !== 'Research & Development') {
      throw new OrganizationRelationshipError('The workbook does not match the expected source records.');
    }
    const db = getDatabase();
    if (!execute) {
      const preview = await db.transaction((tx) => readPlan(tx, source, false), { readOnly: true });
      console.info(JSON.stringify({
        mode: 'dry-run', sourceSha256: source.sha256, schema: preview.schema,
        ...summarize(preview.plan), mappings: preview.plan.mappings,
      }, null, 2));
      return;
    }
    const result = await db.transaction(async (tx) => {
      const { plan } = await readPlan(tx, source, true);
      await applyPlan(tx, plan);
      const verified = summarize((await readPlan(tx, source, true)).plan);
      if (verified.departmentsToScope || verified.departmentsToInsert || verified.employeeAssignmentsToSet) {
        throw new OrganizationRelationshipError('The stored relationships failed the exact readback check.');
      }
      return { changes: summarize(plan), verified };
    }, { isolationLevel: 'repeatable read' });
    console.info(JSON.stringify({ committed: true, sourceSha256: source.sha256, ...result }, null, 2));
  } catch (error) {
    process.exitCode = 1;
    if (error instanceof OrganizationRelationshipError || error instanceof OrganizationSourceError) console.error(error.message);
    else {
      const code = error && typeof error === 'object' && 'code' in error
        && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'VERIFICATION_FAILED';
      console.error('Organization relationship processing stopped (' + code + ').');
    }
  } finally {
    try {
      await closeDatabase();
    } catch {
      process.exitCode = 1;
      console.error('Could not close the database pool.');
    }
  }
}

if (require.main === module) void main();
