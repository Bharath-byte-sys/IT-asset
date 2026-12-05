export function headEmployeeLabel(head) {
    if (!head) return '—';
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

const labelText = value => typeof value === 'string' && value.trim() ? value.trim() : null;

// One BUH label everywhere: "<BUH Code> — Head: <head name>", matching the API's displayLabel.
// A configured BUH Name stays preferred; without a head the label is the code only.
// The API withholds codes that are Employee Codes while codes are protected, giving "Head: <name>".
export function formatBuhLabel({ name, code, headName, id } = {}) {
    const configured = labelText(name);
    if (configured) return configured;
    const buhCode = labelText(code);
    const head = labelText(headName);
    if (head) return buhCode ? buhCode + ' — Head: ' + head : 'Head: ' + head;
    return buhCode ?? (id != null ? 'BUH ' + id : 'Business unit');
}

export function buhLabel(buh) {
    if (!buh) return '—';
    const saved = labelText(buh.displayLabel);
    if (saved) return saved;
    // Records without an API label: use the linked head when present, else any saved snapshot label.
    if (labelText(buh.headEmployee?.fullName)) {
        return formatBuhLabel({ name: buh.name, code: buh.buhCode, headName: buh.headEmployee.fullName, id: buh.id });
    }
    return labelText(buh.name) ?? labelText(buh.buhName) ?? formatBuhLabel({ code: buh.buhCode, id: buh.id });
}

export const buhNameLabel = buhLabel;

// BUH Details "BUH Name" fact: the saved name only; the code and head have their own facts beside it.
export function buhSavedNameLabel(buh) {
    if (!buh) return '—';
    return labelText(buh.name) ?? labelText(buh.buhName) ?? 'Name unavailable';
}

// BUH Master rows never fall back to the code owner's name (`buhName`), which stays private in preview.
export function buhDirectoryLabel(buh) {
    return labelText(buh.displayLabel) ?? formatBuhLabel({
        name: buh.name, code: buh.buhCode, headName: buh.headEmployee?.fullName, id: buh.id,
    });
}

export const buhHeadEmployeeCodeHeading = 'BUH Head Employee Code';

export function buhHeadEmployeeCodeLabel(headEmployee) {
    return headEmployee ? employeeCodeText(headEmployee.employeeCode) ?? 'Not available' : '—';
}

export const organizationPages = {
    buh: {
        heading: 'BUH directory',
        description: 'View BUH heads and their employment divisions.',
        helper: 'Head’s Division shows the employee’s department-linked division.',
        columns: [buhHeadEmployeeCodeHeading, 'Assigned BUH Head', 'Head’s Division', 'Status', 'Actions'],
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
        columns: ['Department Name', 'Division', 'Parent BUH', 'BUH Head', 'Status', 'Actions'],
        empty: 'No departments found.',
        primaryAction: 'Add Department',
    },
    employees: {
        heading: 'Employee directory',
    },
};
