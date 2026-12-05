import { useEffect, useState } from 'react';

export function useContractResource(load, handleSessionError) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    const current = result?.attempt === attempt && result.load === load ? result : null;

    useEffect(() => {
        const controller = new AbortController();
        void load(controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ attempt, load, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ attempt, load, error });
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, load]);

    return {
        ...current,
        loading: !current,
        refresh: () => setAttempt(value => value + 1),
        replace: data => setResult({ attempt, load, data }),
    };
}

export function ContractResourceStatus({ resource, label }) {
    if (resource.loading) return <p role="status">Loading {label}&hellip;</p>;
    if (!resource.error) return null;
    if ([403, 404].includes(resource.error.status)) return <p>{resource.error.message}</p>;
    return <div role="alert">
        <p>{resource.error.message || 'Could not load ' + label + '.'}</p>
        <button className="admin-records-button" type="button" onClick={resource.refresh}>Retry</button>
    </div>;
}

export function ContractActionButtons({ saving, disabled, submitLabel, onCancel }) {
    return <div className="admin-records-actions">
        <button className="admin-records-button admin-records-primary" type="submit" disabled={saving || disabled}>
            {saving ? 'Saving\u2026' : submitLabel}
        </button>
        <button className="admin-records-button" type="button" disabled={saving} onClick={onCancel}>Back</button>
    </div>;
}

// Server timestamps arrive as UTC ISO strings; show them in the app's YYYY-MM-DD style with an explicit zone.
export function RecordedAt({ value, fallback = 'Unavailable' }) {
    const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/u.exec(value) : null;
    if (!match) return value ? String(value) : fallback;
    return <time dateTime={value}>{match[1] + ' ' + match[2] + ' UTC'}</time>;
}

export function stringFields(form) {
    const values = new FormData(form);
    return name => String(values.get(name) ?? '').trim();
}
