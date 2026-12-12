import { useEffect, useId, useRef, useState } from 'react';
import { approvalsApi } from '../../api/approvals.api.js';
import { approvalMoney } from './approval-presentation.js';

const modes = {
    disabled: 'Approval disabled',
    always_required: 'Approval always required',
    threshold: 'Approval required above a threshold',
};

function PolicyForm({ settings, onSaved, handleSessionError }) {
    const existing = settings.policy;
    const [mode, setMode] = useState(existing?.mode ?? '');
    const [error, setError] = useState(null);
    const [saving, setSaving] = useState(false);
    const pending = useRef(false);
    const approvers = new Set((settings.approvers ?? []).map(approver => String(approver.id)));
    const candidates = settings.candidates ?? [];

    async function submit(event) {
        event.preventDefault();
        if (pending.current || !Object.hasOwn(modes, mode)) return;
        const fields = new FormData(event.currentTarget);
        const value = name => String(fields.get(name) ?? '').trim();
        const threshold = mode === 'threshold' ? {
            thresholdAmount: value('thresholdAmount'),
            currency: value('currency').toUpperCase(),
        } : {};
        const approverUserIds = [...new Set(fields.getAll('approverUserIds').map(Number))];
        if (mode === 'threshold' && (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/u.test(threshold.thresholdAmount)
            || !/^[A-Z]{3}$/u.test(threshold.currency))) {
            setError('Enter a valid threshold and three-letter currency.');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError(null);
        try {
            await approvalsApi.saveSettings({ mode, ...threshold, ...(fields.has('adminDirectActivation') && { adminDirectActivation: true }),
                approverUserIds, expectedRevision: existing?.revision ?? null });
            onSaved();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <form className="subscription-form" onSubmit={submit}>
        <fieldset className="subscription-form-fields" disabled={saving}>
            <label>Approval rule for new subscriptions
                <select required value={mode} onChange={event => setMode(event.target.value)}>
                    <option value="">Select a rule</option>
                    {Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
            </label>
            {mode === 'threshold' && <>
                <div className="subscription-form-row">
                    <label>Threshold amount
                        <input name="thresholdAmount" inputMode="decimal" maxLength={19} required defaultValue={existing?.thresholdAmount ?? ''}/>
                    </label>
                    <label>Threshold currency
                        <input name="currency" maxLength={3} pattern="[A-Za-z]{3}" required defaultValue={existing?.currency ?? ''}/>
                    </label>
                </div>
                <p>The threshold applies to the recorded contract total including tax. Submissions in another currency require the configuration owner to review the policy.</p>
            </>}
            {['always_required', 'threshold'].includes(mode) && <label className="subscription-purchase-verification">
                <input type="checkbox" name="adminDirectActivation" defaultChecked={existing?.adminDirectActivation === true}/>
                IT Admins can activate new subscriptions directly, without an approval request
            </label>}
            <fieldset className="approval-approvers">
                <legend>Authorized IT Admin decision-makers</legend>
                {!candidates.length && <p>No eligible Admin accounts are available.</p>}
                {candidates.map(approver => <label key={approver.id}>
                    <input type="checkbox" name="approverUserIds" value={approver.id}
                        defaultChecked={approvers.has(String(approver.id))}/>
                    {approver.displayName}
                </label>)}
            </fieldset>
        </fieldset>
        <p>Renewals require approval by an authorized IT Admin. Requesters cannot decide their own requests.</p>
        {error && <p className="subscription-form-error" role="alert">{error}</p>}
        <div className="admin-records-actions">
            <button type="submit" className="admin-records-button admin-records-primary" disabled={!mode || saving}>
                {saving ? 'Saving…' : 'Save approval policy'}
            </button>
        </div>
    </form>;
}

export function ApprovalPolicy({ onChange, handleSessionError }) {
    const heading = useId();
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [notice, setNotice] = useState('');
    const current = result?.attempt === attempt ? result : null;
    const policy = current?.settings?.policy;

    useEffect(() => {
        const controller = new AbortController();
        void approvalsApi.settings(controller.signal).then(settings => {
            if (!controller.signal.aborted) setResult({ attempt, settings });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ attempt, error });
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);

    function saved() {
        setNotice('Approval policy saved.');
        setAttempt(value => value + 1);
        onChange();
    }

    return <section className="admin-records-card approval-side-panel" aria-labelledby={heading}>
        <h2 id={heading}>Approval policy</h2>
        {!current && <p role="status">Loading approval policy…</p>}
        {current?.error && <div className="subscription-form-error" role="alert">
            <p>{current.error.message}</p>
            <button type="button" className="admin-records-button" onClick={() => setAttempt(value => value + 1)}>Retry</button>
        </div>}
        {notice && <p role="status">{notice}</p>}
        {current?.settings && <>
            <p>{policy ? modes[policy.mode] + (policy.mode === 'threshold'
                ? ' of ' + approvalMoney(policy.thresholdAmount, policy.currency) + '.' : '.')
                + (policy.adminDirectActivation ? ' IT Admins can activate directly without a request.' : '')
                : 'No approval policy is configured.'}</p>
            {!policy && <p>Purchases cannot be submitted or activated until an IT Admin saves a rule. The conservative
                implementation default is: an IT Manager submits, an authorized IT Admin decides, and a requester never
                decides their own request.</p>}
            <p className="approval-authorization-note">Production authorization: this setting records the application rule only.
                It does not by itself evidence a management- or Finance-approved purchase approval policy, approver list or
                threshold; confirm that authorization separately before relying on it for production purchases.</p>
            {current.settings.canConfigure && <PolicyForm key={attempt} settings={current.settings}
                onSaved={saved} handleSessionError={handleSessionError}/>}
        </>}
    </section>;
}
