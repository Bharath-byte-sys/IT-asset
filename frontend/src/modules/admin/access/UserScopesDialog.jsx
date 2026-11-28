import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { userAccessApi } from '../../../api/user-access.api.js';
import { AccessDialog, AccessReason } from './AccessDialog.jsx';
import { emptyScope, ScopeFields, scopePayload } from './ScopeFields.jsx';
import { reasonValues, scopeLevels, scopeName } from './access-presentation.js';

export function UserScopesDialog({ user, onClose, onChange, handleSessionError }) {
    const pending = useRef(false);
    const [scopes, setScopes] = useState(null);
    const [scope, setScope] = useState(emptyScope);
    const [reason, setReason] = useState('');
    const [revoke, setRevoke] = useState(null);
    const [revokeReason, setRevokeReason] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [error, setError] = useState('');
    const [loadError, setLoadError] = useState('');
    const [notice, setNotice] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        void userAccessApi.getScopes(user.id, controller.signal).then(items => {
            if (!controller.signal.aborted) setScopes(items);
        }).catch(failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) setLoadError(failure.message);
        });
        return () => controller.abort();
    }, [user.id, attempt, handleSessionError]);

    async function save(run, message) {
        if (pending.current) return;
        pending.current = true;
        setSaving(true);
        setError('');
        setNotice('');
        try {
            await run();
            setNotice(message);
            onChange();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }
    const payload = scopePayload(scope);
    function addScope(event) {
        event.preventDefault();
        if (!payload || !scopes) return;
        void save(async () => {
            const item = await userAccessApi.addScope(user.id, { ...payload, ...reasonValues(reason) });
            setScopes(previous => [...previous, item]);
            setScope(emptyScope);
            setReason('');
        }, 'Organization scope assigned.');
    }
    function revokeScope(event) {
        event.preventDefault();
        const { id } = revoke;
        void save(async () => {
            await userAccessApi.revokeScope(user.id, id, reasonValues(revokeReason));
            setScopes(previous => previous.filter(item => String(item.id) !== String(id)));
            setRevoke(null);
        }, 'Organization scope revoked.');
    }

    return <AccessDialog title="Manage organization scopes" busy={saving} onClose={() => { if (!pending.current) onClose(); }}>
        <p><strong>{user.name}</strong> · {user.email}</p>
        {loadError && <div className="user-access-error" role="alert"><p>{loadError}</p>
            <button type="button" className="admin-records-button" onClick={() => {
                setLoadError(''); setAttempt(value => value + 1);
            }}>Retry</button></div>}
        {error && <p className="user-access-error" role="alert">{error}</p>}
        {notice && <p className="user-access-callout" role="status">{notice}</p>}
        <section className="user-access-form" aria-label="Existing assigned scopes">
            <h3>Existing assigned scopes</h3>
            {!scopes && !loadError && <p role="status">Loading assigned scopes…</p>}
            {scopes?.length === 0 && <p>No scope assigned.</p>}
            {!!scopes?.length && <ul className="user-access-scope-list">{scopes.map(item => <li key={item.id}>
                <span><strong>{scopeLevels[item.level]}</strong> · {scopeName(item)}</span>
                <button type="button" className="admin-records-button" disabled={saving || !!revoke}
                    aria-label={'Revoke scope ' + scopeName(item)} onClick={() => {
                        setRevoke(item); setRevokeReason(''); setError(''); setNotice('');
                    }}>Revoke</button>
            </li>)}</ul>}
        </section>
        {revoke ? <form className="user-access-form user-access-callout" onSubmit={revokeScope}>
            <p>Revoke <strong>{scopeName(revoke)}</strong>?</p>
            <fieldset disabled={saving}><AccessReason value={revokeReason} onChange={setRevokeReason}/></fieldset>
            <div className="admin-records-actions">
                <button className="admin-records-button admin-records-primary" type="submit" disabled={saving}>Revoke scope</button>
                <button className="admin-records-button" type="button" disabled={saving} onClick={() => setRevoke(null)}>Cancel</button>
            </div>
        </form> : scopes && <form className="user-access-form" onSubmit={addScope}>
            <h3>Add organization scope</h3>
            <fieldset disabled={saving}>
                <ScopeFields value={scope} onChange={setScope} handleSessionError={handleSessionError}/>
                <AccessReason value={reason} onChange={setReason}/>
            </fieldset>
            <div><button className="admin-records-button admin-records-primary" type="submit" disabled={saving || !payload}>
                <Plus size={17} aria-hidden="true"/> Add scope</button></div>
        </form>}
        <div><button type="button" className="admin-records-button" disabled={saving} onClick={onClose}>Close</button></div>
    </AccessDialog>;
}
