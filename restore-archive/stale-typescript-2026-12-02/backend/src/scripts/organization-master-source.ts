import type { EmployeeSourceRow } from "./employee-import-source";

function isNonblankName(value: string | null): value is string {
  return value !== null && /\S/u.test(value);
}

export function deriveOrganizationNames(rows: EmployeeSourceRow[]): {
  divisions: string[];
  departments: string[];
  divisionDepartmentCount: number;
  missingDivisionRows: number[];
} {
  const divisions = new Set<string>();
  const departments = new Set<string>();
  const divisionDepartments = new Set<string>();
  const missingDivisionRows: number[] = [];

  for (const { excelRowNumber, divisionRaw, departmentRaw } of rows) {
    const department = isNonblankName(departmentRaw) ? departmentRaw : null;
    if (department !== null) {
      departments.add(department);
    }

    if (!isNonblankName(divisionRaw)) {
      missingDivisionRows.push(excelRowNumber);
      continue;
    }

    divisions.add(divisionRaw);
    if (department !== null) {
      divisionDepartments.add(JSON.stringify([divisionRaw, department]));
    }
  }

  return {
    divisions: [...divisions],
    departments: [...departments],
    divisionDepartmentCount: divisionDepartments.size,
    missingDivisionRows,
  };
}
