import { Check, LockKeyhole, Pencil } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { userAccessApi } from '../../../api/user-access.api.js';
import { PageStatus } from '../../../components/PageStatus.jsx';
import { useAuth } from '../../auth/AuthContext.jsx';
import { useApiSessionError } from '../../auth/useApiSessionError.js';
import { adminHome } from '../admin-navigation.js';
import { AccessReason } from './AccessDialog.jsx';
import { reasonValues } from './access-presentation.js';
import './user-access.css';

const moduleNames = ['Dashboard', 'Organization Master', 'Employees', 'Vendor Management', 'Product Management',
    'Subscription Management', 'License Management', 'Cost Allocation', 'Approval Requests', 'Renewal Management',
    'Reports and Exports', 'Notifications', 'Audit Logs', 'User Management', 'Application Settings', 'Other'];

function PermissionCell({ permission, role, editing, draft, onToggle }) {
    const required = permission.requiredRoleCodes?.includes(role.code);
    const changeable = permission.allowedRoleCodes?.includes(role.code) && !required;
    const ownEdit = editing === String(role.id);
    const checked = ownEdit ? draft.has(permission.id) : role.permissionIds.includes(permission.id);
    if (ownEdit && changeable) return <td className="permission-matrix__grant">
        <input type="checkbox" checked={checked} onChange={event => onToggle(permission.id, event.target.checked)}
            aria-label={role.name + ' ' + permission.code}/>
    </td>;
    return <td className="permission-matrix__grant">
        {checked ? <span className="permission-matrix__granted">
            {required ? <LockKeyhole size={15} aria-hidden="true"/> : <Check size={16} aria-hidden="true"/>}
            {required ? 'Required' : 'Granted'}
        </span> : <span className="permission-matrix__missing">{!changeable && ownEdit ? 'Unavailable' : 'Not granted'}</span>}
    </td>;
}

export function RolesPage() {
    const heading = useId();
    const pending = useRef(false);
    const { session, checkSession } = useAuth();
    const handleSessionError = useApiSessionError();
    const [data, setData] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [roleId, setRoleId] = useState('');
    const [editing, setEditing] = useState('');
    const [draft, setDraft] = useState(new Set());
    const [reason, setReason] = useState('');
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState('');
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        void userAccessApi.listRoles(controller.signal).then(result => {
            if (!controller.signal.aborted) setData(result);
        }).catch(failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) setError(failure);
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);

    const roles = data?.roles ?? [];
    const permissions = data?.permissions ?? [];
    const selectedRole = roles.find(role => String(role.id) === roleId) ?? roles[0];
    const editingRole = roles.find(role => String(role.id) === editing);
    const added = !!editingRole && [...draft].some(id => !editingRole.permissionIds.includes(id));
    const removed = !!editingRole && editingRole.permissionIds.some(id => !draft.has(id));
    const changed = added || removed;

    function startEditing() {
        if (!selectedRole) return;
        setEditing(String(selectedRole.id));
        setDraft(new Set(selectedRole.permissionIds));
        setReason(''); setNotice(''); setError(null);
    }
    function reload() {
        setEditing(''); setData(null); setError(null); setNotice('');
        setAttempt(value => value + 1);
    }
    function toggle(id, checked) {
        setDraft(previous => {
            const next = new Set(previous);
            if (checked) next.add(id);
            else next.delete(id);
            return next;
        });
    }
    async function save(event) {
        event.preventDefault();
        if (!editingRole || !changed || pending.current) return;
        pending.current = true;
        setSaving(true); setError(null);
        try {
            const updated = await userAccessApi.setPermissions(editingRole.id, {
                permissionIds: [...draft].sort((a, b) => a - b), expectedRevision: editingRole.revision,
                ...reasonValues(reason),
            });
            setData(previous => ({ ...previous, roles: previous.roles.map(role => role.id === updated.id ? updated : role) }));
            setEditing('');
            setNotice('Permissions saved for ' + editingRole.name + '.');
            if (removed && session?.user?.role === editingRole.code) checkSession();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    if (!data && error?.status === 403) return <PageStatus kind="denied" inline title="Role permissions access denied"
        description={error.message} action={{ label: 'Back to Dashboard Overview', to: adminHome }}/>;
    if (!data && error) return <PageStatus kind="connection" inline title="Could not load role permissions"
        description={error.message} action={{ label: 'Retry', run: reload }}/>;
    return <section className="admin-records-card user-access-page" aria-labelledby={heading}>
        <header className="admin-records-header">
            <div><h2 id={heading}>Permission matrix</h2><p>Compare existing application role grants by module.</p></div>
        </header>
        {!data && <p role="status" className="user-access-note">Loading roles and permissions…</p>}
        {notice && <p className="user-access-note" role="status">{notice}</p>}
        {error && <div role="alert" className="user-access-error"><p>{error.message}</p>
            {error.status === 409 && <button type="button" className="admin-records-button" onClick={reload}>Reload role permissions</button>}
        </div>}
        {data && <form className="permission-matrix" onSubmit={save}>
            <fieldset disabled={saving}>
                {data.actions?.edit && <div className="user-access-role-editor">
                    {editing ? <>
                        <p>Editing grants for <strong>{editingRole?.name}</strong>. Changes apply to accounts using this role.</p>
                        {removed && <p className="user-access-callout">Revoking permissions signs accounts in this role out.</p>}
                        <AccessReason value={reason} onChange={setReason}/>
                        <div className="admin-records-actions">
                            <button className="admin-records-button admin-records-primary" type="submit" disabled={saving || !changed}>
                                {saving ? 'Saving…' : 'Save permissions'}</button>
                            <button className="admin-records-button" type="button" onClick={() => { setEditing(''); setError(null); }}>Cancel</button>
                        </div>
                    </> : <div className="user-access-filters">
                        <label className="admin-tools__field">Role to edit
                            <select value={selectedRole?.id ?? ''} onChange={event => setRoleId(event.target.value)}>
                                {roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
                            </select>
                        </label>
                        <button type="button" className="admin-records-button" disabled={!selectedRole}
                            onClick={startEditing}><Pencil size={16} aria-hidden="true"/> Edit role grants</button>
                    </div>}
                </div>}
                <div className="admin-data-table-scroll" role="region" aria-label="Permissions by role" tabIndex={0}>
                    <table className="admin-data-table" aria-labelledby={heading}>
                        <thead><tr><th scope="col">Permission</th>{roles.map(role => <th scope="col" key={role.id}>{role.name}</th>)}</tr></thead>
                        {moduleNames.map(module => {
                            const matching = permissions.filter(permission => (permission.modules ?? [permission.module]).includes(module));
                            if (module === 'Other' && !matching.length) return null;
                            return <tbody key={module}>
                                <tr className="permission-matrix__group"><th scope="rowgroup" colSpan={roles.length + 1}>{module}</th></tr>
                                {!matching.length && <tr><td colSpan={roles.length + 1} className="permission-matrix__missing">
                                    No dedicated role grant in the permission catalog.</td></tr>}
                                {matching.map(permission => <tr key={permission.id}>
                                    <th scope="row"><span>{permission.name}</span><code>{permission.code}</code></th>
                                    {roles.map(role => <PermissionCell key={role.id} role={role} permission={permission}
                                        editing={editing} draft={draft} onToggle={toggle}/>)}</tr>)}
                            </tbody>;
                        })}
                    </table>
                </div>
            </fieldset>
        </form>}
    </section>;
}
