import { useCallback, useEffect, useId, useState } from 'react';
import { getBusinessUserReport, getBusinessUserScope } from '../../api/dashboard.api.js';
import { ApiError } from '../../api/client.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceAmount, formatFinanceMoney } from '../finance/finance-presentation.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { BuhExpenditureChart } from './BuhExpenditureChart.jsx';
import './business-user-dashboard.css';

const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];
const monthOptions = monthNames.map((name, index) => ({ id: index + 1, name }));
const defaultFilters = { divisionId: '', departmentId: '', month: '' };
const grantGroups = [
    ['buh', 'BUH grants'], ['division', 'Division grants'], ['department', 'Department grants'],
];
const expenditureCards = [
    ['currentMonth', 'Current Month Expenditure'],
    ['previousMonth', 'Previous Month Expenditure'],
    ['yearToDate', 'Year-to-Date Expenditure'],
    ['monthChange', 'Month-over-Month Change'],
];
const expenditureBreakdowns = [
    ['monthly', 'Monthly Expenditure Trend', 'Month'],
    ['divisions', 'Division-wise Expenditure', 'Division'],
    ['departments', 'Department-wise Expenditure', 'Department'],
    ['categories', 'Subscription Category-wise Expenditure', 'Category'],
    ['vendors', 'Vendor-wise Expenditure', 'Vendor'],
    ['subscriptions', 'Subscription-wise Expenditure', 'Subscription'],
];
const categoryColumns = ['Subscription category', 'Currency', 'Current month cost', 'Previous month cost', 'Variance', 'Variance %'];
const subscriptionColumns = ['Subscription', 'Product', 'Vendor', 'Category', 'Division', 'Department'];
const noExpenditure = 'No approved expenditure for this selection.';
const notAvailable = '\u2014';

