import { buhNameLabel } from './organizationPages.js';

function OrganizationSelect({ label, placeholder, value, options, optionLabel, onChange, required, disabled }) {
    return <label className="organization-field">{label}
        <select value={value} onChange={event => onChange(event.target.value)} required={required} disabled={disabled}>
            <option value="">{placeholder}</option>
            {options.map(option => <option key={option.id} value={option.id}>{optionLabel(option)}</option>)}
        </select>
    </label>;
}

export function CostCenterOrganizationFields({ value, onChange, organization, form = false, locked = false, center }) {
    const buhs = (organization?.buhs ?? []).filter(buh =>
        !form || buh.status?.toLowerCase() === 'active' || String(buh.id) === String(center?.buh?.id));
    const divisions = (organization?.divisions ?? []).filter(division => String(division.buh?.id) === value.buhId);
    const departments = (organization?.departments ?? []).filter(department => String(department.division?.id) === value.divisionId
        && String(department.buh?.id) === value.buhId);
    const missingOrganization = !organization;
    return <div className="cost-center-organization-fields">
        <OrganizationSelect label="BUH" placeholder={form ? 'Choose a BUH' : 'All BUHs'} value={value.buhId}
            options={buhs} optionLabel={buhNameLabel} required={form} disabled={locked || missingOrganization}
            onChange={buhId => onChange({ buhId, divisionId: '', departmentId: '' })}/>
        <OrganizationSelect label="Division" placeholder={form ? 'Choose a division' : 'All divisions'} value={value.divisionId}
            options={divisions} optionLabel={division => division.divisionName} required={form}
            disabled={locked || missingOrganization || !value.buhId}
            onChange={divisionId => onChange({ divisionId, departmentId: '' })}/>
        <OrganizationSelect label="Department" placeholder={form ? 'Choose a department' : 'All departments'} value={value.departmentId}
            options={departments} optionLabel={department => department.departmentName} required={form}
            disabled={locked || missingOrganization || !value.divisionId} onChange={departmentId => onChange({ departmentId })}/>
    </div>;
}
