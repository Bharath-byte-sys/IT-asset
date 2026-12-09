import { approvalPath, approvalRequestId } from '../approvals/approval-presentation.js';
import { adminHome } from '../admin/admin-navigation.js';
import { managerHome } from '../manager/manager-navigation.js';

export const notificationTypeLabels = {
    approval_requested: 'Approval requested',
    approved: 'Approved',
    rejected: 'Rejected',
    returned: 'Returned',
    withdrawn: 'Withdrawn',
    renewal_due: 'Renewal due',
    subscription_suspended: 'Subscription suspended',
    subscription_reactivated: 'Subscription reactivated',
    subscription_cancelled: 'Subscription cancelled',
    subscription_expired: 'Subscription expired',
    subscription_archived: 'Subscription archived',
    payment_pending: 'Pending payment',
    license_allocated: 'License allocated',
    license_revoked: 'License revoked',
    employee_exit_licenses: 'Employee exit',
    unused_capacity: 'Unused capacity',
};

export function notificationTypeLabel(type) {
    return notificationTypeLabels[type] ?? String(type ?? 'Notification')
        .replaceAll('_', ' ').replace(/^./u, value => value.toUpperCase());
}

export function notificationDate(value) {
    if (!value) return 'Timestamp unavailable';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Timestamp unavailable';
    return new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
    }).format(date) + ' UTC';
}

export function safeNotificationPath(path, home) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null;
    const normalizedHome = home.replace(/\/+$/u, '');
    return path === normalizedHome || path.startsWith(normalizedHome + '/') ? path : null;
}

export function notificationDestination(item, home) {
    const path = safeNotificationPath(item.navigationPath, home);
    if (item.sourceModule !== 'approvals' || (home !== adminHome && home !== managerHome)) return path;
    const workspace = home === managerHome ? 'manager' : 'admin';
    const queue = approvalPath(workspace);
    if (path !== queue && !path?.startsWith(queue + '?')) return path;
    const requestId = approvalRequestId(String(item.requestId ?? item.sourceRecordId ?? ''));
    if (!requestId || BigInt(requestId) > 18446744073709551615n ||
        (item.sourceRecordId != null && String(item.sourceRecordId) !== requestId)) return queue;
    return approvalPath(workspace, requestId);
}
