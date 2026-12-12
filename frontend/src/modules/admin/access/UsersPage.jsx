import { Eye, KeyRound, Pencil, Plus, Power, PowerOff, Search, ShieldCheck, Users } from 'lucide-react';
import { ActionIconButton } from '../../../components/common/ActionIconButton.jsx';
import { useEffect, useId, useState } from 'react';
import { userAccessApi } from '../../../api/user-access.api.js';
import { useDataRefresh } from '../../../api/data-changes.js';
import { PageStatus } from '../../../components/PageStatus.jsx';
import { useApiSessionError } from '../../auth/useApiSessionError.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { adminHome } from '../admin-navigation.js';
import { AdminDataTable } from '../records/AdminDataTable.jsx';
import { UserAccountDialog } from './UserAccountDialog.jsx';
import { UserScopesDialog } from './UserScopesDialog.jsx';
import { loginTime, roleLabel, scopeLevels, scopeName, statusLabel } from './access-presentation.js';
import './user-access.css';

const columns = ['User name', 'Official email', 'Linked employee', 'Application role', 'Organization scope',
    'Account status', 'Last login', 'Actions'];
const defaultFilters = { q: '', role: '', status: '', sort: 'name', direction: 'asc', page: 1 };
const sortOptions = { name: 'User name', email: 'Official email', role: 'Application role', status: 'Account status', lastLoginAt: 'Last login' };
const pageSize = 15;

function UserActions({ user, canManage, currentUserId, onOpen }) {
    return <div className="user-access-actions">
        <ActionIconButton icon={Eye} label="View" aria-label={'View ' + user.name} onClick={() => onOpen('view', user)}/>
        {canManage && <>
            <ActionIconButton icon={Pencil} label="Edit" onClick={() => onOpen('edit', user)}/>
            {user.role === 'business_user' && <ActionIconButton icon={ShieldCheck} label="Manage scopes"
                onClick={() => onOpen('scopes', user)}/>}
            {(user.status !== 'active' || String(user.id) !== String(currentUserId)) &&
                <ActionIconButton icon={user.status === 'active' ? PowerOff : Power}
                    label={user.status === 'active' ? 'Deactivate' : 'Activate'}
                    tone={user.status === 'active' ? 'danger' : 'default'} onClick={() => onOpen('status', user)}/>}
            <ActionIconButton icon={KeyRound} label="Password reset" onClick={() => onOpen('reset', user)}/>
        </>}
    </div>;
}

export function UserScopeSummary({ user }) {
    if (!user.scopes?.length) return user.role === 'business_user' ? 'No scope assigned' : 'Global role access';
    return <ul className="user-access-scope-summary">{user.scopes.map(scope => <li key={scope.id}>
        <strong>{scopeLevels[scope.level]}</strong> {scopeName(scope)}</li>)}</ul>;
}

export function UserLastLogin({ user }) {
    const formatted = loginTime(user.lastLoginAt);
    return formatted ? <time dateTime={user.lastLoginAt}>{formatted}</time> : 'No recorded login';
}

