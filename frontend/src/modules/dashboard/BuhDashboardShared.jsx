export function DashboardFilter({ id, label, placeholder, value = '', options = [], onChange, disabled, description }) {
    return <div className="buh-filter">
        <label htmlFor={id}>{label}</label>
        <select id={id} value={value} disabled={disabled}
            aria-describedby={description ? id + '-description' : undefined}
            onChange={onChange ? event => onChange(event.target.value) : undefined}>
            <option value="">{placeholder}</option>
            {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
        {description && <p id={id + '-description'}>{description}</p>}
    </div>;
}

export function DashboardNotice({ message, retry }) {
    return <div className="dashboard-card buh-notice">
        <p role={retry ? 'alert' : 'status'}>{message}</p>
        {retry && <button type="button" className="dashboard-secondary" onClick={retry}>Try again</button>}
    </div>;
}

const grantGroups = [['buh', 'BUH'], ['division', 'Division'], ['department', 'Department']];

// The one-line scope label: the granted BUH names, otherwise the granted divisions or departments.
export function scopeSummary(scope) {
    if (!scope.grants) return { label: 'BUH', names: [scope.buh?.name].filter(Boolean) };
    for (const [level, label] of grantGroups) {
        const names = scope.grants.filter(grant => grant.level === level).map(grant => grant.name);
        if (names.length) return { label: names.length > 1 ? label + 's' : label, names };
    }
    return { label: 'Scope', names: [] };
}

function ScopeDetails({ scope }) {
    return <details className="buh-scope-details">
        <summary>Full scope details</summary>
        <dl>
            {scope.grants ? grantGroups.map(([level, label]) => {
                const grants = scope.grants.filter(grant => grant.level === level);
                return grants.length > 0 && <div key={level}>
                    <dt>{label} grants</dt>
                    <dd><ul>{grants.map(grant => <li key={grant.id}>{grant.name}</li>)}</ul></dd>
                </div>;
            }) : <>
                <div><dt>BUH Head</dt><dd>{scope.headName}</dd></div>
                <div><dt>Authorized BUH</dt><dd>{scope.buh.name}</dd></div>
            </>}
            {scope.divisions.length > 0 && <div>
                <dt>Authorized Divisions</dt>
                <dd><ul>{scope.divisions.map(division => <li key={division.id}>{division.name}</li>)}</ul></dd>
            </div>}
            <div>
                <dt>Authorized Departments</dt>
                <dd>{scope.departments.length ? <ul>{scope.departments.map(department =>
                    <li key={department.id}>{department.name}</li>)}</ul> : 'None assigned'}</dd>
            </div>
        </dl>
    </details>;
}

// Compact "Authorized organization scope" strip: scope name, Division and Department filters, optional extra
// filters, Apply/Reset, and the full grant list behind a disclosure.
export function ScopeFilterBar({ idPrefix, scope, filters, onChange, onApply, onReset, canApply, canReset, children }) {
    const { label, names } = scopeSummary(scope);
    const departments = filters.divisionId
        ? scope.departments.filter(department => String(department.divisionId) === filters.divisionId)
        : scope.departments;
    const hasDivisionAccess = scope.divisions.length > 0;
    const fixedDepartment = !hasDivisionAccess && departments.length === 1 ? departments[0] : null;
    const heading = idPrefix + '-scope-heading';
    return <section className="dashboard-card buh-scope-bar" aria-labelledby={heading}>
        <h2 id={heading} className="buh-visually-hidden">Authorized organization scope</h2>
        <form onSubmit={onApply}>
            <div className="buh-scope-name">
                <span>{label}</span>
                <strong title={names.join(', ')}>{names.length ? names.join(', ') : 'Not assigned'}</strong>
            </div>
            {hasDivisionAccess && <DashboardFilter id={idPrefix + '-division'} label="Division"
                placeholder="All authorized divisions" value={filters.divisionId} options={scope.divisions}
                onChange={value => onChange('divisionId', value)}/>}
            <DashboardFilter id={idPrefix + '-department'} label="Department"
                placeholder={fixedDepartment?.name ?? 'All authorized departments'} value={filters.departmentId}
                options={fixedDepartment ? [] : departments} disabled={Boolean(fixedDepartment) || !departments.length}
                onChange={value => onChange('departmentId', value)}/>
            {children}
            <div className="buh-filter-actions">
                <button type="button" className="dashboard-secondary" disabled={!canReset} onClick={onReset}>Reset</button>
                <button type="submit" className="dashboard-secondary buh-apply" disabled={!canApply}>Apply</button>
            </div>
        </form>
        <ScopeDetails scope={scope}/>
    </section>;
}

export function departmentOptions(scope, divisionId) {
    return divisionId ? scope.departments.filter(department => String(department.divisionId) === divisionId) : scope.departments;
}
