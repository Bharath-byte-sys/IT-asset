import { managerHome } from '../manager/manager-navigation.js';
import { adminHome } from '../admin/admin-navigation.js';

export const approvalStatuses = {
    pending: 'Pending', approved: 'Approved', rejected: 'Rejected', returned: 'Returned', withdrawn: 'Withdrawn',
};

export const approvalTypes = { subscription: 'New subscription', renewal: 'Renewal', status_change: 'Subscription status change' };

export const approvalActions = {
    submit: 'Submitted', submitted: 'Submitted', resubmit: 'Resubmitted', resubmitted: 'Resubmitted',
    approve: 'Approved', approved: 'Approved', reject: 'Rejected', rejected: 'Rejected',
    return: 'Returned', returned: 'Returned', withdraw: 'Withdrawn', withdrawn: 'Withdrawn',
};

export const approvalPath = (workspace, id) => {
    const base = (workspace === 'manager' ? managerHome : adminHome) + '/subscriptions/approval-requests';
    return id == null ? base : base + '?requestId=' + encodeURIComponent(id);
};

export function approvalText(value) {
    return value == null || value === '' ? '—' : String(value);
}

export function approvalMoney(value, currency) {
    return value == null || value === '' ? '—' : [currency, value].filter(part => part != null && part !== '').join(' ');
}

export function approvalDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date);
}

export function approvalRequestId(value) {
    return /^[1-9]\d{0,19}$/u.test(value ?? '') ? value : null;
}
