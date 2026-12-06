import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getBusinessUserReport, getBusinessUserSampleScenarios, getBusinessUserScope } from '../../api/dashboard.api.js';
import { ApiError } from '../../api/client.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceAmount, formatFinanceMoney } from '../finance/finance-presentation.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { BuhExpenditureChart } from './BuhExpenditureChart.jsx';
import { DashboardFilter, DashboardNotice, ScopeFilterBar, departmentOptions } from './BuhDashboardShared.jsx';
import { BuhPhysicalAssets } from './BuhPhysicalAssets.jsx';
import { BuhSampleSubscriptions } from './BuhSampleSubscriptions.jsx';
import './business-user-dashboard.css';

const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];
const monthOptions = monthNames.map((name, index) => ({ id: index + 1, name }));
const defaultFilters = { divisionId: '', departmentId: '', month: '' };
const expenditureCards = [
    ['currentMonth', 'Current Month Expenditure'],
    ['previousMonth', 'Previous Month Expenditure'],
    ['yearToDate', 'Year-to-Date Expenditure'],
    ['monthChange', 'Monthly Cost Change'],
];
const expenditureBreakdowns = [
    ['monthly', 'Monthly Expenditure Trend', 'Month'],
    ['divisions', 'Division-wise Expenditure', 'Division'],
    ['departments', 'Department-wise Expenditure', 'Department'],
    ['categories', 'Subscription Category-wise Expenditure', 'Category'],
    ['vendors', 'Vendor-wise Expenditure', 'Vendor'],
];
const categoryColumns = ['Category', 'Currency', 'Current Month Cost', 'Previous Month Cost', 'Variance', 'Variance %'];
const subscriptionColumns = ['Subscription', 'Product', 'Vendor', 'Category', 'Division', 'Department'];
const notPosted = 'Not posted';
const notAvailable = '\u2014';

// An empty ledger is explained once in the Summary notice; cards then show a neutral "Not posted", never a zero or estimate.
function ExpenditureCard({ title, amounts, period, unavailable, comparison }) {
    return <div className="dashboard-card buh-metric">
        <h3>{title}</h3>
        {period && <small>{period}</small>}
        {unavailable ? <p>Unavailable</p> : amounts?.length ? <ul className="buh-monetary-values">
            {amounts.map(({ currency, amount, percentage }) => <li key={currency}>
                <strong>{formatFinanceMoney(currency, amount) ?? 'Unavailable'}</strong>
                {comparison && percentage != null && <span>{percentage}%</span>}
            </li>)}
        </ul> : <p className="buh-empty-metric">{comparison ? 'No comparable posted months' : notPosted}</p>}
    </div>;
}

function CategoryComparison({ rows, periods, unavailable }) {
    const heading = useId();
    return <section className="dashboard-card buh-active-subscriptions" aria-labelledby={heading}>
        <h2 id={heading}>Current vs Previous Month by Category</h2>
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
        </> : <p>No category has posted expenditure in either month.</p>}
    </section>;
}

