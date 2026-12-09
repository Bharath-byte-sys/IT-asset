import { useId, useState } from 'react';
import { changeDashboardFilter } from './staff-dashboard-filters.js';

const months = Array.from({ length: 12 }, (_, index) => ({
    id: String(index + 1),
    name: new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, index, 1))),
}));

export function dashboardStatusLabel(status) {
    if (typeof status !== 'string' || !status) return 'Unavailable';
    return status[0].toUpperCase() + status.slice(1).replaceAll('_', ' ');
}

function DashboardSelect({ name, label, value, choices, emptyLabel, disabled, onChange, describedBy }) {
    return <label className="admin-overview__filter">
        <span>{label}</span>
        <select name={name} value={value ?? ''} disabled={disabled} aria-describedby={describedBy}
            onChange={event => onChange(name, event.target.value)}>
            <option value="">{emptyLabel}</option>
            {choices.map(({ id, name: text }) => <option key={id} value={id}>{text}</option>)}
        </select>
    </label>;
}

export function StaffDashboardFilters({ applied, options, loading, onApply, onReset }) {
    const [draft, setDraft] = useState(() => {
        if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(applied.month ?? '')) return applied;
        const [year, month] = applied.month.split('-');
        return { ...applied, calendarYear: applied.calendarYear ?? year, month: String(Number(month)) };
    });
    const fiscalNote = useId();
    const { buhs = [], divisions = [], departments = [], vendors = [], statuses = [], calendarYears = [], financialYears = [] } = options ?? {};
    const availableDivisions = divisions.filter(division => !draft.buhId || String(division.buhId) === draft.buhId);
    const divisionIds = new Set(availableDivisions.map(division => String(division.id)));
    const availableDepartments = departments.filter(department => draft.divisionId
        ? String(department.divisionId) === draft.divisionId
        : !draft.buhId || divisionIds.has(String(department.divisionId)));
    const years = [...new Set([...calendarYears.map(String), ...(/^\d{4}$/.test(draft.calendarYear ?? '') ? [draft.calendarYear] : [])])]
        .sort((left, right) => Number(right) - Number(left));
    const fields = [
        { key: 'calendarYear', label: 'Calendar Year', empty: 'Current year', choices: years.map(year => ({ id: year, name: year })) },
        { key: 'month', label: 'Month', empty: 'All months', choices: months },
        { key: 'buhId', label: 'BUH', empty: 'All BUHs', choices: buhs },
        { key: 'divisionId', label: 'Division', empty: 'All divisions', choices: availableDivisions },
        { key: 'departmentId', label: 'Department', empty: 'All departments', choices: availableDepartments },
        { key: 'vendorId', label: 'Vendor', empty: 'All vendors', choices: vendors },
        { key: 'status', label: 'Subscription Status', empty: 'All statuses', choices: statuses.map(id => ({ id, name: dashboardStatusLabel(id) })) },
    ];
    const submit = (event) => {
        event.preventDefault();
        onApply(draft);
    };
    const update = (key, value) => setDraft(current => changeDashboardFilter(current, key, value));
    function reset() {
        setDraft({});
        onReset();
    }
    return <form className="admin-overview__panel admin-overview__filter-panel" onSubmit={submit}>
        <fieldset>
            <legend>Dashboard filters</legend>
            <div className="admin-overview__filter-grid">
                <DashboardSelect name="financialYear" label="Financial Year" value={draft.financialYear}
                    choices={financialYears.map(year => ({ id: year, name: 'FY ' + year }))}
                    emptyLabel="All financial years" disabled={!options} describedBy={fiscalNote} onChange={update}/>
                {fields.map(({ key, label, empty, choices }) => <DashboardSelect key={key}
                    name={key} label={label} value={draft[key]} emptyLabel={empty}
                    choices={choices} disabled={!options} onChange={update}/>)}
            </div>
        </fieldset>
        <div className="admin-overview__filter-footer">
            <p id={fiscalNote}>Financial years run April to March. Choose a financial year or a calendar year and month.</p>
            <div className="admin-overview__filter-actions">
                <button className="admin-overview__panel-link" type="button" onClick={reset}>Reset</button>
                <button className="admin-overview__apply" type="submit" disabled={!options || loading}>Apply</button>
            </div>
        </div>
    </form>;
}
