import { Download, FileSpreadsheet } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { reportsApi } from '../../api/reports.api.js';
import { expenseText } from '../finance/expense-text.js';
import { DEFAULT_PAGE_SIZE } from '../../components/common/usePagination.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { useRecordSessionError } from '../auth/use-record-session-error.js';
import { statusLabel } from '../admin/records/subscriptionPresentation.js';
import { dashboardDestination, queryDate } from '../dashboard/dashboard-destination.js';
import { formatFinanceAmount, formatFinanceMoney } from '../finance/finance-presentation.js';
import '../admin/tools/admin-tools.css';
import './reports.css';

const emptyFilters = {
    buhId: '', divisionId: '', departmentId: '', vendorId: '', productId: '', status: '', renewalStatus: '', q: '',
    from: '', to: '', financialYear: '', financialYearStartMonth: '',
    sort: '', direction: 'asc', period: 'range',
};
const organizationKeys = ['buhId', 'divisionId', 'departmentId', 'vendorId', 'productId', 'status', 'q'];
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    .map((name, index) => ({ id: index + 1, name }));
const countFormat = new Intl.NumberFormat('en-IN');
const isSame = (left, right) => String(left) === String(right);

function queryFilters(draft, definition, yearStart) {
    const filters = Object.fromEntries(organizationKeys.map(key => [key, draft[key].trim()]));
    if (definition.type === 'renewal-report') filters.renewalStatus = draft.renewalStatus;
    if (definition.dateMode === 'snapshot') {
        // Capacity reports take one optional "as of" date; empty means the current inventory.
        filters.to = draft.to;
    } else {
        if (draft.period === 'financial-year') {
            filters.financialYear = draft.financialYear;
            filters.financialYearStartMonth = yearStart ? String(yearStart) : draft.financialYearStartMonth;
        } else {
            filters.from = draft.from;
            filters.to = draft.to;
        }
    }
    if (draft.sort) {
        filters.sort = draft.sort;
        filters.direction = draft.direction;
    }
    return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ''));
}

function reportCell(row, column, separateCurrency) {
    const value = row[column.key];
    if (value == null || value === '') return '\u2014';
    if (column.format === 'money') {
        const currencyKey = column.currencyKey ?? 'currency';
        const display = separateCurrency && currencyKey === 'currency' ? formatFinanceAmount(value)
            : formatFinanceMoney(row[currencyKey], value);
        return display ?? '\u2014';
    }
    if (column.format === 'boolean') {
        if (value === true || value === 1) return 'Yes';
        if (value === false || value === 0) return 'No';
    }
    if (column.format === 'integer' && Number.isSafeInteger(Number(value))) return countFormat.format(Number(value));
    if (column.format === 'percent') return String(value) + '%';
    if (column.format === 'multiline') return <span className="report-organization-text">{value}</span>;
    if (column.format === 'datetime' && typeof value === 'string') return value.replace('T', ' ').replace(/(?:\.\d+)?Z$/u, ' UTC');
    return String(value);
}

