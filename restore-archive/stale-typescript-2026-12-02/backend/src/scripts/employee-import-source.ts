import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { type Row, ValueType, Workbook } from "exceljs";

export const EXPECTED_EMPLOYEE_COUNT = 126;

const WORKSHEET_NAME = "All Employees Master Data";
const HEADERS = ["Employee Number", "Full Name", "Work Email", "Devision", "Department"] as const;
const EMAIL_LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^`{|}~-]+)*$/;
const EMAIL_DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export interface EmployeeSourceRow {
  excelRowNumber: number;
  employeeCode: string;
  fullName: string;
  workEmail: string;
  divisionRaw: string | null;
  departmentRaw: string | null;
}

interface SourceIssue {
  row: number;
  field: string;
  reason: string;
}

interface EmployeeSource {
  sha256: string;
  filename: string;
  rows: EmployeeSourceRow[];
  rowsFound: number;
  issues: SourceIssue[];
  missingDivisionRows: number[];
  missingDepartmentRows: number[];
  distinctDivisions: number;
  distinctDivisionDepartments: number;
  uniqueEmployeeCodes: number;
  uniqueWorkEmails: number;
}

function hasNonblankText(value: string | null | undefined): value is string {
  return typeof value === "string" && /\S/u.test(value);
}

function readTextCell(row: Row, column: number, issues: SourceIssue[]): string | null | undefined {
  const cell = row.getCell(column);
  if (cell.type === ValueType.Null) {
    return null;
  }

  const value = cell.value;
  const field = HEADERS[column - 1];
  if (cell.type !== ValueType.String || typeof value !== "string") {
    issues.push({ row: row.number, field, reason: "Unsupported Excel cell type. Expected plain text." });
    return undefined;
  }

  if (/[\uD800-\uDFFF]/u.test(value)) {
    issues.push({ row: row.number, field, reason: "Text contains an invalid Unicode character." });
    return undefined;
  }

  return value;
}

function checkExtraCells(row: Row, issues: SourceIssue[]): void {
  row.eachCell((cell, column) => {
    if (column > HEADERS.length) {
      issues.push({ row: row.number, field: cell.address, reason: "Unexpected populated cell outside columns A through E." });
    }
  });
}

function checkRequiredText(
  value: string | null | undefined,
  row: number,
  field: string,
  maxLength: number,
  issues: SourceIssue[],
): void {
  if (value === undefined) {
    return;
  }

  if (!hasNonblankText(value)) {
    issues.push({ row, field, reason: "Required text is blank." });
    return;
  }

  if ([...value].length > maxLength) {
    issues.push({ row, field, reason: `Text exceeds the ${maxLength}-character database limit.` });
  }
}

function isWorkEmail(value: string): boolean {
  const parts = value.split("@");
  if (parts.length !== 2) {
    return false;
  }

  const [local, domain] = parts;
  const labels = domain.split(".");
  return local.length <= 64 && EMAIL_LOCAL_PART.test(local)
    && labels.length >= 2 && labels.every((label) => EMAIL_DOMAIN_LABEL.test(label));
}

function recordValue(value: string | null | undefined, row: number, values: Map<string, number[]>): void {
  if (!hasNonblankText(value)) {
    return;
  }

  const occurrences = values.get(value);
  if (occurrences) {
    occurrences.push(row);
  } else {
    values.set(value, [row]);
  }
}

function reportDuplicates(values: Map<string, number[]>, field: string, issues: SourceIssue[]): void {
  for (const occurrences of values.values()) {
    if (occurrences.length > 1) {
      for (const row of occurrences) {
        issues.push({ row, field, reason: "The same text value appears in multiple employee rows." });
      }
    }
  }
}

export async function readEmployeeSource(filePath: string): Promise<EmployeeSource> {
  const bytes = await readFile(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      throw new Error("The source workbook is missing.");
    }
    throw new Error("The source workbook could not be read.");
  });

  const source: EmployeeSource = {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    filename: basename(filePath),
    rows: [],
    rowsFound: 0,
    issues: [],
    missingDivisionRows: [],
    missingDepartmentRows: [],
    distinctDivisions: 0,
    distinctDivisionDepartments: 0,
    uniqueEmployeeCodes: 0,
    uniqueWorkEmails: 0,
  };

  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  } catch {
    source.issues.push({ row: 0, field: "workbook", reason: "The source could not be parsed as an Excel workbook." });
    return source;
  }

  const worksheet = workbook.getWorksheet(WORKSHEET_NAME);
  if (!worksheet) {
    source.issues.push({ row: 1, field: "worksheet", reason: `Expected a worksheet named "${WORKSHEET_NAME}".` });
    return source;
  }

  const { issues } = source;
  const header = worksheet.getRow(1);
  HEADERS.forEach((expected, index) => {
    const value = readTextCell(header, index + 1, issues);
    if (value !== undefined && value !== expected) {
      issues.push({ row: 1, field: expected, reason: "The exact column heading is missing or in the wrong position." });
    }
  });
  checkExtraCells(header, issues);

  const headersValid = issues.length === 0;
  const employeeCodes = new Map<string, number[]>();
  const workEmails = new Map<string, number[]>();
  const divisions = new Set<string>();
  const divisionDepartments = new Set<string>();
  let previousRow = 1;
  worksheet.eachRow((row, excelRowNumber) => {
    if (excelRowNumber === 1) {
      return;
    }

    source.rowsFound += 1;
    if (!headersValid) {
      return;
    }

    if (excelRowNumber > previousRow + 1) {
      issues.push({
        row: previousRow + 1,
        field: "employee row",
        reason: `An empty row interrupts the employee records before Excel row ${excelRowNumber}.`,
      });
    }
    previousRow = excelRowNumber;

    const previousIssueCount = issues.length;
    checkExtraCells(row, issues);
    const employeeCode = readTextCell(row, 1, issues);
    const fullName = readTextCell(row, 2, issues);
    const workEmail = readTextCell(row, 3, issues);
    const divisionRaw = readTextCell(row, 4, issues);
    const departmentRaw = readTextCell(row, 5, issues);

    checkRequiredText(employeeCode, excelRowNumber, HEADERS[0], 40, issues);
    checkRequiredText(fullName, excelRowNumber, HEADERS[1], 200, issues);
    checkRequiredText(workEmail, excelRowNumber, HEADERS[2], 254, issues);
    if (hasNonblankText(workEmail) && !isWorkEmail(workEmail)) {
      issues.push({ row: excelRowNumber, field: HEADERS[2], reason: "Expected a valid work email address." });
    }

    recordValue(employeeCode, excelRowNumber, employeeCodes);
    recordValue(workEmail, excelRowNumber, workEmails);
    if (hasNonblankText(divisionRaw)) {
      divisions.add(divisionRaw);
      if (hasNonblankText(departmentRaw)) {
        divisionDepartments.add(JSON.stringify([divisionRaw, departmentRaw]));
      }
    } else if (divisionRaw !== undefined) {
      source.missingDivisionRows.push(excelRowNumber);
    }
    if (departmentRaw !== undefined && !hasNonblankText(departmentRaw)) {
      source.missingDepartmentRows.push(excelRowNumber);
    }

    if (issues.length === previousIssueCount && typeof employeeCode === "string" && typeof fullName === "string"
      && typeof workEmail === "string" && divisionRaw !== undefined && departmentRaw !== undefined) {
      source.rows.push({ excelRowNumber, employeeCode, fullName, workEmail, divisionRaw, departmentRaw });
    }
  });

  if (source.rowsFound !== EXPECTED_EMPLOYEE_COUNT) {
    issues.push({ row: 0, field: "employee rows", reason: `Expected ${EXPECTED_EMPLOYEE_COUNT} employee rows.` });
  }

  reportDuplicates(employeeCodes, HEADERS[0], issues);
  reportDuplicates(workEmails, HEADERS[2], issues);
  source.uniqueEmployeeCodes = employeeCodes.size;
  source.uniqueWorkEmails = workEmails.size;
  source.distinctDivisions = divisions.size;
  source.distinctDivisionDepartments = divisionDepartments.size;
  return source;
}
