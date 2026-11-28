import { useEffect, useId, useRef, useState } from 'react';
import { userAccessApi } from '../../../api/user-access.api.js';
import { AccessDialog, AccessReason } from './AccessDialog.jsx';
import { loginTime, reasonValues, roleLabel, scopeLevels, scopeName, statusLabel } from './access-presentation.js';
import { emptyScope, ScopeFields, scopePayload } from './ScopeFields.jsx';

function setupMessage(message, setupDelivery) {
    if (setupDelivery === 'sent') return message + ' A password setup link was sent.';
    if (setupDelivery === 'not_configured') return message + ' Configure email delivery to issue a password setup link.';
    if (setupDelivery === 'failed') return message + ' Password setup delivery failed. Retry from Password reset.';
    return message;
}

function CompleteActions({ submit, saving, onClose, disabled = false }) {
    return <div className="admin-records-actions">
        <button className="admin-records-button admin-records-primary" type="submit" disabled={saving || disabled}>
            {saving ? 'Saving…' : submit}</button>
        <button className="admin-records-button" type="button" onClick={onClose} disabled={saving}>Cancel</button>
    </div>;
}

function RoleSelect({ roles, value, onChange }) {
    return <label className="admin-tools__field">Application role
        <select required value={value} onChange={event => onChange(event.target.value)}>
            <option value="">Choose an application role</option>
            {roles.map(role => <option key={role.id} value={role.code}>{role.name}</option>)}
        </select>
    </label>;
}

function NewAccountForm({ onSave, saving, onClose, handleSessionError }) {
    const searchId = useId();
    const [q, setQ] = useState('');
    const [search, setSearch] = useState({ value: '' });
    const [lookups, setLookups] = useState(null);
    const [searchError, setSearchError] = useState('');
    const [employeeId, setEmployeeId] = useState('');
    const [role, setRole] = useState('');
    const [status, setStatus] = useState('disabled');
    const [scope, setScope] = useState(emptyScope);
    const [reason, setReason] = useState('');
    const businessUser = role === 'business_user';
    const initialScope = businessUser ? scopePayload(scope) : null;
    const canCreate = !!(lookups && employeeId && role && (!businessUser || initialScope));

    useEffect(() => {
        const controller = new AbortController();
        setLookups(null);
        setSearchError('');
        void userAccessApi.getLookups(search.value, controller.signal).then(data => {
            if (!controller.signal.aborted) setLookups(data);
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setSearchError(error.message);
        });
        return () => controller.abort();
    }, [search, handleSessionError]);

    function searchEmployees(event) {
        event.preventDefault();
        setEmployeeId('');
        setSearch({ value: q.trim() });
    }
    function submit(event) {
        event.preventDefault();
        if (!canCreate) return;
        void onSave(() => userAccessApi.addUser({ employeeId: Number(employeeId), role, status,
            ...(initialScope && { initialScope }), ...reasonValues(reason) }), 'User account created.');
    }
    return <>
        <p>Select an existing employee. Their name and official email identify the account.</p>
        <form role="search" className="user-access-form" onSubmit={searchEmployees}>
            <label className="admin-tools__field" htmlFor={searchId}>Find an eligible employee</label>
            <div className="user-access-search">
                <input id={searchId} type="search" value={q} maxLength={254} placeholder="Name or official email"
                    disabled={saving} onChange={event => setQ(event.target.value)}/>
                <button type="submit" className="admin-records-button" disabled={saving}>Search employees</button>
            </div>
        </form>
        {searchError ? <p className="user-access-error" role="alert">{searchError}</p>
            : !lookups && <p role="status">Loading employee and role choices…</p>}
        {lookups && !lookups.employees.length && <p role="status">No eligible employees match this search.</p>}
        <form className="user-access-form" onSubmit={submit}>
            <fieldset disabled={saving || !lookups}>
                <label className="admin-tools__field">Linked employee
                    <select required value={employeeId} onChange={event => setEmployeeId(event.target.value)}>
                        <option value="">Choose an employee</option>
                        {(lookups?.employees ?? []).map(employee => <option key={employee.id} value={employee.id}>
                            {employee.name} · {employee.email}</option>)}
                    </select>
                </label>
                <RoleSelect roles={lookups?.roles ?? []} value={role} onChange={value => { setRole(value); setScope(emptyScope); }}/>
                <label className="admin-tools__field">Account status
                    <select value={status} onChange={event => setStatus(event.target.value)}>
                        <option value="disabled">Inactive</option><option value="active">Active</option>
                    </select>
                </label>
                {businessUser && <section className="user-access-form" aria-label="Initial organization scope">
                    <h3>Initial organization scope</h3>
                    <ScopeFields value={scope} onChange={setScope} handleSessionError={handleSessionError}/>
                </section>}
                <AccessReason value={reason} onChange={setReason}/>
            </fieldset>
            <CompleteActions submit="Create User" saving={saving} onClose={onClose} disabled={!canCreate}/>
        </form>
    </>;
}

