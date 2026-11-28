export const scopeLevels = { buh: 'BUH', division: 'Division', department: 'Department' };

export function roleLabel(code, roles) {
    return roles.find(role => role.code === code)?.name ?? code;
}

export function scopeName(scope) {
    const hierarchy = [scope.buhName, scope.divisionName, scope.departmentName].filter(Boolean);
    return hierarchy.join(' / ') || 'ID ' + (scope.departmentId ?? scope.divisionId ?? scope.buhId);
}

export function statusLabel(status) {
    return status === 'active' ? 'Active' : 'Inactive';
}

export function loginTime(value) {
    const date = value && new Date(value);
    if (!date || Number.isNaN(date.getTime())) return null;
    const label = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
    return label;
}

export function reasonValues(reason) {
    const trimmed = reason.trim();
    return trimmed ? { reason: trimmed } : {};
}
