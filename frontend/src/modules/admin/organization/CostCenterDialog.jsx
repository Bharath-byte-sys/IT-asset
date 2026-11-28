import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { organizationApi } from '../../../api/organization.api.js';
import { displayedValue, statusLabel } from '../records/subscriptionPresentation.js';
import { CostCenterOrganizationFields } from './CostCenterOrganizationFields.jsx';
import { buhNameLabel } from './organizationPages.js';

function CostCenterDetails({ center }) {
    const entries = [
        ['Cost Center Code', center.costCenterCode], ['Cost Center Name', center.costCenterName],
        ['BUH', buhNameLabel(center.buh)], ['Division', center.division?.divisionName],
        ['Department', center.department?.departmentName], ['Status', statusLabel(center.status)],
    ];
    return <div className="organization-form organization-buh-details">
        <dl className="organization-buh-facts cost-center-facts">
            {entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{displayedValue(value)}</dd></div>)}
        </dl>
        <section>
            <h3>Linked subscriptions</h3>
            {center.subscriptions.length ? <ul>
                {center.subscriptions.map(subscription => <li key={subscription.id}>
                    {subscription.subscriptionName} (#{subscription.id}) &middot; {statusLabel(subscription.status)}
                </li>)}
            </ul> : <p>No subscriptions are linked to this cost center.</p>}
        </section>
    </div>;
}

function CostCenterForm({ center, organization, retryOrganization, saving, onSave, onClose, onError }) {
    const [fields, setFields] = useState(() => ({
        costCenterName: center?.costCenterName ?? '',
        costCenterCode: center?.costCenterCode ?? '',
        buhId: String(center?.buh?.id ?? ''),
        divisionId: String(center?.division?.id ?? ''),
        departmentId: String(center?.department?.id ?? ''),
        status: center?.status ?? 'active',
    }));
    function change(values) {
        setFields(current => ({ ...current, ...values }));
        onError('');
    }
    function submit(event) {
        event.preventDefault();
        const costCenterName = fields.costCenterName.trim();
        const costCenterCode = fields.costCenterCode.trim();
        if (!costCenterName || !costCenterCode || !fields.buhId || !fields.divisionId || !fields.departmentId) {
            onError('Enter a name and code and choose a BUH, division, and department.');
            return;
        }
        const payload = { costCenterName, costCenterCode, status: fields.status, buhId: Number(fields.buhId),
            divisionId: Number(fields.divisionId), departmentId: Number(fields.departmentId) };
        if (center) void onSave(() => organizationApi.updateCostCenter(center.id, payload), 'Cost center updated.');
        else void onSave(() => organizationApi.addCostCenter(payload), 'Cost center created.');
    }

    return <form className="organization-form" onSubmit={submit}>
        {organization == null && <p role="status">Loading organization choices...</p>}
        {organization?.error && <div>
            <p role="alert" className="organization-form-error">{organization.error}</p>
            <button type="button" className="admin-records-button" onClick={retryOrganization}>Retry organization choices</button>
        </div>}
        <fieldset className="organization-form-fields" disabled={saving}>
            <label className="organization-field">Cost Center Name
                <input value={fields.costCenterName} onChange={event => change({ costCenterName: event.target.value })}
                    required maxLength={150}/>
            </label>
            <label className="organization-field">Cost Center Code
                <input value={fields.costCenterCode} onChange={event => change({ costCenterCode: event.target.value })}
                    required maxLength={50}/>
            </label>
            <CostCenterOrganizationFields value={fields} onChange={change} organization={organization?.data}
                form locked={center?.departmentLocked} center={center}/>
            {center?.departmentLocked && <p>The organization assignment is fixed while subscriptions are linked.</p>}
            {!center && <label className="organization-field">Status
                <select value={fields.status} onChange={event => change({ status: event.target.value })}>
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                </select>
            </label>}
        </fieldset>
        <div className="admin-records-actions">
            <button type="submit" className="admin-records-button admin-records-primary"
                disabled={saving || !organization?.data}>{saving ? 'Saving...' : 'Save Cost Center'}</button>
            <button type="button" className="admin-records-button" disabled={saving} onClick={onClose}>Cancel</button>
        </div>
    </form>;
}

export function CostCenterDialog({ mode, center, organization, retryOrganization, onClose, onSaved, handleSessionError }) {
    const dialog = useRef(null);
    const pending = useRef(false);
    const heading = useId();
    const [detail, setDetail] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const detailId = mode === 'view' || mode === 'edit' ? center.id : null;
    const loading = detailId != null && !detail && !error;
    const nextStatus = center?.status === 'active' ? 'inactive' : 'active';
    const action = nextStatus === 'active' ? 'Activate' : 'Deactivate';
    const title = { add: 'Add Cost Center', view: 'View Cost Center', edit: 'Edit Cost Center', status: action + ' Cost Center' }[mode];

    useLayoutEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { if (element.open) element.close(); };
    }, []);
    useEffect(() => {
        if (detailId == null) return undefined;
        const controller = new AbortController();
        void organizationApi.getCostCenter(detailId, controller.signal).then(data => {
            if (!controller.signal.aborted) setDetail(data);
        }).catch(failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) {
                setError(failure.message || 'Could not load the cost center.');
            }
        });
        return () => controller.abort();
    }, [detailId, attempt, handleSessionError]);

    function close() {
        if (pending.current) return;
        dialog.current.close();
        onClose();
    }
    async function save(run, message) {
        if (pending.current) return;
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            await run();
            dialog.current.close();
            onSaved(message);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not save the cost center.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialog} className="admin-records-dialog cost-center-dialog" aria-labelledby={heading}
        aria-busy={loading || saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close cost center dialog"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={heading}>{title}</h2>
            {loading && <p role="status">Loading cost center...</p>}
            {error && <p role="alert" className="organization-form-error">{error}</p>}
            {detailId != null && error && !detail && <button type="button" className="admin-records-button"
                onClick={() => { setError(''); setAttempt(current => current + 1); }}>Retry</button>}
            {mode === 'view' && detail && <>
                <CostCenterDetails center={detail.item}/>
                <div><button type="button" className="admin-records-button" onClick={close}>Close</button></div>
            </>}
            {mode === 'edit' && detail && detail.actions?.edit !== true && <p role="status">Your access allows viewing this cost center.</p>}
            {(mode === 'add' || (mode === 'edit' && detail?.actions?.edit === true)) && <CostCenterForm
                center={detail?.item} organization={organization} retryOrganization={retryOrganization} saving={saving}
                onSave={save} onClose={close} onError={setError}/>}
            {mode === 'status' && <div className="organization-form">
                <p>{action} <strong>{center.costCenterName}</strong>?</p>
                {nextStatus === 'inactive' && <p>Existing subscription links are kept. New assignments require an active cost center.</p>}
                <div className="admin-records-actions">
                    <button type="button" className="admin-records-button admin-records-primary" disabled={saving}
                        onClick={() => void save(() => organizationApi.updateCostCenterStatus(center.id, nextStatus),
                            nextStatus === 'active' ? 'Cost center activated.' : 'Cost center deactivated.')}>
                        {saving ? 'Saving...' : action + ' Cost Center'}
                    </button>
                    <button type="button" className="admin-records-button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </div>}
        </div>
    </dialog>;
}
