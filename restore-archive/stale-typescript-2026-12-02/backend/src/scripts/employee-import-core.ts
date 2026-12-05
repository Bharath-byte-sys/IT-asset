import type { EmployeeSourceRow, readEmployeeSource } from './employee-import-source';

export type EmployeeSource = Awaited<ReturnType<typeof readEmployeeSource>>;
export type ImportIssue = EmployeeSource['issues'][number];

export interface EmployeeIdentity {
  employee_code: string;
  full_name: string;
  work_email: string;
}

export interface EmployeeMatch extends EmployeeIdentity {
  excel_row_number: number;
}

export interface StagedEmployee extends EmployeeMatch {
  source_file_hash: string;
  source_filename: string;
  division_raw: string | null;
  department_raw: string | null;
}

export interface EmployeeImportStore {
  readEmployees(rows: EmployeeSourceRow[]): Promise<{
    total: number;
    matches: EmployeeMatch[];
    duplicateIssues: ImportIssue[];
  }>;
  readStaging(sha256: string): Promise<StagedEmployee[]>;
  insertEmployees(rows: EmployeeIdentity[]): Promise<void>;
  insertStaging(rows: StagedEmployee[]): Promise<void>;
}

export class ImportValidationError extends Error {
  constructor(readonly issues: ImportIssue[]) {
    super('Employee import validation failed.');
  }
}

const identityFields = {
  employee_code: 'Employee Number',
  full_name: 'Full Name',
  work_email: 'Work Email',
} as const;

const stagingFields = {
  ...identityFields,
  source_file_hash: 'Source file hash',
  source_filename: 'Source filename',
  division_raw: 'Devision',
  department_raw: 'Department',
} as const;

function employeeIdentity(row: EmployeeSourceRow): EmployeeIdentity {
  return {
    employee_code: row.employeeCode,
    full_name: row.fullName,
    work_email: row.workEmail,
  };
}

function stagedEmployee(source: EmployeeSource, row: EmployeeSourceRow): StagedEmployee {
  return {
    ...employeeIdentity(row),
    excel_row_number: row.excelRowNumber,
    source_file_hash: source.sha256,
    source_filename: source.filename,
    division_raw: row.divisionRaw,
    department_raw: row.departmentRaw,
  };
}

function compareFields<T extends object>(
  expected: T,
  actual: T,
  labels: Partial<Record<keyof T, string>>,
  row: number,
  reason: string,
): ImportIssue[] {
  const issues: ImportIssue[] = [];
  for (const key of Object.keys(labels) as (keyof T)[]) {
    if (expected[key] !== actual[key]) issues.push({ row, field: labels[key]!, reason });
  }
  return issues;
}

async function readEmployeeMatches(source: EmployeeSource, store: Pick<EmployeeImportStore, 'readEmployees'>) {
  const { total, matches, duplicateIssues } = await store.readEmployees(source.rows);
  const issues = [...source.issues, ...duplicateIssues];
  const employeeMatches = new Map<number, EmployeeMatch[]>();
  for (const match of matches) {
    const group = employeeMatches.get(match.excel_row_number) ?? [];
    group.push(match);
    employeeMatches.set(match.excel_row_number, group);
  }
  return { total, issues, employeeMatches };
}

function compareEmployeeIdentity(row: EmployeeSourceRow, matches: EmployeeMatch[]): ImportIssue[] | null {
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    return [{
      row: row.excelRowNumber, field: 'Employee Number / Work Email',
      reason: 'The two identifiers match different employees in MySQL.',
    }];
  }
  return compareFields(
    employeeIdentity(row), matches[0], identityFields, row.excelRowNumber,
    'Stored employee value differs from Excel.',
  );
}

function missingEmployeeIssue({ excelRowNumber }: EmployeeSourceRow): ImportIssue {
  return { row: excelRowNumber, field: 'Employee Number', reason: 'Employee is missing from MySQL.' };
}