function ActiveSubscriptions({ items }) {
    const heading = useId();
    return <section className="dashboard-card buh-active-subscriptions" aria-labelledby={heading}>
        <h2 id={heading}>Active subscriptions in scope</h2>
        <AdminDataTable headingId={heading} columns={subscriptionColumns}
            className="buh-active-subscriptions-table" paginationKey={items}>
            {items.map(item => <tr key={item.id}>
                <td>{item.subscriptionName ?? notAvailable}</td><td>{item.productName ?? notAvailable}</td>
                <td>{item.vendorName ?? notAvailable}</td><td>{item.categoryName ?? notAvailable}</td>
                <td>{item.divisionName ?? notAvailable}</td><td>{item.departmentName ?? notAvailable}</td>
            </tr>)}
        </AdminDataTable>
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
    const activeCount = Number.isSafeInteger(active.count) && active.count >= 0
        ? active.count : Array.isArray(active.items) ? active.items.length : null;
    const empty = !unavailable && expenditure.status === 'empty';
    return <>
        <section aria-labelledby="buh-summary-heading" className="buh-report-section">
            <h2 id="buh-summary-heading">Summary</h2>
            {unavailable ? <p>No verified expenditure data available.</p> : expenditure.status === 'empty'
                ? <div className="buh-empty-state" role="status">
                    <strong>No approved expenditure posted</strong>
                    <span>For the selected organization and period, official expenditure needs a Finance-approved accounting
                        policy and posted cost allocations. Unverified source prices are excluded.</span>
                </div>
                : <p>Approved, posted ledger amounts in their recorded currencies{report.reporting?.basis === 'calendar'
                    ? ' using the calendar year' : ''}.</p>}
            <div className="buh-summary-grid">
                {expenditureCards.map(([key, title]) => <ExpenditureCard key={key} title={title} period={periods[key]}
                    amounts={expenditure[key]} comparison={key === 'monthChange'} unavailable={unavailable}/>)}
                <div className="dashboard-card buh-metric">
                    <h3>Active Subscriptions</h3>
                    <small>Current ownership and status</small>
                    <p>{activeCount?.toLocaleString() ?? 'Unavailable'}</p>
                </div>
            </div>
        </section>
        <section aria-labelledby="buh-expenditure-heading" className="buh-report-section">
            <h2 id="buh-expenditure-heading">Expenditure breakdown</h2>
            {unavailable ? <p className="buh-section-empty">Unavailable until verified expenditure data can be loaded.</p>
                : empty ? <p className="buh-section-empty">Charts and the current vs previous month comparison appear once
                approved expenditure is posted for this selection.</p> : <div className="buh-chart-grid">
                {expenditureBreakdowns.filter(([key]) => key !== 'divisions' || showDivisionBreakdown)
                    .map(([key, title, label]) => <BuhExpenditureChart key={key} title={title} label={label}
                        rows={expenditure[key]} unavailable={unavailable}/>)}
            </div>}
        </section>
        {expenditure.status === 'ready' && <CategoryComparison rows={expenditure.categoryComparison} periods={periods} unavailable={unavailable}/>}
        {Array.isArray(active.items) && active.items.length > 0 && <ActiveSubscriptions items={active.items}/>}
    </>;
}


// DEMO / PROJECTED figures: a separate section with its own banner, never added to the official totals above.
function DemoExpenditure({ demo, showDivisionBreakdown }) {
    const heading = useId();
    const { currentMonth, previousMonth, yearStart } = demo.periods ?? {};
    const periods = {
        currentMonth, previousMonth,
        yearToDate: yearStart && currentMonth ? yearStart + ' to ' + currentMonth : null,
        monthChange: previousMonth && currentMonth ? previousMonth + ' to ' + currentMonth : null,
    };
    return <section className="buh-report-section buh-demo" aria-labelledby={heading}>
        <h2 id={heading}>{demo.label} expenditure</h2>
        <p className="buh-demo-banner" role="note"><strong>{demo.label}</strong> {demo.notice}</p>
        {demo.status === 'empty' ? <p>No demonstration figures for this selection.</p> : <>
            <div className="buh-summary-grid">
                {expenditureCards.map(([key, title]) => <ExpenditureCard key={key} title={(demo.source === 'sample' ? 'Sample ' : 'Demo ') + title}
                    period={periods[key]} amounts={demo[key]} comparison={key === 'monthChange'}/>)}
            </div>
            <div className="buh-chart-grid">
                {expenditureBreakdowns.filter(([key]) => key !== 'divisions' || showDivisionBreakdown)
                    .map(([key, title, label]) => <BuhExpenditureChart key={key} title={(demo.source === 'sample' ? 'Sample ' : 'Demo ') + title} label={label}
                        rows={demo[key]}/>)}
            </div>
        </>}
    </section>;
}

function SubscriptionReport({ scope, handleSessionError, loseAccess }) {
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

    // SAMPLE scenarios load once and are filtered in the browser; the API already limits them to the BUH's grants.
    const [sample, setSample] = useState({ status: 'loading' });
    useEffect(() => {
        const controller = new AbortController();
        void getBusinessUserSampleScenarios(controller.signal).then(data => {
            if (!controller.signal.aborted) setSample({ status: 'ready', data });
        }, error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setSample({ status: 'error' });
        });
        return () => controller.abort();
    }, [handleSessionError]);
    // Once the classified SAMPLE financial records exist, the labelled report section below replaces this source.
    const classifiedSample = report.status === 'ready' && report.data.demoExpenditure?.source === 'sample';

    const hasDivisionAccess = scope.divisions.length > 0;
    const options = { divisionId: scope.divisions, departmentId: departmentOptions(scope, draftFilters.divisionId), month: monthOptions };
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
        <ScopeFilterBar idPrefix="buh" scope={scope} filters={draftFilters} onChange={changeFilter}
            onApply={applyFilters} onReset={resetFilters} canApply={canApply} canReset={canReset}>
            <DashboardFilter id="buh-month" label="Month" placeholder="Current month" value={draftFilters.month}
                options={monthOptions} onChange={value => changeFilter('month', value)}/>
        </ScopeFilterBar>
        {report.status === 'loading' && <DashboardNotice message="Loading report..."/>}
        {report.status === 'error' && <DashboardNotice message="The report could not be loaded." retry={() => {
            setReport({ status: 'loading' });
            setAttempt(current => current + 1);
        }}/>}
        {report.status === 'ready' && <ExpenditureReport report={report.data} showDivisionBreakdown={hasDivisionAccess}/>}
        {report.status === 'ready' && report.data.demoExpenditure && <DemoExpenditure demo={report.data.demoExpenditure}
            showDivisionBreakdown={hasDivisionAccess}/>}
        {!classifiedSample && sample.status === 'ready' && sample.data.available && sample.data.scenarios.length > 0 && <BuhSampleSubscriptions data={sample.data}
            filters={appliedFilters} showDivisionBreakdown={hasDivisionAccess}/>}
        {!classifiedSample && sample.status === 'error' && <DashboardNotice message="Sample scenarios could not be loaded."/>}
    </>;
}

