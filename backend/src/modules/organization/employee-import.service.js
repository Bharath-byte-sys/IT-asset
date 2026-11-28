'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { createOrganizationRepository } = require('./organization.repository.js');
const { readEmployeeCreate } = require('./organization.validation.js');
const { createEmployeeRecord, validateEmployeeCreation } = require('./organization.service.js');
const { readEmployeeImport, employeeImportTemplate, importIssue } = require('./employee-import.file.js');

// Match identifiers with the same collation as the employees table's unique indexes.
const collation = ' COLLATE utf8mb4_0900_as_ci';
const candidateCodes = [
  ['employeeCode', 40], ['workEmail', 254], ['reportingManagerCode', 40],
];

async function readIdentityMatches(db, rows) {
  const input = rows.map(({ rowNumber, ...values }) => ({
    rowNumber,
    ...Object.fromEntries(candidateCodes
      .filter(([key, width]) => values[key] && Array.from(values[key]).length <= width)
      .map(([key]) => [key, values[key]])),
  }));
  const columns = candidateCodes.map(([key, width]) => key + ' VARCHAR(' + width + ") PATH '$." + key + "'").join(', ');
  const source = db.raw("JSON_TABLE(?, '$[*]' COLUMNS (rowNumber INT PATH '$.rowNumber', " + columns + ')) AS candidate',
    [JSON.stringify(input)]);
  const collated = column => db.raw('??' + collation, [column]);
  const matches = await db.from(source)
    .leftJoin('employees as by_code', 'by_code.employee_code', collated('candidate.employeeCode'))
    .leftJoin('employees as by_email', 'by_email.work_email', collated('candidate.workEmail'))
    .leftJoin('employees as manager', 'manager.employee_code', collated('candidate.reportingManagerCode'))
    .select('candidate.rowNumber', 'by_code.id as codeMatch', 'by_email.id as emailMatch', 'manager.id as managerId',
      db.raw('?? = ??' + collation + ' AS selfReports', ['candidate.employeeCode', 'candidate.reportingManagerCode']),
      db.raw('COUNT(??) OVER (PARTITION BY ??' + collation + ') AS codeOccurrences', ['candidate.employeeCode', 'candidate.employeeCode']),
      db.raw('COUNT(??) OVER (PARTITION BY ??' + collation + ') AS emailOccurrences', ['candidate.workEmail', 'candidate.workEmail']));
  return new Map(matches.map(row => [row.rowNumber, row]));
}

function addIdentityIssues(row, match, errors) {
  const add = (field, message) => errors.push(importIssue(field, message));
  if (Number(match.codeOccurrences) > 1) add('employeeCode', 'This Employee ID appears more than once in the file.');
  if (Number(match.emailOccurrences) > 1) add('workEmail', 'This official email appears more than once in the file.');
  if (match.codeMatch != null) add('employeeCode', 'This Employee ID already exists.');
  if (match.emailMatch != null) add('workEmail', 'This official email already exists.');
  const selfReports = Number(match.selfReports) === 1;
  if (row.reportingManagerCode && (selfReports || match.managerId == null)) {
    add('reportingManagerCode', selfReports
      ? 'An employee cannot report to themselves.'
      : 'Use the Employee ID of an existing reporting manager.');
  }
}

function rowIssue(error) {
  if (error.code === 'DUPLICATE_EMPLOYEE_CODE') return importIssue('employeeCode', error.message);
  if (error.code === 'DUPLICATE_EMPLOYEE_EMAIL') return importIssue('workEmail', error.message);
  if (error.code === 'INVALID_ORGANIZATION_INPUT') {
    const keys = [
      [/reporting manager/i, 'reportingManagerCode'], [/email/i, 'workEmail'], [/employee (?:id|code|number)/i, 'employeeCode'],
      [/(?:full|employee) name/i, 'fullName'], [/employment status/i, 'employmentStatus'], [/designation/i, 'designation'],
      [/department|division|buh/i, 'departmentId'],
    ];
    return importIssue(keys.find(([pattern]) => pattern.test(error.message))?.[1] ?? 'Employee', error.message);
  }
  throw error;
}

function departmentView(department) {
  const { id, departmentName, division, buh } = department;
  return { departmentId: id, departmentName, divisionId: division?.id ?? null,
    divisionName: division?.divisionName ?? null, buhId: buh?.id ?? null,
    buhName: buh ? buh.displayLabel ?? buh.buhName ?? buh.buhCode ?? 'BUH ' + buh.id : null };
}