export async function verifyEmployeeIdentities(
  source: EmployeeSource,
  store: Pick<EmployeeImportStore, 'readEmployees'>,
): Promise<{ employeeTableCount: number; verifiedIdentities: number }> {
  if (source.issues.length) throw new ImportValidationError(source.issues);
  const { total, issues, employeeMatches } = await readEmployeeMatches(source, store);
  for (const row of source.rows) {
    const differences = compareEmployeeIdentity(row, employeeMatches.get(row.excelRowNumber) ?? []);
    issues.push(...(differences ?? [missingEmployeeIssue(row)]));
  }
  if (issues.length) throw new ImportValidationError(issues);
  return { employeeTableCount: total, verifiedIdentities: source.rows.length };
}

export async function planEmployeeImport(
  source: EmployeeSource,
  store: EmployeeImportStore,
  stagingExists: boolean,
) {
  const { total, issues, employeeMatches } = await readEmployeeMatches(source, store);
  const existingStage = stagingExists ? await store.readStaging(source.sha256) : [];
  const stageByRow = new Map<number, StagedEmployee>();
  for (const staged of existingStage) {
    if (stageByRow.has(staged.excel_row_number)) {
      issues.push({ row: staged.excel_row_number, field: 'Staging row', reason: 'Duplicate stored source row.' });
    }
    stageByRow.set(staged.excel_row_number, staged);
  }

  let alreadyPresent = 0;
  let alreadyStaged = 0;
  const employeesToInsert: EmployeeSourceRow[] = [];
  const stagingToInsert: StagedEmployee[] = [];
  for (const row of source.rows) {
    const identityDifferences = compareEmployeeIdentity(row, employeeMatches.get(row.excelRowNumber) ?? []);
    if (identityDifferences === null) {
      employeesToInsert.push(row);
    } else {
      issues.push(...identityDifferences);
      if (identityDifferences.length === 0) alreadyPresent++;
    }

    const expected = stagedEmployee(source, row);
    const staged = stageByRow.get(row.excelRowNumber);
    if (staged) {
      const differences = compareFields(
        expected, staged, stagingFields, row.excelRowNumber, 'Stored staging value differs from Excel.',
      );
      issues.push(...differences);
      if (differences.length === 0) alreadyStaged++;
      stageByRow.delete(row.excelRowNumber);
    } else {
      stagingToInsert.push(expected);
    }
  }
  for (const row of stageByRow.keys()) {
    issues.push({ row, field: 'Staging row', reason: 'Stored row has no matching row in the workbook.' });
  }
  return { total, alreadyPresent, alreadyStaged, employeesToInsert, stagingToInsert, issues };
}

export async function verifyEmployeeImport(source: EmployeeSource, store: EmployeeImportStore) {
  const plan = await planEmployeeImport(source, store, true);
  const issues: ImportIssue[] = [
    ...plan.issues,
    ...plan.employeesToInsert.map(missingEmployeeIssue),
    ...plan.stagingToInsert.map(({ excel_row_number }) => ({
      row: excel_row_number, field: 'Staging row', reason: 'Original row is missing from staging.',
    })),
  ];
  if (issues.length) throw new ImportValidationError(issues);
  return { employeeTableCount: plan.total, verifiedIdentities: plan.alreadyPresent, verifiedSourceRows: plan.alreadyStaged };
}

export async function executeEmployeeImport(
  source: EmployeeSource,
  transaction: <T>(work: (store: EmployeeImportStore) => Promise<T>) => Promise<T>,
) {
  if (source.issues.length) throw new ImportValidationError(source.issues);
  return transaction(async (store) => {
    const plan = await planEmployeeImport(source, store, true);
    if (plan.issues.length) throw new ImportValidationError(plan.issues);

    const employees = plan.employeesToInsert.map(employeeIdentity);
    if (employees.length) await store.insertEmployees(employees);
    if (plan.stagingToInsert.length) await store.insertStaging(plan.stagingToInsert);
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
