import type { Knex } from 'knex';
import type { EmployeeMatch, EmployeeImportStore, ImportIssue, StagedEmployee } from './employee-import-core';

const DATABASE_NAME = 'it_asset_management';
const EMPLOYEES = 'employees';
const STAGING = 'employee_import_staging';
const IDENTITY_COLLATION = 'utf8mb4_0900_as_ci';

const sourceRows = `
  WITH source_rows AS (
    SELECT excel_row_number,
      CONVERT(employee_code USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS employee_code,
      CONVERT(work_email USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS work_email
    FROM JSON_TABLE(?, '$[*]' COLUMNS (
      excel_row_number INT PATH '$.excelRowNumber',
      employee_code VARCHAR(40) PATH '$.employeeCode',
      work_email VARCHAR(254) PATH '$.workEmail'
    )) AS source_values
  )
`;

class ImportSchemaError extends Error {}
export { ImportSchemaError };

interface Column {
  table_name: string;
  column_name: string;
  column_type: string;
  is_nullable: 'YES' | 'NO';
  column_default: string | null;
  collation_name: string | null;
  extra: string;
}

const identityColumns = {
  employee_code: 'varchar(40)',
  full_name: 'varchar(200)',
  work_email: 'varchar(254)',
} as const;

const expectedColumns = {
  [EMPLOYEES]: {
    id: 'int unsigned',
    ...identityColumns,
    is_active: 'tinyint(1)',
    created_at: 'timestamp(3)',
    updated_at: 'timestamp(3)',
  },
  [STAGING]: {
    id: 'int unsigned',
    source_file_hash: 'char(64)',
    source_filename: 'varchar(255)',
    excel_row_number: 'int unsigned',
    ...identityColumns,
    division_raw: 'longtext',
    department_raw: 'longtext',
    imported_at: 'timestamp(3)',
  },
};

function validateColumns(table: keyof typeof expectedColumns, allColumns: Column[]) {
  const columns = new Map(allColumns.filter((column) => column.table_name === table)
    .map((column) => [column.column_name, column]));
  for (const [name, type] of Object.entries(expectedColumns[table])) {
    const column = columns.get(name);
    const nullable = name === 'division_raw' || name === 'department_raw';
    if (column?.column_type !== type || column.is_nullable !== (nullable ? 'YES' : 'NO')) {
      throw new ImportSchemaError('Unexpected column type or nullability for ' + table + '.' + name + '.');
    }
    if (Object.hasOwn(identityColumns, name) && column.collation_name !== IDENTITY_COLLATION) {
      throw new ImportSchemaError('Unexpected identity collation for ' + table + '.' + name + '.');
    }
  }
  if (columns.get('id')?.extra !== 'auto_increment') {
    throw new ImportSchemaError(table + '.id must auto-increment.');
  }
  const timeColumns = table === EMPLOYEES ? ['created_at', 'updated_at'] : ['imported_at'];
  for (const name of timeColumns) {
    if (columns.get(name)?.column_default?.toUpperCase() !== 'CURRENT_TIMESTAMP(3)') {
      throw new ImportSchemaError(table + '.' + name + ' must have a current timestamp default.');
    }
  }
  if (table === EMPLOYEES && columns.get('is_active')?.column_default !== '1') {
    throw new ImportSchemaError('employees.is_active must retain its default of 1.');
  }
}

