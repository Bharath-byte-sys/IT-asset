import { useEffect, useState } from 'react';
import { userAccessApi } from '../../../api/user-access.api.js';
import { scopeLevels } from './access-presentation.js';

export const emptyScope = { level: '', buhId: '', divisionId: '', departmentId: '' };

export function scopePayload({ level, buhId, divisionId, departmentId }) {
    if (!level || !buhId || (level !== 'buh' && !divisionId) || (level === 'department' && !departmentId)) return null;
    return { level, buhId: buhId === 'unassigned' ? null : Number(buhId),
        ...(level !== 'buh' && { divisionId: Number(divisionId) }),
        ...(level === 'department' && { departmentId: Number(departmentId) }) };
}

function OrganizationSelect({ label, placeholder, value, choices, onChange, disabled }) {
    return <label className="admin-tools__field">{label}
        <select required value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
            <option value="">{placeholder}</option>
            {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
        </select>
    </label>;
}

export function ScopeFields({ value, onChange, handleSessionError }) {
    const [options, setOptions] = useState(null);
    const [error, setError] = useState('');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        void userAccessApi.getScopeOptions(controller.signal).then(data => {
            if (!controller.signal.aborted) setOptions(data);
        }).catch(failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) setError(failure.message);
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);

    const divisions = options?.divisions ?? [];
    const buhs = options?.buhs ?? [];
    const hasUnassignedDivisions = divisions.some(division => division.buhId == null);
    const buhChoices = hasUnassignedDivisions && value.level !== 'buh'
        ? [...buhs, { id: 'unassigned', name: 'Divisions without a BUH' }] : buhs;
    const listedDivisions = divisions.filter(division => String(division.buhId ?? 'unassigned') === value.buhId);
    const departments = (options?.departments ?? []).filter(department => String(department.divisionId) === value.divisionId);
    return <div className="user-access-scope-fields">
        {error && <div className="user-access-error" role="alert"><p>{error}</p>
            <button className="admin-records-button" type="button" onClick={() => {
                setError(''); setAttempt(attempt + 1);
            }}>Retry organization options</button></div>}
        {!options && !error && <p role="status">Loading organization choices…</p>}
        <label className="admin-tools__field">Scope level
            <select value={value.level} required disabled={!options}
                onChange={event => onChange({ ...emptyScope, level: event.target.value })}>
                <option value="">Choose a scope level</option>
                {Object.entries(scopeLevels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
        </label>
        {value.level && <OrganizationSelect label="BUH" placeholder="Choose a BUH" value={value.buhId} choices={buhChoices}
            onChange={buhId => onChange({ ...value, buhId, divisionId: '', departmentId: '' })}/>}
        {value.level && value.level !== 'buh' && <OrganizationSelect label="Division" placeholder="Choose a division"
            value={value.divisionId} disabled={!value.buhId} choices={listedDivisions}
            onChange={divisionId => onChange({ ...value, divisionId, departmentId: '' })}/>}
        {value.level === 'department' && <OrganizationSelect label="Department" placeholder="Choose a department"
            value={value.departmentId} disabled={!value.divisionId} choices={departments}
            onChange={departmentId => onChange({ ...value, departmentId })}/>}
    </div>;
}