function EditAccountForm({ user, roles, saving, onSave, onClose, handleSessionError }) {
    const [name, setName] = useState(user.name);
    const [email, setEmail] = useState(user.email);
    const [role, setRole] = useState(user.role);
    const [scope, setScope] = useState(emptyScope);
    const [reason, setReason] = useState('');
    const promoteToBusiness = role === 'business_user' && role !== user.role;
    const scopeToRevoke = role !== 'business_user' && user.role === 'business_user' && !!user.scopes?.length;
    const initialScope = promoteToBusiness ? scopePayload(scope) : null;
    const changes = {
        ...(name.trim() !== user.name && { name: name.trim() }),
        ...(email.trim() !== user.email && { email: email.trim() }),
        ...(role !== user.role && { role }),
    };
    const canSave = !!Object.keys(changes).length && (!promoteToBusiness || !!initialScope) && !scopeToRevoke;
    function submit(event) {
        event.preventDefault();
        if (!canSave) return;
        void onSave(() => userAccessApi.editUser(user.id, {
            ...changes, ...(initialScope && { initialScope }), ...reasonValues(reason), expectedRevision: user.revision,
        }), 'User account updated.');
    }
    return <form className="user-access-form" onSubmit={submit}>
        <p>Linked employee <strong>{user.employeeName || user.name}</strong> (#{user.employeeId})</p>
        <p>Name and official email changes also update the linked Employee Master record.</p>
        <fieldset disabled={saving}>
            <label className="admin-tools__field">User name
                <input value={name} onChange={event => setName(event.target.value)} required maxLength={255}/>
            </label>
            <label className="admin-tools__field">Official email
                <input type="email" value={email} onChange={event => setEmail(event.target.value)} required maxLength={255}/>
            </label>
            <RoleSelect roles={roles} value={role} onChange={value => { setRole(value); setScope(emptyScope); }}/>
            {promoteToBusiness && <section className="user-access-form" aria-label="Initial organization scope">
                <h3>Initial organization scope</h3>
                <ScopeFields value={scope} onChange={setScope} handleSessionError={handleSessionError}/>
            </section>}
            <AccessReason value={reason} onChange={setReason}/>
        </fieldset>
        {scopeToRevoke ? <p className="user-access-callout">Revoke this user’s organization scopes before assigning a staff role.</p>
            : role !== user.role && <p className="user-access-callout">Changing the application role signs this user out.</p>}
        <CompleteActions submit="Save User" saving={saving} onClose={onClose} disabled={!canSave}/>
    </form>;
}

function UserDetails({ user, roles, canManage, onScopes, onClose }) {
    const details = [
        ['User name', user.name], ['Official email', user.email],
        ['Linked employee', `${user.employeeName || user.name} (#${user.employeeId})`],
        ['Application role', roleLabel(user.role, roles)], ['Account status', statusLabel(user.status)],
        ['Password setup', user.credentialSetupPending ? 'Pending' : 'No setup required'],
        ['Last login', loginTime(user.lastLoginAt) ?? 'No recorded login'],
    ];
    return <>
        <dl className="user-access-facts">{details.map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd>{value}</dd>
        </div>)}</dl>
        <section className="user-access-form" aria-label="Authorized organization scope">
            <h3>Authorized organization scope</h3>
            {!!user.scopes?.length && <ul>{user.scopes.map(scope => <li key={scope.id}>
                {scopeLevels[scope.level]} · {scopeName(scope)}</li>)}</ul>}
            {!user.scopes?.length && <p>{user.role === 'business_user' ? 'No scope assigned' : 'Global role access'}</p>}
        </section>
        <div className="admin-records-actions">
            {canManage && user.role === 'business_user' && <button type="button" className="admin-records-button"
                onClick={() => onScopes(user)}>Manage scopes</button>}
            <button type="button" className="admin-records-button" onClick={onClose}>Close</button>
        </div>
    </>;
}