export async function inspectImportSchema(
  database: Knex,
  { includeStaging = true }: { includeStaging?: boolean } = {},
) {
  const [[identity]] = await database.raw<[[{ database_name: string }]]>('SELECT DATABASE() AS database_name');
  if (identity?.database_name !== DATABASE_NAME) {
    throw new ImportSchemaError('The configured database must be it_asset_management.');
  }
  const names = includeStaging ? [EMPLOYEES, STAGING] : [EMPLOYEES];
  const tables = await database.withSchema('information_schema').from('TABLES')
    .select('TABLE_NAME as name', 'ENGINE as engine')
    .where('TABLE_SCHEMA', DATABASE_NAME).whereIn('TABLE_NAME', names) as { name: string; engine: string }[];
  const stagingExists = includeStaging && tables.some(({ name }) => name === STAGING);
  const requiredTables = stagingExists ? names : [EMPLOYEES];
  for (const table of requiredTables) {
    if (!tables.some(({ name, engine }) => name === table && engine === 'InnoDB')) {
      throw new ImportSchemaError(table + ' must exist and use InnoDB.');
    }
  }

  const columns = await database.withSchema('information_schema').from('COLUMNS')
    .select(
      'TABLE_NAME as table_name', 'COLUMN_NAME as column_name', 'COLUMN_TYPE as column_type',
      'IS_NULLABLE as is_nullable', 'COLUMN_DEFAULT as column_default',
      'COLLATION_NAME as collation_name', 'EXTRA as extra',
    ).where('TABLE_SCHEMA', DATABASE_NAME).whereIn('TABLE_NAME', requiredTables) as Column[];
  validateColumns(EMPLOYEES, columns);
  if (stagingExists) validateColumns(STAGING, columns);

  const indexes = await database.withSchema('information_schema').from('STATISTICS')
    .select('TABLE_NAME as table_name', 'INDEX_NAME as index_name', 'COLUMN_NAME as column_name', 'SUB_PART as sub_part')
    .where({ TABLE_SCHEMA: DATABASE_NAME, NON_UNIQUE: 0 }).whereIn('TABLE_NAME', requiredTables)
    .orderBy('SEQ_IN_INDEX') as { table_name: string; index_name: string; column_name: string; sub_part: number | null }[];
  const uniqueIndexes = new Map<string, string[]>();
  for (const index of indexes) {
    const key = index.table_name + '.' + index.index_name;
    const parts = uniqueIndexes.get(key) ?? [];
    parts.push(index.sub_part === null ? index.column_name : '');
    uniqueIndexes.set(key, parts);
  }
  for (const [table, keys] of [
    [EMPLOYEES, ['employee_code', 'work_email']],
    ...(stagingExists ? [[STAGING, ['source_file_hash,excel_row_number']] as const] : []),
  ] as const) {
    if (uniqueIndexes.get(table + '.PRIMARY')?.join(',') !== 'id') {
      throw new ImportSchemaError(table + ' must have id as its primary key.');
    }
    for (const key of keys) {
      if (![...uniqueIndexes].some(([index, parts]) => index.startsWith(table + '.') && parts.join(',') === key)) {
        throw new ImportSchemaError(table + ' is missing a unique key for ' + key + '.');
      }
    }
  }

  const trigger = await database.withSchema('information_schema').from('TRIGGERS')
    .select('TRIGGER_NAME').where('TRIGGER_SCHEMA', DATABASE_NAME)
    .whereIn('EVENT_OBJECT_TABLE', requiredTables).where('EVENT_MANIPULATION', 'INSERT').first();
  if (trigger) throw new ImportSchemaError('An insert trigger on the import tables requires review.');
  return { stagingExists, activeDefault: true };
}

export function mysqlEmployeeImportStore(database: Knex, lockRows = false): EmployeeImportStore {
  return {
    async readEmployees(rows) {
      const count = await database(EMPLOYEES).count({ total: '*' }).first();
      const total = Number(count?.total);
      if (!Number.isSafeInteger(total) || total < 0) throw new ImportSchemaError('Could not count employees.');
      if (rows.length === 0) return { total, matches: [], duplicateIssues: [] };

      const input = JSON.stringify(rows.map(({ excelRowNumber, employeeCode, workEmail }) => ({
        excelRowNumber, employeeCode, workEmail,
      })));
      const [duplicates] = await database.raw<[{
        first_row: number;
        second_row: number;
        same_code: number | string;
        same_email: number | string;
      }[]]>(sourceRows + `
        SELECT a.excel_row_number AS first_row, b.excel_row_number AS second_row,
          a.employee_code = b.employee_code AS same_code, a.work_email = b.work_email AS same_email
        FROM source_rows AS a JOIN source_rows AS b
          ON a.excel_row_number < b.excel_row_number
          AND (a.employee_code = b.employee_code OR a.work_email = b.work_email)
      `, [input]);
      const duplicateIssues: ImportIssue[] = [];
      const flagged = new Set<string>();
      for (const pair of duplicates) {
        for (const [isDuplicate, field] of [
          [Number(pair.same_code) === 1, 'Employee Number'],
          [Number(pair.same_email) === 1, 'Work Email'],
        ] as const) {
          if (!isDuplicate) continue;
          for (const row of [pair.first_row, pair.second_row]) {
            const key = row + ':' + field;
            if (flagged.has(key)) continue;
            flagged.add(key);
            duplicateIssues.push({ row, field, reason: 'Duplicate under the MySQL unique key collation.' });
          }
        }
      }
      const [matches] = await database.raw<[EmployeeMatch[]]>(sourceRows + `
        SELECT source_rows.excel_row_number, employee.employee_code, employee.full_name, employee.work_email
        FROM source_rows JOIN employees AS employee
          ON source_rows.employee_code = employee.employee_code OR source_rows.work_email = employee.work_email
      ` + (lockRows ? ' FOR UPDATE OF employee' : ''), [input]);
      return { total, matches, duplicateIssues };
    },
    async readStaging(sha256) {
      const query = database<StagedEmployee>(STAGING).select(
        'source_file_hash', 'source_filename', 'excel_row_number',
        'employee_code', 'full_name', 'work_email', 'division_raw', 'department_raw',
      ).where('source_file_hash', sha256);
      return lockRows ? query.forUpdate() : query;
    },
    async insertEmployees(rows) {
      await database(EMPLOYEES).insert(rows);
    },
    async insertStaging(rows) {
      await database(STAGING).insert(rows);
    },
  };
}
