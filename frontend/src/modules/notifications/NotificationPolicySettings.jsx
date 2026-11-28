import { AlertTriangle, CheckCircle2, LoaderCircle, Save } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { notificationsApi } from '../../api/notifications.api.js';
import { useApiSessionError } from '../auth/useApiSessionError.js';

const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

function formFrom(settings) {
    return {
        revision: settings.revision ?? null,
        renewalReminderDays: settings.renewalReminderDays,
        paymentReminderDays: settings.paymentReminderDays == null ? '' : String(settings.paymentReminderDays),
        unusedCapacityThresholdPercent: settings.unusedCapacityThresholdPercent == null ? '' : String(settings.unusedCapacityThresholdPercent),
        dailyScheduleUtc: settings.dailyScheduleUtc,
        weeklyDay: settings.weeklyScheduleUtc?.day ?? 'monday',
        weeklyTime: settings.weeklyScheduleUtc?.time ?? settings.dailyScheduleUtc,
        configuration: settings.configuration,
    };
}

export function NotificationPolicySettings() {
    const headingId = useId();
    const handleSessionError = useApiSessionError();
    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState({ status: 'loading', form: null, error: '', message: '' });

    useEffect(() => {
        const controller = new AbortController();
        setState(current => ({ ...current, status: 'loading', error: '', message: '' }));
        void notificationsApi.settings(controller.signal).then(settings => {
            if (!controller.signal.aborted) setState({ status: 'ready', form: formFrom(settings), error: '', message: '' });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setState(current => ({ ...current, status: 'error', error: error.message, message: '' }));
            }
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);

    function update(key, value) {
        setState(current => ({ ...current, form: { ...current.form, [key]: value }, error: '', message: '' }));
    }

    async function save(event) {
        event.preventDefault();
        const form = state.form;
        const payment = form.paymentReminderDays === '' ? null : Number(form.paymentReminderDays);
        const unused = form.unusedCapacityThresholdPercent === '' ? null : form.unusedCapacityThresholdPercent;
        if (payment != null && (!Number.isSafeInteger(payment) || payment < 1 || payment > 365)) {
            setState(current => ({ ...current, error: 'Payment reminder days must be a whole number from 1 to 365.' })); return;
        }
        const unusedNumber = unused == null ? null : Number(unused);
        if (unusedNumber != null && (!Number.isFinite(unusedNumber) || unusedNumber <= 0 || unusedNumber > 100)) {
            setState(current => ({ ...current, error: 'Unused capacity threshold must be greater than 0 and no more than 100.' })); return;
        }
        setState(current => ({ ...current, status: 'saving', error: '', message: '' }));
        try {
            const saved = await notificationsApi.saveSettings({
                expectedRevision: form.revision,
                renewalReminderDays: form.renewalReminderDays,
                paymentReminderDays: payment,
                unusedCapacityThresholdPercent: unused,
                dailyScheduleUtc: form.dailyScheduleUtc,
                weeklyScheduleUtc: { day: form.weeklyDay, time: form.weeklyTime },
            });
            setState({ status: 'ready', form: formFrom(saved), error: '', message: 'Notification policy saved.' });
            window.dispatchEvent(new Event('notification-inbox-changed'));
        } catch (error) {
            if (!handleSessionError(error)) setState(current => ({ ...current, status: 'ready', error: error.message, message: '' }));
        }
    }

    const form = state.form;
    return <section id="notification-policy" className="notification-settings admin-tools__panel" aria-labelledby={headingId}>
        <div className="admin-tools__panel-header"><div><h2 id={headingId}>Notification policy and schedules</h2>
            <p>UTC schedules apply when the backend scheduler is enabled. Empty alert thresholds remain unconfigured.</p></div></div>
        {state.status === 'loading' && !form && <p role="status" className="notification-settings__status"><LoaderCircle className="notification-spinner" size={18}/> Loading notification policy…</p>}
        {state.status === 'error' && !form && <div role="alert" className="notification-settings__error"><p>{state.error}</p>
            <button className="admin-records-button" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
        {form && <form onSubmit={save}>
            {form.configuration?.missing?.length > 0 ? <div className="notification-settings__warning">
                <AlertTriangle size={19} aria-hidden="true"/><div><strong>Policy configuration required</strong>
                    <ul>{form.configuration.missing.map(item => <li key={item.key}>{item.message}</li>)}</ul></div></div>
                : <p className="notification-settings__configured"><CheckCircle2 size={18} aria-hidden="true"/> Alert thresholds are configured.</p>}
            <div className="notification-settings__grid">
                <label>Payment reminder period (days)<input type="number" min="1" max="365" step="1"
                    value={form.paymentReminderDays} placeholder="Not configured" onChange={event => update('paymentReminderDays', event.target.value)}/>
                    <small>Leave empty to keep pending-payment alerts disabled.</small></label>
                <label>Unused capacity threshold (%)<input type="number" min="0.01" max="100" step="0.01"
                    value={form.unusedCapacityThresholdPercent} placeholder="Not configured"
                    onChange={event => update('unusedCapacityThresholdPercent', event.target.value)}/>
                    <small>Leave empty to keep weekly unused-capacity alerts disabled.</small></label>
                <label>Daily checks (UTC)<input type="time" step="60" required value={form.dailyScheduleUtc}
                    onChange={event => update('dailyScheduleUtc', event.target.value)}/>
                    <small>Renewal, expiry, and configured payment checks.</small></label>
                <label>Weekly check day<select value={form.weeklyDay} onChange={event => update('weeklyDay', event.target.value)}>
                    {weekdays.map(day => <option key={day} value={day}>{day[0].toUpperCase() + day.slice(1)}</option>)}</select></label>
                <label>Weekly check time (UTC)<input type="time" step="60" required value={form.weeklyTime}
                    onChange={event => update('weeklyTime', event.target.value)}/></label>
            </div>
            <p className="notification-settings__windows">Renewal reminder windows: <strong>{form.renewalReminderDays.join(', ')} days</strong>, plus each subscription-specific notice period.</p>
            {state.error && <p className="notification-settings__error" role="alert">{state.error}</p>}
            {state.message && <p className="notification-settings__success" role="status">{state.message}</p>}
            <button className="admin-records-button admin-records-primary" type="submit" disabled={state.status === 'saving'}>
                <Save size={17} aria-hidden="true"/>{state.status === 'saving' ? 'Saving…' : 'Save notification policy'}</button>
        </form>}
    </section>;
}