function ReportSelect({ label, value, options, onChange, placeholder, disabled = false, required = false }) {
    return <label className="admin-tools__field">
        <span>{label}</span>
        <select value={value} disabled={disabled} required={required} onChange={event => onChange(event.target.value)}>
            {placeholder && <option value="">{placeholder}</option>}
            {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
    </label>;
}

function PeriodFields({ definition, filters, update, yearStart, asOf, dateError, errorId }) {
    if (definition.dateMode === 'snapshot') {
        return <div className="admin-tools__filter-grid report-subgrid">
            <label className="admin-tools__field">
                <span>As of date</span>
                <input type="date" value={filters.to} max={asOf || undefined}
                    onChange={event => update('to', event.target.value)}/>
            </label>
            <p className="report-period-note">{filters.to
                ? 'Seats and capacity at the end of ' + filters.to + ' UTC.'
                : 'Current inventory as of ' + (asOf ? asOf + ' UTC' : 'the latest available snapshot') + '. Choose a date to see an earlier day.'}</p>
        </div>;
    }

    return <div className="admin-tools__filter-grid report-subgrid">
        <ReportSelect label="Reporting period" value={filters.period} onChange={value => update('period', value)}
            options={[{ id: 'range', name: 'Date range' }, { id: 'financial-year', name: 'Financial year' }]}/>
        {filters.period === 'financial-year' ? <>
            <label className="admin-tools__field">
                <span>Financial year start year</span>
                <input type="number" min="1000" max="9998" step="1" value={filters.financialYear}
                    required onChange={event => update('financialYear', event.target.value)}/>
            </label>
            {yearStart ? <p className="report-year-note">Configured year start &middot; {months.find(option => isSame(option.id, yearStart))?.name}</p>
                : <ReportSelect label="Financial year start month" value={filters.financialYearStartMonth}
                    options={months} placeholder="Select a month" required onChange={value => update('financialYearStartMonth', value)}/>}
        </> : <>
            <label className="admin-tools__field">
                <span>From date</span>
                <input type="date" value={filters.from} max={filters.to || undefined}
                    aria-invalid={dateError || undefined} aria-describedby={dateError ? errorId : undefined}
                    onChange={event => update('from', event.target.value)}/>
            </label>
            <label className="admin-tools__field">
                <span>Through date</span>
                <input type="date" value={filters.to} min={filters.from || undefined}
                    aria-invalid={dateError || undefined} aria-describedby={dateError ? errorId : undefined}
                    onChange={event => update('to', event.target.value)}/>
            </label>
        </>}
    </div>;
}

function FiltersForm({ catalog, definition, draft, update, onReportType, onApply, onReset, dirty, canReset }) {
    const heading = useId();
    const errorId = useId();
    const { filters } = catalog;
    const divisions = (filters.divisions ?? []).filter(item => !draft.buhId || isSame(item.buhId, draft.buhId));
    const allowedDivisionIds = new Set(divisions.map(item => String(item.id)));
    const departments = (filters.departments ?? []).filter(item => {
        if (draft.divisionId) return isSame(item.divisionId, draft.divisionId);
        return !draft.buhId || isSame(item.buhId, draft.buhId) || allowedDivisionIds.has(String(item.divisionId));
    });
    const products = (filters.products ?? []).filter(item => !draft.vendorId || isSame(item.vendorId, draft.vendorId));
    const statuses = (filters.statuses ?? []).map(value => ({ id: value, name: statusLabel(value) }));
    const dateError = definition.dateMode !== 'snapshot' && draft.period === 'range'
        && Boolean(draft.from && draft.to && draft.to < draft.from);

    return <section className="admin-tools__panel admin-tools__report-filters" aria-labelledby={heading}>
        <div className="admin-tools__panel-header"><h2 id={heading}>Report filters</h2></div>
        <form onSubmit={event => { event.preventDefault(); if (!dateError && dirty) onApply(); }}>
            <div className="admin-tools__filter-grid">
                <ReportSelect label="Report type" value={definition.type} onChange={onReportType}
                    options={catalog.reports.map(report => ({ id: report.type, name: expenseText(report.label) }))}/>
                <label className="admin-tools__field">
                    <span>Search</span>
                    <input type="search" value={draft.q} maxLength={160} onChange={event => update('q', event.target.value)}/>
                </label>
                <ReportSelect label="BUH" value={draft.buhId} options={filters.buhs ?? []} placeholder="All BUHs"
                    onChange={value => update('buhId', value)}/>
                <ReportSelect label="Division" value={draft.divisionId} options={divisions} placeholder="All divisions"
                    onChange={value => update('divisionId', value)}/>
                <ReportSelect label="Department" value={draft.departmentId} options={departments} placeholder="All departments"
                    onChange={value => update('departmentId', value)}/>
                <ReportSelect label="Vendor" value={draft.vendorId} options={filters.vendors ?? []} placeholder="All vendors"
                    onChange={value => update('vendorId', value)}/>
                <ReportSelect label="Product" value={draft.productId} options={products} placeholder="All products"
                    onChange={value => update('productId', value)}/>
                <ReportSelect label="Subscription status" value={draft.status} options={statuses} placeholder="All statuses"
                    onChange={value => update('status', value)}/>
                {definition.type === 'renewal-report' && <ReportSelect label="Renewal status" value={draft.renewalStatus}
                    options={(filters.renewalStatuses ?? []).map(value => ({ id: value, name: statusLabel(value) }))}
                    placeholder="All renewal statuses" onChange={value => update('renewalStatus', value)}/>}
            </div>
            <PeriodFields definition={definition} filters={draft} update={update}
                yearStart={filters.financialYearStartMonth} asOf={catalog.asOf} dateError={dateError} errorId={errorId}/>
            {dateError && <p className="admin-tools__field-error" id={errorId} role="alert">Through date must be on or after From date.</p>}
            <div className="admin-tools__filter-grid report-subgrid">
                <ReportSelect label="Sort by" value={draft.sort} placeholder="Default order" onChange={value => update('sort', value)}
                    options={definition.columns.map(column => ({ id: column.key, name: expenseText(column.label) }))}/>
                <ReportSelect label="Sort direction" value={draft.direction} disabled={!draft.sort}
                    onChange={value => update('direction', value)}
                    options={[{ id: 'asc', name: 'Ascending' }, { id: 'desc', name: 'Descending' }]}/>
            </div>
            <div className="admin-records-actions report-filter-actions">
                <button className="admin-records-button" type="button" disabled={!canReset} onClick={onReset}>Reset filters</button>
                <button className="admin-records-button admin-records-primary" type="submit" disabled={dateError || !dirty}>Apply filters</button>
            </div>
        </form>
    </section>;
}

function ReportError({ error, retry }) {
    return <div className="admin-tools__empty" role="alert">
        <p>{error.status === 403 ? 'You do not have permission to view this report.' : expenseText(error.message)}</p>
        {error.status !== 403 && <button type="button" className="admin-records-button" onClick={retry}>Try again</button>}
    </div>;
}

const poolMetrics = [
    ['pools', 'License pools'], ['purchasedSeats', 'Purchased seats'], ['occupiedSeats', 'Occupied seats'],
    ['assignedSeats', 'Assigned seats'], ['pendingSeats', 'Pending reservations'], ['unusedSeats', 'Unused seats'],
    ['assignedUtilizationPercentage', 'Assigned-license utilization'], ['occupancyPercentage', 'Occupancy including pending'],
    ['unusedPercentage', 'Unused capacity'],
];
const expenditureMetrics = [
    ['amount', 'Posted ledger total'], ['allocatedAmount', 'Allocated expenses'],
    ['unusedAmount', 'Unused expenses'], ['pendingAmount', 'Pending reservation amount'],
    ['unattributedAmount', 'Unattributed amount'],
];

function ReportSummary({ summary }) {
    if (Array.isArray(summary?.expectedByCurrency)) {
        return <section className="report-summary report-summary-group" aria-label="Filtered renewal forecast">
            <h3>Expected renewal expenses</h3>
            {summary.expectedByCurrency.length ? <dl className="admin-records-details report-summary-grid">
                {summary.expectedByCurrency.map(({ currency, amount }) => <div key={currency}>
                    <dt>{currency}</dt><dd>{formatFinanceMoney(currency, amount) ?? '\u2014'}</dd>
                </div>)}
            </dl> : <p>No expected renewal costs recorded for these filters.</p>}
        </section>;
    }
    if (summary?.byCurrency?.length) {
        return <section className="report-summary" aria-label="Filtered expenses totals">
            {summary.byCurrency.map(total => <div key={total.currency} className="report-summary-group">
                <h3>{total.currency}</h3>
                <dl className="admin-records-details report-summary-grid">
                    {expenditureMetrics.map(([key, label]) => <div key={key}>
                        <dt>{label}</dt><dd>{formatFinanceMoney(total.currency, total[key]) ?? '\u2014'}</dd>
                    </div>)}
                </dl>
            </div>)}
        </section>;
    }
    if (summary?.pools == null) return null;
    const seatTotals = { ...summary, occupancyPercentage: summary.occupancyPercentage ?? summary.utilizationPercentage };
    return <section className="report-summary report-summary-group" aria-label="Filtered license totals">
        <dl className="admin-records-details report-summary-grid">
            {poolMetrics.map(([key, label]) => <div key={key}>
                <dt>{label}</dt><dd>{reportCell(seatTotals, { key, format: key.endsWith('Percentage') ? 'percent' : 'integer' })}</dd>
            </div>)}
            {summary.poolsWithoutEligiblePrice != null && <div>
                <dt>Pools without eligible pricing</dt><dd>{countFormat.format(summary.poolsWithoutEligiblePrice)}</dd>
            </div>}
        </dl>
        {Array.isArray(summary.postedUnusedByCurrency) && <dl className="admin-records-details report-summary-grid">
            <div><dt>Approved posted unused cost{summary.postedUnusedMonth ? ' in ' + summary.postedUnusedMonth : ''}</dt>
                <dd>{summary.postedUnusedByCurrency.length ? summary.postedUnusedByCurrency.map(({ currency, amount }) =>
                    <div key={currency}>{formatFinanceMoney(currency, amount) ?? '\u2014'}</div>) : 'No approved expenses posted'}</dd>
            </div>
        </dl>}
        {summary.monthlyUnusedByCurrency?.length > 0 && <dl className="admin-records-details report-summary-grid">
            {summary.monthlyUnusedByCurrency.map(({ currency, amount }) => <div key={currency}>
                <dt>{'Monthly equivalent unused cost in ' + currency}</dt><dd>{formatFinanceMoney(currency, amount) ?? '\u2014'}</dd>
            </div>)}
        </dl>}
    </section>;
}

function downloadFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    try {
        link.click();
    } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}

