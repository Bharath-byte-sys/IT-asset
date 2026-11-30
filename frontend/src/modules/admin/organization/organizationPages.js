export function headEmployeeLabel(head) {
    if (!head) return 'Unassigned';
    return head.employeeCode ? head.fullName + ' (' + head.employeeCode + ')' : head.fullName;
}

export function organizationCodeLabel(code, developmentPreview, employeeCodesHidden = false) {
    return code ?? (developmentPreview ? 'Hidden in preview'
        : employeeCodesHidden ? 'Hidden while development passwords are enabled' : 'Code unavailable');
}

export function employeeCodeText(code) {
    return typeof code === 'string' && code.trim() ? code : null;
}

export function employeeCodeLabel(code, developmentPreview, employeeCodesHidden) {
    if (employeeCodesHidden) return organizationCodeLabel(null, developmentPreview, true);
    return employeeCodeText(code) ?? 'Not available';
}

// The configured BUH Name (`name`) is the preferred label wherever it has been entered.
export function buhLabel(buh) {
    if (!buh) return 'Unassigned';
    return buh.name ?? buh.buhCode ?? buh.buhName ?? buh.displayLabel ?? 'Business unit';
}

export function buhNameLabel(buh) {
    if (!buh) return 'Unassigned';
    return buh.name ?? buh.buhName ?? buh.displayLabel ?? 'Name unavailable';
}

export const buhHeadEmployeeCodeHeading = 'BUH Head Employee Code';

export function buhHeadEmployeeCodeLabel(headEmployee) {
    return headEmployee ? employeeCodeText(headEmployee.employeeCode) ?? 'Not available' : 'Unassigned';
}

export const organizationPages = {
    buh: {
        heading: 'BUH directory',
        description: 'View BUH heads and their employment divisions.',
        helper: 'Head’s Division shows the employee’s department-linked division.',
        columns: ['BUH Name', buhHeadEmployeeCodeHeading, 'Assigned BUH Head', 'Head’s Division', 'Status', 'Actions'],
        empty: 'No BUHs configured yet.',
        primaryAction: 'Add BUH',
    },
    divisions: {
        heading: 'Division directory',
        description: 'Review divisions and their verified business unit assignments.',
        helper: 'Select a Parent BUH for unassigned Divisions. Their Departments and Employees will inherit the BUH relationship through the Division.',
        columns: ['Division Name', 'Parent BUH', 'BUH Head', 'Status', 'Actions'],
        empty: 'No divisions found.',
        primaryAction: 'Add Division',
    },
    departments: {
        heading: 'Department directory',
        description: 'Review departments and their parent divisions.',
        columns: ['Department Name', 'Division', 'Parent BUH', 'Status', 'Actions'],
        empty: 'No departments found.',
        primaryAction: 'Add Department',
    },
    employees: {
        heading: 'Employee directory',
    },
};
