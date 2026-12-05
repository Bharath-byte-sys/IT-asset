import type { EmployeeSourceRow } from "./employee-import-source";

export interface Division {
  id: number;
  division_name: string;
}

export interface Department {
  id: number;
  department_name: string;
  division_id: number | null;
}

export interface Employee {
  id: number;
  employee_code: string;
  department_id: number | null;
}

export type Mapping = {
  divisionId: number;
  divisionName: string;
  sourceDepartment: string;
  departmentName: string;
  departmentId: number | null;
  action: "reuse" | "insert" | "existing";
  employeeCount: number;
};

interface Assignment {
  employeeId: number;
  excelRowNumber: number;
  target: Mapping;
  alreadyAssigned: boolean;
}

export class OrganizationRelationshipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrganizationRelationshipError";
  }
}

function targetDepartmentName(division: string, department: string): string {
  if (department === "Research & Development") {
    if (division === "Power Engineering (S)") return "Research & Development(S)";
    if (division === "Power Engineering (L)") return "Research & Development(L)";
  }
  return department;
}

function departmentKey(divisionId: number, departmentName: string): string {
  return JSON.stringify([divisionId, departmentName]);
}

function indexDivisions(divisions: Division[]): Map<string, Division> {
  const byName = new Map<string, Division>();
  const ids = new Set<number>();
  for (const division of divisions) {
    if (ids.has(division.id) || byName.has(division.division_name)) {
      throw new OrganizationRelationshipError(
        "Duplicate division ID or name for " + JSON.stringify(division.division_name) + ".",
      );
    }
    ids.add(division.id);
    byName.set(division.division_name, division);
  }
  return byName;
}

function indexEmployees(employees: Employee[]): Map<string, Employee> {
  const byCode = new Map<string, Employee>();
  const ids = new Set<number>();
  for (const employee of employees) {
    if (ids.has(employee.id) || byCode.has(employee.employee_code)) {
      throw new OrganizationRelationshipError("Duplicate employee ID or code in the database.");
    }
    ids.add(employee.id);
    byCode.set(employee.employee_code, employee);
  }
  return byCode;
}

function matchDepartments(
  departments: Department[],
  targets: Map<string, Mapping>,
  mappings: Mapping[],
): void {
  const ids = new Set<number>();
  const unscoped = new Map<string, Department>();
  for (const department of departments) {
    const { id, department_name: name, division_id: divisionId } = department;
    if (ids.has(id)) {
      throw new OrganizationRelationshipError("Duplicate department ID for " + JSON.stringify(name) + ".");
    }
    ids.add(id);
    if (divisionId === null) {
      if (unscoped.has(name)) {
        throw new OrganizationRelationshipError("Duplicate unscoped department " + JSON.stringify(name) + ".");
      }
      unscoped.set(name, department);
      continue;
    }

    const mapping = targets.get(departmentKey(divisionId, name));
    if (mapping === undefined) {
      throw new OrganizationRelationshipError("Unexpected scoped department " + JSON.stringify(name) + ".");
    }
    if (mapping.departmentId !== null) {
      throw new OrganizationRelationshipError(
        "Duplicate scoped department " + JSON.stringify(name) + " in " + JSON.stringify(mapping.divisionName) + ".",
      );
    }
    mapping.departmentId = id;
    mapping.action = "existing";
  }

  // Mappings are ordered by division ID, after accounting for existing scoped departments.
  for (const [name, department] of unscoped) {
    const mapping = mappings.find((candidate) => candidate.sourceDepartment === name && candidate.departmentId === null);
    if (mapping === undefined) {
      throw new OrganizationRelationshipError(
        "No available division for unscoped department " + JSON.stringify(name) + ".",
      );
    }
    mapping.departmentId = department.id;
    mapping.action = "reuse";
  }
}

export function planOrganizationRelationships(
  source: EmployeeSourceRow[],
  divisions: Division[],
  departments: Department[],
  employees: Employee[],
): { mappings: Mapping[]; assignments: Assignment[]; unresolvedRows: number[] } {
  const divisionsByName = indexDivisions(divisions);
  const employeesByCode = indexEmployees(employees);
  const matchedRows = new Set<number>();
  const targets = new Map<string, Mapping>();
  const resolved: { employee: Employee; excelRowNumber: number; target: Mapping }[] = [];
  const unresolvedRows: number[] = [];

  for (const { excelRowNumber, employeeCode, divisionRaw, departmentRaw } of source) {
    if (matchedRows.has(excelRowNumber)) {
      throw new OrganizationRelationshipError("Duplicate source Excel row " + excelRowNumber + ".");
    }
    matchedRows.add(excelRowNumber);
    const employee = employeesByCode.get(employeeCode);
    if (employee === undefined) {
      throw new OrganizationRelationshipError("No unmatched employee for Excel row " + excelRowNumber + ".");
    }
    employeesByCode.delete(employeeCode);

    const hasDivision = divisionRaw !== null && /\S/u.test(divisionRaw);
    const division = hasDivision ? divisionsByName.get(divisionRaw) : undefined;
    if (hasDivision && division === undefined) {
      throw new OrganizationRelationshipError("No exact division match for Excel row " + excelRowNumber + ".");
    }
    if (division === undefined || departmentRaw === null || !/\S/u.test(departmentRaw)) {
      if (employee.department_id !== null) {
        throw new OrganizationRelationshipError("Unresolved Excel row " + excelRowNumber + " already has a department assignment.");
      }
      unresolvedRows.push(excelRowNumber);
      continue;
    }

    const departmentName = targetDepartmentName(division.division_name, departmentRaw);
    const key = departmentKey(division.id, departmentName);
    let target = targets.get(key);
    if (target === undefined) {
      target = {
        divisionId: division.id,
        divisionName: division.division_name,
        sourceDepartment: departmentRaw,
        departmentName,
        departmentId: null,
        action: "insert",
        employeeCount: 0,
      };
      targets.set(key, target);
    } else if (target.sourceDepartment !== departmentRaw) {
      throw new OrganizationRelationshipError(
        "Multiple source departments map to " + JSON.stringify(departmentName) + " in "
        + JSON.stringify(division.division_name) + " at Excel row " + excelRowNumber + ".",
      );
    }
    target.employeeCount += 1;
    resolved.push({ employee, excelRowNumber, target });
  }
  if (employeesByCode.size !== 0) {
    throw new OrganizationRelationshipError("The database contains employees with no matching source row.");
  }

  const mappings = [...targets.values()].sort((left, right) => left.divisionId - right.divisionId);
  matchDepartments(departments, targets, mappings);

  const assignments = resolved.map(({ employee, excelRowNumber, target }) => {
    const alreadyAssigned = employee.department_id !== null;
    if (alreadyAssigned && employee.department_id !== target.departmentId) {
      throw new OrganizationRelationshipError("Conflicting department assignment for Excel row " + excelRowNumber + ".");
    }
    return { employeeId: employee.id, excelRowNumber, target, alreadyAssigned };
  });
  return { mappings, assignments, unresolvedRows };
}