function ConfirmAccountAction({ mode, user, passwordReset, saving, onSave, onClose }) {
    const [reason, setReason] = useState('');
    const reset = mode === 'reset';
    const activate = user.status !== 'active';
    const action = activate ? 'Activate' : 'Deactivate';
    const activeEmployee = user.employeeActive !== false;
    const canReset = activeEmployee && user.status === 'active' && passwordReset?.configured === true;
    const blocked = reset ? !canReset : activate && !activeEmployee;
    function submit(event) {
        event.preventDefault();
        if (blocked) return;
        if (reset) {
            if (canReset) void onSave(() => userAccessApi.resetPassword(user.id, reasonValues(reason)), 'Password reset initiated.');
        } else {
            void onSave(() => userAccessApi.setStatus(user.id, { status: activate ? 'active' : 'disabled',
                expectedRevision: user.revision, ...reasonValues(reason) }), `User account ${activate ? 'activated' : 'deactivated'}.`);
        }
    }
    return <form className="user-access-form" onSubmit={submit}>
        {reset ? <p>Issue a one-time password reset link for <strong>{user.name}</strong> at {user.email}.</p>
            : <p>{action} <strong>{user.name}</strong>?
                {!activate && ' The account will be signed out and lose access immediately.'}</p>}
        {reset && passwordReset?.configured !== true && <p className="user-access-callout">Password reset email delivery is unconfigured.</p>}
        {reset && user.status !== 'active' && <p className="user-access-callout">Activate this account before issuing a reset.</p>}
        {blocked && !activeEmployee && <p className="user-access-callout">This account is linked to an inactive employee.</p>}
        <fieldset disabled={saving || blocked}><AccessReason value={reason} onChange={setReason}/></fieldset>
        <CompleteActions submit={reset ? 'Initiate reset' : action + ' User'} saving={saving}
            onClose={onClose} disabled={blocked}/>
    </form>;
}

export function UserAccountDialog({ mode, user, roles, passwordReset, onClose, onSaved, onScopes, handleSessionError }) {
    const pending = useRef(false);
    const [data, setData] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [error, setError] = useState(null);
    const [saving, setSaving] = useState(false);
    const id = user?.id;
    const detail = data?.item;
    const canManage = data?.actions?.manage === true;
    const title = { add: 'Add User', view: 'View User', edit: 'Edit User', reset: 'Authorized Password Reset',
        status: user?.status === 'active' ? 'Deactivate User' : 'Activate User' }[mode];

    useEffect(() => {
        if (id == null) return undefined;
        const controller = new AbortController();
        void userAccessApi.getUser(id, controller.signal).then(result => {
            if (!controller.signal.aborted) setData(result);
        }).catch(failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) setError(failure);
        });
        return () => controller.abort();
    }, [id, attempt, handleSessionError]);

    async function save(run, message) {
        if (pending.current) return;
        pending.current = true;
        setSaving(true);
        setError(null);
        try {
            const result = await run();
            onSaved(setupMessage(message, result?.setupDelivery));
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }
    const loading = id != null && !detail && !error;
    const statusChanged = mode === 'status' && detail?.status !== user?.status;
    return <AccessDialog title={title} busy={saving} onClose={() => { if (!pending.current) onClose(); }}>
        {loading && <p role="status">Loading account details…</p>}
        {error && <p role="alert" className="user-access-error">{error.message}</p>}
        {error && id != null && (!detail || error.code === 'USER_ACCOUNT_CHANGED') && <button type="button"
            className="admin-records-button" onClick={() => {
                setError(null); setData(null); setAttempt(value => value + 1);
            }}>{detail ? 'Reload user details' : 'Retry'}</button>}
        {mode === 'add' && <NewAccountForm onSave={save} saving={saving} onClose={onClose} handleSessionError={handleSessionError}/>}
        {mode === 'view' && detail && <UserDetails user={detail} roles={roles} canManage={canManage} onClose={onClose} onScopes={onScopes}/>}
        {detail && mode !== 'view' && !canManage && <p role="status">Your account has read-only access to user details.</p>}
        {detail && canManage && mode === 'edit' && <EditAccountForm user={detail} roles={roles} saving={saving}
            onSave={save} onClose={onClose} handleSessionError={handleSessionError}/>}
        {detail && canManage && mode === 'status' && statusChanged && <p role="status">Account status changed. Close and reopen this action.</p>}
        {detail && canManage && (mode === 'reset' || (mode === 'status' && !statusChanged)) && <ConfirmAccountAction
            mode={mode} user={detail} passwordReset={data.passwordReset ?? passwordReset} saving={saving} onSave={save} onClose={onClose}/>}
    </AccessDialog>;
}