function DashboardFilter({ id, label, placeholder, value = '', options = [], onChange, disabled, description }) {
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

function DashboardNotice({ message, retry }) {
    return <div className="dashboard-card buh-notice">
        <p role={retry ? 'alert' : 'status'}>{message}</p>
        {retry && <button type="button" className="dashboard-secondary" onClick={retry}>Try again</button>}
    </div>;
}

function ExpenditureCard({ title, amounts, period, unavailable, comparison }) {
    return <div className="dashboard-card buh-metric">
        <h3>{title}</h3>
        {period && <small>{period}</small>}
        {unavailable ? <p>Unavailable</p> : amounts?.length ? <ul className="buh-monetary-values">
            {amounts.map(({ currency, amount, percentage }) => <li key={currency}>
                <strong>{formatFinanceMoney(currency, amount) ?? 'Unavailable'}</strong>
                {comparison && percentage != null && <span>{percentage}%</span>}
            </li>)}
        </ul> : <p className="buh-empty-metric">{comparison ? 'No comparable posted periods.' : noExpenditure}</p>}
    </div>;
}

function CategoryComparison({ rows, periods, unavailable }) {
    const heading = useId();
    return <section className="dashboard-card buh-active-subscriptions" aria-labelledby={heading}>
        <h2 id={heading}>Monthly category comparison</h2>
        {unavailable ? <p>Unavailable</p> : rows?.length ? <>
            <p className="buh-comparison-note">
                {periods.currentMonth && periods.previousMonth && <>{periods.currentMonth} compared with {periods.previousMonth}. </>}
                A dash marks a value without enough recorded data.
            </p>
            <AdminDataTable headingId={heading} columns={categoryColumns} className="buh-category-table" paginationKey={rows}>
                {rows.map(row => <tr key={row.id + '-' + row.currency}>
                    <td>{row.name ?? notAvailable}</td><td>{row.currency}</td>
                    <td>{formatFinanceAmount(row.currentAmount) ?? notAvailable}</td>
                    <td>{formatFinanceAmount(row.previousAmount) ?? notAvailable}</td>
                    <td>{formatFinanceAmount(row.varianceAmount) ?? notAvailable}</td>
                    <td>{row.variancePercentage == null ? notAvailable : row.variancePercentage + '%'}</td>
                </tr>)}
            </AdminDataTable>
        </> : <p>{noExpenditure}</p>}
    </section>;
}

function ActiveSubscriptions({ items }) {
    const heading = useId();
    return <section className="dashboard-card buh-active-subscriptions" aria-labelledby={heading}>
        <h2 id={heading}>Active subscriptions in scope</h2>
        {items.length ? <AdminDataTable headingId={heading} columns={subscriptionColumns}
            className="buh-active-subscriptions-table" paginationKey={items}>
            {items.map(item => <tr key={item.id}>
                <td>{item.subscriptionName ?? notAvailable}</td><td>{item.productName ?? notAvailable}</td>
                <td>{item.vendorName ?? notAvailable}</td><td>{item.categoryName ?? notAvailable}</td>
                <td>{item.divisionName ?? notAvailable}</td><td>{item.departmentName ?? notAvailable}</td>
            </tr>)}
        </AdminDataTable> : <p>No active subscriptions match the selected organization scope.</p>}
    </section>;
}

function ExpenditureReport({ report, showDivisionBreakdown }) {
    const { expenditure, activeSubscriptions: active } = report;
    const unavailable = !['ready', 'empty'].includes(expenditure.status);
    const { currentMonth, previousMonth, yearStart } = expenditure.periods ?? {};
    const periods = {
        currentMonth, previousMonth,
        yearToDate: yearStart && currentMonth ? yearStart + ' to ' + currentMonth : null,
        monthChange: previousMonth && currentMonth ? previousMonth + ' to ' + currentMonth : null,
    };
    const posted = expenditure.postedActiveSubscriptions;
    const hasPostedCount = Number.isSafeInteger(posted?.count) && posted.count >= 0;
    const activeCount = Number.isSafeInteger(active.count) && active.count >= 0
        ? active.count : Array.isArray(active.items) ? active.items.length : null;
    return <>
        <section aria-labelledby="buh-summary-heading" className="buh-report-section">
            <h2 id="buh-summary-heading">Summary</h2>
            {unavailable ? <p>No verified expenditure data available.</p> : expenditure.status === 'empty'
                ? <p>No approved expenditure has been posted for the selected organization and period.</p>
                : <p>Approved, posted ledger amounts in their recorded currencies{report.reporting?.basis === 'calendar'
                    ? ' using the calendar year' : ''}.</p>}
            <div className="buh-summary-grid">
                {expenditureCards.map(([key, title]) => <ExpenditureCard key={key} title={title} period={periods[key]}
                    amounts={expenditure[key]} comparison={key === 'monthChange'} unavailable={unavailable}/>)}
                {hasPostedCount && <div className="dashboard-card buh-metric">
                    <h3>Active Subscriptions</h3>
                    <small>With approved ledger expenditure{posted.month ? ' in ' + posted.month : ''}</small>
                    <p>{posted.count.toLocaleString()}</p>
                </div>}
                <div className="dashboard-card buh-metric">
                    <h3>{hasPostedCount ? 'Operational Active Subscriptions' : 'Active Subscriptions'}</h3>
                    <p>{activeCount?.toLocaleString() ?? 'Unavailable'}</p>
                </div>
            </div>
        </section>
        <section aria-labelledby="buh-expenditure-heading" className="buh-report-section">
            <h2 id="buh-expenditure-heading">Expenditure breakdown</h2>
            <div className="buh-chart-grid">
                {expenditureBreakdowns.filter(([key]) => key !== 'divisions' || showDivisionBreakdown)
                    .map(([key, title, label]) => <BuhExpenditureChart key={key} title={title} label={label}
                        rows={expenditure[key]} unavailable={unavailable}/>)}
            </div>
        </section>
        <CategoryComparison rows={expenditure.categoryComparison} periods={periods} unavailable={unavailable}/>
        {Array.isArray(active.items) && <ActiveSubscriptions items={active.items}/>}
    </>;
}

function ScopedReport({ scope, handleSessionError, loseAccess }) {
    const [draftFilters, setDraftFilters] = useState(defaultFilters);
    const [appliedFilters, setAppliedFilters] = useState(defaultFilters);
    const [report, setReport] = useState({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        void getBusinessUserReport(appliedFilters, controller.signal).then(data => {
            if (!controller.signal.aborted) setReport({ status: 'ready', data });
        }, error => {
            if (controller.signal.aborted || handleSessionError(error)) return;
            if (error instanceof ApiError && (error.status === 403 || error.status === 503)) {
                loseAccess(error);
                return;
            }
            setReport({ status: 'error' });
        });
        return () => controller.abort();
    }, [appliedFilters, attempt, handleSessionError, loseAccess]);

    const departments = draftFilters.divisionId
        ? scope.departments.filter(department => String(department.divisionId) === draftFilters.divisionId)
        : scope.departments;
    const hasDivisionAccess = scope.divisions.length > 0;
    const fixedDepartment = !hasDivisionAccess && departments.length === 1 ? departments[0] : null;
    const options = { divisionId: scope.divisions, departmentId: departments, month: monthOptions };
    const draftEntries = Object.entries(draftFilters);
    const canApply = draftEntries.some(([name, value]) => value !== appliedFilters[name])
        && draftEntries.every(([name, value]) => !value || options[name].some(option => String(option.id) === value));
    const hasAppliedFilters = Object.values(appliedFilters).some(Boolean);
    const canReset = hasAppliedFilters || Object.values(draftFilters).some(Boolean);

    function changeFilter(name, value) {
        setDraftFilters(current => ({
            ...current,
            [name]: value,
            ...(name === 'divisionId' && { departmentId: '' }),
        }));
    }

    function applyFilters(event) {
        event.preventDefault();
        if (!canApply) return;
        setReport({ status: 'loading' });
        setAppliedFilters(draftFilters);
    }

    function resetFilters() {
        setDraftFilters(defaultFilters);
        if (hasAppliedFilters) {
            setReport({ status: 'loading' });
            setAppliedFilters(defaultFilters);
        }
    }

    return <>
        <section className="dashboard-card buh-scope" aria-labelledby="buh-scope-heading">
            <h2 id="buh-scope-heading">Authorized organization scope</h2>
            <dl>
                {scope.grants ? grantGroups.map(([level, label]) => {
                    const grants = scope.grants.filter(grant => grant.level === level);
                    return grants.length > 0 && <div key={level}>
                        <dt>{label}</dt>
                        <dd><ul>{grants.map(grant => <li key={grant.id}>{grant.name}</li>)}</ul></dd>
                    </div>;
                }) : <>
                    <div><dt>BUH Head</dt><dd>{scope.headName}</dd></div>
                    <div><dt>Authorized BUH</dt><dd>{scope.buh.name}</dd></div>
                </>}
                {hasDivisionAccess && <div>
                    <dt>Authorized Divisions</dt>
                    <dd><ul>{scope.divisions.map(division => <li key={division.id}>{division.name}</li>)}</ul></dd>
                </div>}
                <div>
                    <dt>Authorized Departments</dt>
                    <dd>{scope.departments.length ? <ul>{scope.departments.map(department =>
                        <li key={department.id}>{department.name}</li>)}</ul> : 'None assigned'}</dd>
                </div>
            </dl>
        </section>
        <section className="dashboard-card buh-filters" aria-labelledby="buh-filters-heading">
            <h2 id="buh-filters-heading">Report filters</h2>
            <form onSubmit={applyFilters}>
                <div className="buh-filter-grid">
                    <DashboardFilter id="buh-financial-year" label="Financial Year" placeholder="Unavailable" disabled
                        description="An approved financial year has not been configured."/>
                    <DashboardFilter id="buh-month" label="Month" placeholder="All months" value={draftFilters.month}
                        options={monthOptions} onChange={value => changeFilter('month', value)}/>
                    {hasDivisionAccess && <DashboardFilter id="buh-division" label="Division"
                        placeholder="All authorized divisions" value={draftFilters.divisionId} options={scope.divisions}
                        onChange={value => changeFilter('divisionId', value)}/>}
                    <DashboardFilter id="buh-department" label="Department"
                        placeholder={fixedDepartment?.name ?? 'All authorized departments'} value={draftFilters.departmentId}
                        options={fixedDepartment ? [] : departments} disabled={Boolean(fixedDepartment) || !departments.length}
                        onChange={value => changeFilter('departmentId', value)}/>
                </div>
                <div className="buh-filter-actions">
                    <button type="button" className="dashboard-secondary" disabled={!canReset} onClick={resetFilters}>Reset</button>
                    <button type="submit" className="dashboard-secondary buh-apply" disabled={!canApply}>Apply</button>
                </div>
            </form>
        </section>
        {report.status === 'loading' && <DashboardNotice message="Loading report..."/>}
        {report.status === 'error' && <DashboardNotice message="The report could not be loaded." retry={() => {
            setReport({ status: 'loading' });
            setAttempt(current => current + 1);
        }}/>}
        {report.status === 'ready' && <ExpenditureReport report={report.data} showDivisionBreakdown={hasDivisionAccess}/>}
    </>;
}

export function BusinessUserDashboard() {
    const { clearSession, checkSession } = useAuth();
    const [scope, setScope] = useState({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    const handleSessionError = useCallback(error => {
        if (!(error instanceof ApiError)) return false;
        if (error.status === 401) {
            clearSession('expired');
            return true;
        }
        if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
            checkSession();
            return true;
        }
        return false;
    }, [checkSession, clearSession]);

    const loseAccess = useCallback(error => {
        setScope({ status: 'error', denied: error instanceof ApiError && error.status === 403 });
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void getBusinessUserScope(controller.signal).then(data => {
            if (!controller.signal.aborted) setScope({ status: 'ready', data });
        }, error => {
            if (!controller.signal.aborted && !handleSessionError(error)) loseAccess(error);
        });
        return () => controller.abort();
    }, [attempt, handleSessionError, loseAccess]);

    return <div className="buh-dashboard">
        {scope.status === 'loading' && <DashboardNotice message="Checking organization access..."/>}
        {scope.status === 'error' && <DashboardNotice
            message={scope.denied ? 'Organization access was denied. Contact your IT administrator.'
                : 'Organization access could not be verified.'}
            retry={() => {
                setScope({ status: 'loading' });
                setAttempt(current => current + 1);
            }}/>}
        {scope.status === 'ready' && <ScopedReport scope={scope.data}
            handleSessionError={handleSessionError} loseAccess={loseAccess}/>}
    </div>;
}