function employeeData(row, match) {
  const { employeeCode, fullName, workEmail, departmentId, designation, employmentStatus, buhId, divisionId } = row;
  return readEmployeeCreate({
    employeeCode, fullName, workEmail, departmentId, designation: designation ?? null,
    reportingManagerId: match.managerId ?? null, employmentStatus: employmentStatus?.toLowerCase() ?? 'active',
    ...(buhId != null && { buhId }), ...(divisionId != null && { divisionId }),
  });
}

async function planImport(transaction, repository, input) {
  const tx = repository.withConnection(transaction, { lock: false });
  const [matches, locations] = await Promise.all([
    readIdentityMatches(transaction, input.rows),
    tx.listDepartments({ hideEmployeeBuhCodes: true }),
  ]);
  const byDepartment = new Map(locations.map(department => [department.id, department]));
  const plan = [];
  for (const row of input.rows) {
    const errors = [...row.errors];
    const match = matches.get(row.rowNumber);
    addIdentityIssues(row, match, errors);
    let data;
    try {
      data = employeeData(row, match);
      if (errors.length === 0) await validateEmployeeCreation(tx, data);
    } catch (error) {
      const issue = rowIssue(error);
      if (!errors.some(item => item.field === issue.field)) errors.push(issue);
    }
    const department = byDepartment.get(Number(row.departmentId));
    const entry = {
      ...row, employmentStatus: data?.employmentStatus ?? row.employmentStatus ?? 'active',
      organization: department ? departmentView(department) : null,
      valid: errors.length === 0, errors,
    };
    plan.push({ entry, data });
  }
  return plan;
}

function summarize(input, plan, confirmed = false) {
  const rows = plan.map(({ entry }) => entry);
  const validCount = rows.filter(row => row.valid).length;
  const totalRows = rows.length;
  const result = { sha256: input.sha256, totalRows, validCount, invalidCount: totalRows - validCount, rows };
  if (!confirmed) return result;
  const importedCount = rows.filter(row => row.imported).length;
  return { ...result, importedCount, skippedCount: totalRows - importedCount };
}

function createEmployeeImportService(database = getDatabase) {
  const repository = createOrganizationRepository(database);
  return {
    async template(format) {
      if (format === 'csv') return employeeImportTemplate(format, []);
      const departments = await repository.listDepartments({ hideEmployeeBuhCodes: true });
      const eligible = departments.filter(department => department.employeeEligible);
      return employeeImportTemplate(format, eligible.map(departmentView));
    },

    async preview(bytes, contentType) {
      const input = await readEmployeeImport(bytes, contentType);
      return database().transaction(async transaction => summarize(input, await planImport(transaction, repository, input)),
        { readOnly: true });
    },

    async confirm(bytes, contentType, sha256, selectedRows, actorUserId, audit = {}) {
      const input = await readEmployeeImport(bytes, contentType);
      if (input.sha256 !== sha256) {
        throw new AuthError(409, 'EMPLOYEE_IMPORT_FILE_CHANGED', 'The file changed. Preview it again before confirming.');
      }
      const knownRows = new Set(input.rows.map(row => row.rowNumber));
      if ([...selectedRows].some(row => !knownRows.has(row))) {
        throw new AuthError(400, 'INVALID_EMPLOYEE_IMPORT_SELECTION', 'Preview the file again to select valid rows.');
      }
      try {
        return await database().transaction(async transaction => {
          const plan = await planImport(transaction, repository, input);
          for (const { entry, data } of plan) {
            entry.imported = false;
            if (entry.valid && !selectedRows.has(entry.rowNumber)) {
              entry.valid = false;
              entry.errors.push(importIssue('Selection', 'This row was outside the confirmed selection. Preview the file again to import it.'));
            }
            if (entry.valid) {
              try {
                await transaction.transaction(async savepoint => {
                  const tx = repository.withConnection(savepoint);
                  await createEmployeeRecord(tx, data, actorUserId, { source: 'import', ipAddress: audit.ipAddress });
                });
                entry.imported = true;
              } catch (error) {
                const issue = rowIssue(error);
                entry.valid = false;
                entry.errors.push(issue);
              }
            }
          }
          return summarize(input, plan, true);
        });
      } catch (error) {
        if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
          throw new AuthError(409, 'EMPLOYEE_IMPORT_WRITE_CONFLICT', 'Another employee update was in progress. Preview the file again and retry.');
        }
        throw error;
      }
    },
  };
}

module.exports = { createEmployeeImportService };
