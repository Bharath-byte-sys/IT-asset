import path from 'node:path';
import type { Knex } from 'knex';
import { verifyEmployeeIdentities, type EmployeeSource } from './employee-import-core';
import { inspectImportSchema, mysqlEmployeeImportStore } from './employee-import-mysql';
import { EXPECTED_EMPLOYEE_COUNT, readEmployeeSource } from './employee-import-source';

const WORKBOOK = path.resolve(__dirname, '../../private-imports/All Employees Master Data - Live.xlsx');
const APPROVED_SHA256 = '70483d33aef6e300020bd9f353f6921e411452b2e3aefd63062855ae29edc5e7';

export class OrganizationSourceError extends Error {}

export async function readApprovedEmployeeWorkbook(): Promise<EmployeeSource> {
  const source = await readEmployeeSource(WORKBOOK);
  if (source.sha256 !== APPROVED_SHA256) {
    throw new OrganizationSourceError('The employee workbook does not match the approved SHA-256.');
  }
  if (source.issues.length || source.rows.length !== EXPECTED_EMPLOYEE_COUNT) {
    throw new OrganizationSourceError('The approved workbook must contain 126 validated employee rows.');
  }
  return source;
}

export async function verifyWorkbookEmployees(db: Knex, source: EmployeeSource, lock = false) {
  const [[connection]] = await db.raw<[[{ sql_mode: string }]]>('SELECT @@SESSION.sql_mode AS sql_mode');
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