function ReportsWorkspace({ catalog, handleSessionError, initialReport, initialFilters }) {
    const resultsHeading = useId();
    const feedbackId = useId();
    const downloadRequest = useRef(null);
    const [draft, setDraft] = useState(initialFilters);
    const [request, setRequest] = useState(() => ({ type: initialReport.type,
        filters: queryFilters(initialFilters, initialReport, catalog.filters.financialYearStartMonth), page: 1 }));
    const [result, setResult] = useState(null);
    const [exporting, setExporting] = useState('');
    const [exportError, setExportError] = useState('');
    const definition = catalog.reports.find(report => report.type === request.type);
    const nextFilters = queryFilters(draft, definition, catalog.filters.financialYearStartMonth);
    const invalidYear = definition.dateMode !== 'snapshot' && draft.period === 'financial-year'
        && (!draft.financialYear || (!catalog.filters.financialYearStartMonth && !draft.financialYearStartMonth));
    const dirty = invalidYear || JSON.stringify(nextFilters) !== JSON.stringify(request.filters);
    const canReset = JSON.stringify(draft) !== JSON.stringify(emptyFilters) || Object.keys(request.filters).length > 0;
    const response = result?.request === request ? result : null;
    const data = response?.data;
    const page = data?.pagination;
    const columns = data?.columns ?? definition.columns;
    const separateCurrency = columns.some(column => column.key === 'currency');

    useEffect(() => {
        const controller = new AbortController();
        const params = { ...request.filters, page: request.page, pageSize: DEFAULT_PAGE_SIZE };
        void reportsApi.list(request.type, params, controller.signal).then(report => {
            if (!controller.signal.aborted) setResult({ request, data: report });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ request, error });
        });
        return () => controller.abort();
    }, [request, handleSessionError]);

    useEffect(() => () => downloadRequest.current?.abort(), []);

    const pagination = page ? {
        page: page.page, totalPages: Math.max(1, page.totalPages), totalRecords: page.total,
        firstRecord: data.rows.length ? (page.page - 1) * page.pageSize + 1 : 0,
        lastRecord: Math.min(page.total, (page.page - 1) * page.pageSize + data.rows.length),
        setPage: next => setRequest(current => ({ ...current, page: next })),
    } : undefined;

    function update(name, value) {
        setDraft(current => ({
            ...current, [name]: value,
            ...(name === 'buhId' && { divisionId: '', departmentId: '' }),
            ...(name === 'divisionId' && { departmentId: '' }),
            ...(name === 'vendorId' && { productId: '' }),
        }));
    }

    function resetExport() {
        downloadRequest.current?.abort();
        downloadRequest.current = null;
        setExporting('');
        setExportError('');
    }

    function changeReport(type) {
        setDraft(emptyFilters);
        resetExport();
        setRequest({ type, filters: {}, page: 1 });
    }

    function reset() {
        setDraft(emptyFilters);
        resetExport();
        if (Object.keys(request.filters).length || request.page !== 1) {
            setRequest({ type: request.type, filters: {}, page: 1 });
        }
    }

    async function exportReport(format) {
        if (!data || dirty || downloadRequest.current) return;
        const controller = new AbortController();
        downloadRequest.current = controller;
        setExporting(format);
        setExportError('');
        try {
            const blob = await reportsApi.download(request.type, format, request.filters, controller.signal);
            if (!controller.signal.aborted) downloadFile(blob, request.type + '.' + format);
        } catch (error) {
            if (!controller.signal.aborted && !handleSessionError(error)) setExportError(error.message);
        } finally {
            if (!controller.signal.aborted) setExporting('');
            if (downloadRequest.current === controller) downloadRequest.current = null;
        }
    }

    return <>
        <FiltersForm catalog={catalog} definition={definition} draft={draft} update={update}
            dirty={dirty} canReset={canReset} onReportType={changeReport} onReset={reset} onApply={() => {
                resetExport();
                setRequest({ type: request.type, filters: nextFilters, page: 1 });
            }}/>
        <section className="admin-tools__panel" aria-labelledby={resultsHeading} aria-busy={!response || undefined}>
            <div className="admin-tools__panel-header">
                <div><h2 id={resultsHeading}>{expenseText(data?.label ?? definition.label)}</h2>
                    {definition.dateMode === 'periods' && <p>Approved, posted financial ledger entries grouped by recorded currency.</p>}
                    {definition.type === 'renewal-report' && <p>Expected renewal costs are forecasts. Amounts use their recorded currencies.</p>}
                </div>
                {data && <div className="admin-records-actions" role="group" aria-label="Report downloads">
                    <button type="button" className="admin-records-button" disabled={dirty || Boolean(exporting)}
                        onClick={() => exportReport('xlsx')}>
                        <Download size={17} aria-hidden="true"/> {exporting === 'xlsx' ? 'Preparing Excel\u2026' : 'Export Excel'}
                    </button>
                    <button type="button" className="admin-records-button" disabled={dirty || Boolean(exporting)}
                        onClick={() => exportReport('pdf')}>
                        <Download size={17} aria-hidden="true"/> {exporting === 'pdf' ? 'Preparing PDF\u2026' : 'Export PDF'}
                    </button>
                </div>}
            </div>
            {data?.summary?.snapshotNote && <p className="report-context-note" role="note">{expenseText(data.summary.snapshotNote)}</p>}
            {data?.summary?.organizationNote && <p className="report-context-note">{expenseText(data.summary.organizationNote)}</p>}
            {data?.summary && <ReportSummary summary={data.summary}/>}
            {exportError && <p className="admin-tools__inline-notice" role="alert">{expenseText(exportError)}</p>}
            {response?.error && <ReportError error={response.error} retry={() => setRequest(current => ({ ...current }))}/>}
            {!response?.error && <AdminDataTable headingId={resultsHeading} columns={columns.map(column => expenseText(column.label))}
                descriptionId={data?.rows.length ? undefined : feedbackId} loading={!response} serverPagination={pagination}
                className="admin-tools__table report-table" regionLabel="Report results table">
                {(data?.rows ?? []).map((row, index) => <tr key={index}>
                    {columns.map(column => <td key={column.key} data-format={column.format}>
                        {reportCell(row, column, separateCurrency)}
                    </td>)}
                </tr>)}
            </AdminDataTable>}
            {!response && <p className="admin-tools__empty" role="status" id={feedbackId}>Loading report&hellip;</p>}
            {data && !data.rows.length && <div className="admin-tools__empty" id={feedbackId} role="status">
                <span className="admin-tools__icon"><FileSpreadsheet size={21} aria-hidden="true"/></span>
                <strong>{expenseText(data.emptyMessage || 'No report rows match the selected filters.')}</strong>
                {definition.dateMode === 'periods' && <span>Check the report filters or ask Finance to confirm
                    that cost allocations are approved and posted for this period.</span>}
            </div>}
        </section>
    </>;
}

