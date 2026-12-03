import { buhNameLabel } from './organizationPages.js';

function OrganizationSelect({ label, placeholder, value, options, optionLabel, onChange, required, disabled }) {
    return <label className="organization-field">{label}
        <select value={value} onChange={event => onChange(event.target.value)} required={required} disabled={disabled}>
            <option value="">{placeholder}</option>
            {options.map(option => <option key={option.id} value={option.id}>{optionLabel(option)}</option>)}
        </select>
    </label>;
}

const matchesId = (item, id) => item != null && String(item.id) === id;

function withSavedChoice(options, saved, selectedId) {
    if (!matchesId(saved, selectedId) || options.some(item => matchesId(item, selectedId))) return options;
    return [...options, saved];
}

export function CostCenterOrganizationFields({ value, onChange, organization, form = false, locked = false, center }) {
    const available = items => (items ?? []).filter(item => !form || item.status?.toLowerCase() === 'active');
    const buhs = available(organization?.buhs);
    const buhAvailable = !form || buhs.some(buh => matchesId(buh, value.buhId));
    const divisions = available(organization?.divisions).filter(division =>
        buhAvailable && matchesId(division.buh, value.buhId));
    const divisionAvailable = !form || divisions.some(division => matchesId(division, value.divisionId));
    const departments = available(organization?.departments).filter(department =>
        divisionAvailable && matchesId(department.division, value.divisionId) && matchesId(department.buh, value.buhId));
    const missingOrganization = !organization;
    return <div className="cost-center-organization-fields">
        <OrganizationSelect label="BUH" placeholder={form ? 'Choose a BUH' : 'All BUHs'} value={value.buhId}
            options={withSavedChoice(buhs, center?.buh, value.buhId)} optionLabel={buhNameLabel}
            required={form} disabled={locked || missingOrganization}
            onChange={buhId => onChange({ buhId, divisionId: '', departmentId: '' })}/>
        <OrganizationSelect label="Division" placeholder={form ? 'Choose a division' : 'All divisions'} value={value.divisionId}
            options={withSavedChoice(divisions, center?.division, value.divisionId)}
            optionLabel={division => division.divisionName} required={form}
            disabled={locked || missingOrganization || !value.buhId}
            onChange={divisionId => onChange({ divisionId, departmentId: '' })}/>
        <OrganizationSelect label="Department" placeholder={form ? 'Choose a department' : 'All departments'} value={value.departmentId}
            options={withSavedChoice(departments, center?.department, value.departmentId)}
            optionLabel={department => department.departmentName} required={form}
            disabled={locked || missingOrganization || !value.divisionId} onChange={departmentId => onChange({ departmentId })}/>
    </div>;
}