export function UsersPage() {
    const heading = useId();
    const searchId = useId();
    const handleSessionError = useApiSessionError();
    const { session } = useAuth();
    const [input, setInput] = useState('');
    const [filters, setFilters] = useState(defaultFilters);
    const [attempt, setAttempt] = useState(0);
    const [response, setResponse] = useState({ loading: true, data: null, error: null });
    const [dialog, setDialog] = useState(null);
    const [notice, setNotice] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        const params = Object.fromEntries(Object.entries({ ...filters, pageSize }).filter(([, value]) => value !== ''));
        setResponse(previous => ({ ...previous, loading: true, error: null }));
        void userAccessApi.listUsers(params, controller.signal).then(data => {
            if (!controller.signal.aborted) setResponse({ loading: false, data, error: null });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setResponse(previous => ({ ...previous, loading: false, error }));
            }
        });
        return () => controller.abort();
    }, [attempt, filters, handleSessionError]);
    useDataRefresh(() => setAttempt(value => value + 1));

    function filter(name, value) {
        setFilters(previous => ({ ...previous, [name]: value, page: 1 }));
    }
    function open(mode, user) {
        setNotice('');
        setDialog({ mode, user });
    }
    function saved(message, close = true) {
        if (close) setDialog(null);
        if (message) setNotice(message);
        setAttempt(value => value + 1);
    }

    if (response.error?.status === 403) return <PageStatus kind="denied" inline title="User management access denied"
        description={response.error.message} action={{ label: 'Back to Dashboard Overview', to: adminHome }}/>;

    const { items = [], pagination, filterOptions, actions, passwordReset } = response.data ?? {};
    const roles = filterOptions?.roles ?? [];
    const canManage = actions?.manage === true;
    const total = pagination?.total ?? 0;
    const { page = 1, pageSize: limit = pageSize, totalPages = 1 } = pagination ?? {};
    const paging = { page, totalPages, totalRecords: total, firstRecord: total ? (page - 1) * limit + 1 : 0,
        lastRecord: Math.min(total, page * limit), setPage: next => setFilters(previous => ({ ...previous, page: next })) };
    return <section className="admin-records-card user-access-page" aria-labelledby={heading}>
        <header className="admin-records-header">
            <div><h2 id={heading}>Account directory</h2><p>Manage application accounts and organization access for existing employees.</p></div>
            {canManage && <button type="button" className="admin-records-button admin-records-primary"
                onClick={() => open('add')}><Plus size={17} aria-hidden="true"/> Add User</button>}
        </header>
        <form role="search" className="user-access-filters" onSubmit={event => { event.preventDefault(); filter('q', input.trim()); }}>
            <div className="admin-tools__field user-access-search-field">
                <label htmlFor={searchId}>Search users</label>
                <span className="user-access-search">
                    <input id={searchId} type="search" value={input} maxLength={254} placeholder="Name or official email"
                        onChange={event => setInput(event.target.value)}/>
                    <button className="admin-records-button" type="submit"><Search size={16} aria-hidden="true"/> Search</button>
                </span>
            </div>
            <label className="admin-tools__field">Application role
                <select value={filters.role} onChange={event => filter('role', event.target.value)}>
                    <option value="">All roles</option>
                    {roles.map(role => <option key={role.id} value={role.code}>{role.name}</option>)}
                </select>
            </label>
            <label className="admin-tools__field">Account status
                <select value={filters.status} onChange={event => filter('status', event.target.value)}>
                    <option value="">All statuses</option>
                    {(filterOptions?.statuses ?? []).map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}
                </select>
            </label>
            <label className="admin-tools__field">Sort by
                <select value={filters.sort} onChange={event => filter('sort', event.target.value)}>
                    {Object.entries(sortOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
            </label>
            <label className="admin-tools__field">Direction
                <select value={filters.direction} onChange={event => filter('direction', event.target.value)}>
                    <option value="asc">Ascending</option><option value="desc">Descending</option>
                </select>
            </label>
            {(filters.q || filters.role || filters.status) && <button type="button" className="admin-records-button"
                onClick={() => { setInput(''); setFilters(defaultFilters); }}>Clear filters</button>}
        </form>
        {canManage && passwordReset?.configured === false && <p className="user-access-note">
            Password reset delivery is unconfigured. Set up the email delivery service to issue account setup and reset links.</p>}
        {notice && <p className="user-access-note" role="status">{notice}</p>}
        {response.error && <div className="user-access-error" role="alert"><p>{response.error.message}</p>
            <button className="admin-records-button" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
        <AdminDataTable headingId={heading} columns={columns} loading={response.loading} serverPagination={paging} regionLabel="User accounts table">
            {items.map(user => <tr key={user.id}>
                <th scope="row">{user.name}</th><td>{user.email}</td>
                <td>{user.employeeName || user.name} <small>#{user.employeeId}</small></td>
                <td>{roleLabel(user.role, roles)}</td><td><UserScopeSummary user={user}/></td>
                <td><span className="admin-records-status-badge">{statusLabel(user.status)}</span></td>
                <td><UserLastLogin user={user}/></td><td><UserActions user={user} canManage={canManage}
                    currentUserId={session?.user?.id} onOpen={open}/></td>
            </tr>)}
        </AdminDataTable>
        {response.loading && <p role="status" className="user-access-note">Loading user accounts…</p>}
        {!response.loading && !response.error && !items.length && <div className="admin-records-empty" role="status">
            <span className="admin-records-empty-icon"><Users size={22} aria-hidden="true"/></span>
            <p className="admin-records-empty-title">{filters.q || filters.role || filters.status
                ? 'No user accounts match these filters.' : 'No user accounts found.'}</p>
        </div>}
        {dialog?.mode === 'scopes' && <UserScopesDialog user={dialog.user} onClose={() => setDialog(null)}
            onChange={() => saved('', false)} handleSessionError={handleSessionError}/>}
        {dialog && dialog.mode !== 'scopes' && <UserAccountDialog mode={dialog.mode} user={dialog.user}
            roles={roles} passwordReset={passwordReset} onClose={() => setDialog(null)} onSaved={saved}
            onScopes={user => open('scopes', user)} handleSessionError={handleSessionError}/>}
    </section>;
}