export function ReportsPage() {
    const heading = useId();
    const handleSessionError = useRecordSessionError();
    const [params] = useSearchParams();
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    const current = result?.attempt === attempt ? result : null;

    useEffect(() => {
        const controller = new AbortController();
        void reportsApi.catalog(controller.signal).then(data => {
            if (!controller.signal.aborted) setResult({ attempt, data });
        }).catch(error => {
            if (!controller.signal.aborted && !handleSessionError(error)) setResult({ attempt, error });
        });
        return () => controller.abort();
    }, [attempt, handleSessionError]);

    const reports = current?.data?.reports ?? [];
    const initialReport = reports.find(report => report.type === params.get('report')) ?? reports[0];
    const scope = dashboardDestination(params);
    const from = queryDate(params, 'from');
    const to = queryDate(params, 'to');
    const datesValid = !from || !to || from <= to;
    const initialFilters = { ...emptyFilters, ...scope, ...(datesValid && { from, to }) };
    return <div className="admin-tools">
        {current?.data?.environmentNotice && <p className="admin-tools__inline-notice" role="note">{current.data.environmentNotice}</p>}
        {initialReport ? <ReportsWorkspace key={params.toString()} catalog={current.data} handleSessionError={handleSessionError}
            initialReport={initialReport} initialFilters={initialFilters}/>
            : <section className="admin-tools__panel" aria-labelledby={heading}>
                <div className="admin-tools__panel-header"><h2 id={heading}>Available reports</h2></div>
                {!current && <p className="admin-tools__empty" role="status">Loading report options&hellip;</p>}
                {current?.error && <ReportError error={current.error} retry={() => setAttempt(value => value + 1)}/>}
                {current?.data && <p className="admin-tools__empty">No reports are available for this account.</p>}
            </section>}
    </div>;
}