const dashboardPath = '/dashboard/business-user';
// Each tab has its own URL, so /dashboard/business-user/physical-assets/dashboard opens the Physical Assets tab directly.
const tabs = [
    ['subscriptions', 'Subscriptions', dashboardPath],
    ['physical-assets', 'Physical Assets', dashboardPath + '/physical-assets/dashboard'],
];
const tabForPath = pathname => tabs.find(([, , url], index) => index > 0 && pathname.replace(/\/+$/u, '') === url)?.[0]
    ?? 'subscriptions';

function DashboardTabs({ idPrefix, activeTab, onSelect }) {
    const tabRefs = useRef({});
    function onKeyDown(event) {
        const index = tabs.findIndex(([key]) => key === activeTab);
        const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const key = tabs[(next + tabs.length) % tabs.length][0];
        onSelect(key);
        tabRefs.current[key]?.focus();
    }
    return <div className="buh-tabs" role="tablist" aria-label="Dashboard sections" onKeyDown={onKeyDown}>
        {tabs.map(([key, label]) => <button key={key} type="button" role="tab" id={idPrefix + key + '-tab'}
            ref={element => { tabRefs.current[key] = element; }}
            aria-selected={activeTab === key} aria-controls={idPrefix + key + '-panel'} tabIndex={activeTab === key ? 0 : -1}
            onClick={() => onSelect(key)}>{label}</button>)}
    </div>;
}

function TabPanels({ idPrefix, activeTab, scope, handleSessionError, loseAccess }) {
    // A panel loads on first visit and then stays mounted, so its filters survive switching tabs.
    const [visited, setVisited] = useState(() => new Set([activeTab]));
    if (!visited.has(activeTab)) setVisited(new Set([...visited, activeTab]));
    const panels = {
        subscriptions: <SubscriptionReport scope={scope} handleSessionError={handleSessionError} loseAccess={loseAccess}/>,
        'physical-assets': <BuhPhysicalAssets scope={scope} handleSessionError={handleSessionError} loseAccess={loseAccess}/>,
    };
    return tabs.filter(([key]) => visited.has(key) || key === activeTab).map(([key]) =>
        <div key={key} role="tabpanel" id={idPrefix + key + '-panel'} aria-labelledby={idPrefix + key + '-tab'}
            hidden={activeTab !== key} className="buh-tab-panel">
            {panels[key]}
        </div>);
}

export function BusinessUserDashboard() {
    const { clearSession, checkSession } = useAuth();
    const idPrefix = useId();
    const location = useLocation();
    const navigate = useNavigate();
    const activeTab = tabForPath(location.pathname);
    const selectTab = key => {
        if (key !== activeTab) navigate(tabs.find(([name]) => name === key)[2]);
    };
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
        <DashboardTabs idPrefix={idPrefix} activeTab={activeTab} onSelect={selectTab}/>
        {scope.status === 'loading' && <DashboardNotice message="Checking organization access..."/>}
        {scope.status === 'error' && <DashboardNotice
            message={scope.denied ? 'Organization access was denied. Contact your IT administrator.'
                : 'Organization access could not be verified.'}
            retry={() => {
                setScope({ status: 'loading' });
                setAttempt(current => current + 1);
            }}/>}
        {scope.status === 'ready' && <TabPanels idPrefix={idPrefix} activeTab={activeTab} scope={scope.data}
            handleSessionError={handleSessionError} loseAccess={loseAccess}/>}
    </div>;
}
