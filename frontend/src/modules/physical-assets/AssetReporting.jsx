import { useId, useState } from 'react';
import { Archive, Boxes, CalendarClock, CircleCheck, Download, Package, Printer, UserRound, Wallet, Wrench } from 'lucide-react';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
import {
    assetCurrency, assetFilterFields, assetReports, countStatus, daysUntil, filterAssetRows, financialYear, formatReportCell,
    groupRows, reportRecords, today, totalByCurrency, totalValue, warrantyAssets, withWarranty,
} from './AssetReportingData.js';
import { officialAssets, sampleAssets } from './physicalAssetData.js';
import './asset-reporting.css';

const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const valuesFor = (rows, field) => [...new Set(rows.map(row => row[field]).filter(Boolean))].sort();
const emptyOrder = { key: '', direction: 'asc' };
const officialWarrantyScope = { id: 'official', label: 'Official', exportLabel: 'OFFICIAL DATA' };
const sampleWarrantyScope = { id: 'sample', label: 'SAMPLE', exportLabel: 'SAMPLE DATA' };
const warrantyScopes = [officialWarrantyScope, sampleWarrantyScope];

function SelectField({ label, value, options, onChange, placeholder = 'All' }) {
    return <label className="asset-field">
        <span>{label}</span>
        <select value={value ?? ''} onChange={event => onChange(event.target.value)}>
            {placeholder && <option value="">{placeholder}</option>}
            {options.map(option => <option key={option.id ?? option} value={option.id ?? option}>{option.label ?? option}</option>)}
        </select>
    </label>;
}

function FilterFields({ assets, filters, onChange, dateLabel = 'Purchase date', useYear = false }) {
    function update(field, value) {
        const cleared = {
            manufacturer: { model: '' }, buh: { division: '', department: '' }, division: { department: '' },
        };
        onChange({ ...filters, ...cleared[field], [field]: value });
    }
    function options(field) {
        if (field === 'model') return valuesFor(assets.filter(asset => !filters.manufacturer || asset.manufacturer === filters.manufacturer), field);
        if (field === 'division') return valuesFor(assets.filter(asset => !filters.buh || asset.buh === filters.buh), field);
        if (field === 'department') return valuesFor(assets.filter(asset =>
            (!filters.buh || asset.buh === filters.buh) && (!filters.division || asset.division === filters.division)), field);
        return valuesFor(assets, field);
    }
    const years = [...new Set(assets.map(asset => financialYear(asset.purchaseDate)).filter(Boolean))].sort();
    return <>
        {assetFilterFields.map(([field, label]) => <SelectField key={field} label={label}
            value={filters[field]} options={options(field)} onChange={value => update(field, value)}/>)}
        {useYear && <SelectField label="Financial year (Apr–Mar)" value={filters.financialYear}
            options={years} onChange={value => update('financialYear', value)}/>}
        <label className="asset-field">
            <span>{dateLabel} from</span>
            <input type="date" value={filters.from ?? ''} max={filters.to || undefined} onChange={event => update('from', event.target.value)}/>
        </label>
        <label className="asset-field">
            <span>{dateLabel} through</span>
            <input type="date" value={filters.to ?? ''} min={filters.from || undefined} onChange={event => update('to', event.target.value)}/>
        </label>
    </>;
}

function AssetChart({ title, rows, currency, chronological = false, emptyMessage = 'No sample records for this chart.' }) {
    const heading = useId();
    const maximum = Math.max(1, ...rows.map(([, value]) => value));
    return <section className="asset-panel asset-chart" aria-labelledby={heading}>
        <h3 id={heading}>{title}</h3>
        {rows.length ? <ul className={chronological ? 'asset-chart__series asset-chart__series--timeline' : 'asset-chart__series'}>
            {rows.map(([label, value]) => <li key={label}>
                <div className="asset-chart__caption">
                    <span>{chronological ? monthFormat.format(new Date(label + '-01T00:00:00Z')) : label}</span>
                    <strong>{formatReportCell(value, currency ? 'money' : 'number', currency)}</strong>
                </div>
                <div className="asset-chart__track" aria-hidden="true">
                    <span style={{ width: 100 * value / maximum + '%' }}/>
                </div>
            </li>)}
        </ul> : <p className="asset-empty">{emptyMessage}</p>}
    </section>;
}

function byValue(rows, field) {
    return groupRows(rows, [field]).map(({ dimensions, rows: entries }) => [dimensions[0], entries.length])
        .sort((first, second) => second[1] - first[1] || first[0].localeCompare(second[0]));
}

function monthly(rows, dateField, amountField) {
    const entries = rows.flatMap(row => {
        const date = row[dateField];
        if (!date || !/^\d{4}-\d{2}/u.test(date) || !Number.isFinite(Date.parse(date))) return [];
        return [{ ...row, month: date.slice(0, 7) }];
    });
    return groupRows(entries, ['month']).flatMap(({ dimensions, rows: period }) => {
        const measure = amountField ? totalValue(period, amountField) : period.length;
        return measure == null ? [] : [[dimensions[0], measure]];
    }).sort((first, second) => first[0].localeCompare(second[0]));
}

function moneyCharts(title, rows, dateField, amountField) {
    const currencies = totalByCurrency(rows, amountField).map(total => total.currency);
    if (!currencies.length) return [{ title, rows: [] }];
    return currencies.map(currency => ({
        title: title + ' (' + currency + ')', currency, chronological: true,
        rows: monthly(rows.filter(row => assetCurrency(row) === currency), dateField, amountField),
    }));
}

function totalsLabel(rows, field) {
    return totalByCurrency(rows, field).map(({ currency, amount }) => formatReportCell(amount, 'money', currency)).join(' ? ') || '?';
}

function expiringWarranties(warranties, now, windowDays) {
    return warranties.filter(asset => {
        const remaining = daysUntil(asset.warrantyEnd, now);
        return (!asset.warrantyStart || asset.warrantyStart <= now) && remaining != null && remaining >= 0 && remaining <= windowDays;
    }).length;
}

function AssetDashboard({ assets, records, business }) {
    const [filters, setFilters] = useState({});
    const selected = filterAssetRows(assets, filters);
    // Money totals and cost charts use official assets only; sample/test hardware is shown as its own figure.
    const official = officialAssets(selected);
    const samples = sampleAssets(selected);
    const now = today();
    const officialWarranties = withWarranty(official, records, now);
    const sampleWarranties = withWarranty(samples, records, now);
    const sampleWarrantyTrend = monthly(sampleWarranties, 'warrantyEnd');
    const maintenance = reportRecords(records, 'maintenance', selected);
    const costs = maintenance.map(record => ({ ...record, cost: record.cost ?? record.repairCost }));
    const active = selected.filter(asset => !['Retired', 'Disposed'].includes(asset.status)).length;
    const maintenanceCount = countStatus(selected, 'Under Maintenance');
    const stats = [
        ['Total Registered Assets', Boxes, selected.length], ['Assigned Assets', UserRound, countStatus(selected, 'Assigned')],
        ['Available Assets', CircleCheck, countStatus(selected, 'Available')], ['Assets Under Repair', Wrench, countStatus(selected, 'Under Repair')],
        ['Warranty Expiring in 30 Days', CalendarClock, expiringWarranties(officialWarranties, now, 30)],
        ['Warranty Expiring in 60 Days', CalendarClock, expiringWarranties(officialWarranties, now, 60)],
        ['Total Purchase Value', Wallet, totalsLabel(official, 'purchaseValue'), 'text'],
        ['Current Book Value', Wallet, totalsLabel(official, 'bookValue'), 'text'],
    ];
    if (samples.length) stats.push(['Sample / Test Assets', Boxes, samples.length],
        ['Sample / Test Purchase Value (not official)', Wallet, totalsLabel(samples, 'purchaseValue'), 'text']);
    if (sampleWarrantyTrend.length) stats.push(
        ['SAMPLE Warranty Expiring in 30 Days', CalendarClock, expiringWarranties(sampleWarranties, now, 30)],
        ['SAMPLE Warranty Expiring in 60 Days', CalendarClock, expiringWarranties(sampleWarranties, now, 60)],
    );
    if (!business) stats.push(['Active Assets', Package, active], ['Assets Under Maintenance', Wrench, maintenanceCount],
        ['Retired Assets', Archive, countStatus(selected, 'Retired')]);

    const charts = [
        { title: 'Assets by Category', rows: byValue(selected, 'category') },
        { title: 'Assets by Division', rows: byValue(selected, 'division') },
        { title: 'Assets by Department', rows: byValue(selected, 'department') },
        ...moneyCharts('Monthly Procurement Cost', official, 'purchaseDate', 'purchaseValue'),
        { title: 'Monthly Asset Acquisitions', rows: monthly(selected, 'purchaseDate'), chronological: true },
        { title: 'Warranty Expiry Trend', rows: monthly(officialWarranties, 'warrantyEnd'), chronological: true,
            emptyMessage: 'No official warranty records for this chart.' },
        ...(sampleWarrantyTrend.length ? [{ title: 'SAMPLE Warranty Expiry Trend', rows: sampleWarrantyTrend, chronological: true }] : []),
        ...moneyCharts('Maintenance Expenditure', costs, 'reportedDate', 'cost'),
    ];
    if (!business) charts.push({ title: 'Assets by BUH', rows: byValue(selected, 'buh') },
        { title: 'Assets by Status', rows: byValue(selected, 'status') }, { title: 'Assets by Location', rows: byValue(selected, 'location') });

    return <>
        <section className="asset-panel" aria-label="Dashboard filters">
            <div className="asset-form-grid"><FilterFields assets={assets} filters={filters} onChange={setFilters} useYear/></div>
            <div className="asset-toolbar">
                <button type="button" className="asset-button" onClick={() => setFilters({})}>Clear filters</button>
            </div>
        </section>
        <dl className="admin-overview__metrics" aria-label="Physical asset key performance indicators">
            {stats.map(([label, icon, value, kind]) => <DashboardStatCard key={label} label={label} icon={icon}
                value={formatReportCell(value, kind ?? 'number')}/>)}
        </dl>
        <div className="asset-reporting__charts">{charts.map(chart => <AssetChart key={chart.title} {...chart}/>)}</div>
    </>;
}

function useReportPagination(rows, resetKey) {
    const [selection, setSelection] = useState({ key: resetKey, page: 1 });
    const pageSize = 6;
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = selection.key === resetKey ? Math.min(selection.page, totalPages) : 1;
    const offset = (page - 1) * pageSize;
    return {
        items: rows.slice(offset, offset + pageSize), page, totalPages, totalRecords: rows.length,
        firstRecord: rows.length ? offset + 1 : 0, lastRecord: Math.min(rows.length, offset + pageSize),
        setPage: value => setSelection({ key: resetKey, page: value }),
    };
}

function csvCell(value) {
    const text = String(value ?? '');
    const safe = typeof value !== 'number' && /^[\t\r\n=+@-]/u.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
}

function exportHeading(column) {
    return column[1];
}

function downloadReport(definition, rows, { id: scope, exportLabel }) {
    const { title, id, columns } = definition;
    const content = [[exportLabel, title], columns.map(exportHeading), ...rows.map(row => columns.map(([field]) => row[field]))]
        .map(row => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'assetcentral-' + scope + '-' + id + '.csv';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function printReport({ title, columns }, rows, { exportLabel }) {
    const frame = document.createElement('iframe');
    frame.setAttribute('title', 'Physical asset report print preview');
    frame.className = 'asset-reporting__print-frame';
    document.body.append(frame);
    const page = frame.contentDocument;
    page.title = title;
    const styles = page.createElement('style');
    styles.textContent = '@page{size:landscape;margin:12mm}body{font:12px system-ui;color:#111}table{border-collapse:collapse;width:100%}' +
        'th,td{padding:6px;text-align:left;border:1px solid #bbb}th{background:#eee}tr{break-inside:avoid}';
    page.head.append(styles);
    const titleElement = page.createElement('h1');
    titleElement.textContent = title;
    const note = page.createElement('p');
    note.textContent = exportLabel + ' · ' + rows.length + ' rows';
    const table = page.createElement('table');
    const head = table.createTHead().insertRow();
    for (const column of columns) {
        const cell = page.createElement('th');
        cell.textContent = exportHeading(column);
        head.append(cell);
    }
    const body = table.createTBody();
    for (const row of rows) {
        const line = body.insertRow();
        for (const [key, , kind] of columns) line.insertCell().textContent = formatReportCell(row[key], kind, row.currency);
    }
    page.body.append(titleElement, note, table);
    frame.contentWindow.addEventListener('afterprint', () => frame.remove(), { once: true });
    frame.contentWindow.print();
}

const dateColumns = {
    maintenance: ['reportedDate', 'Reported date'], transfer: ['date', 'Transfer date'], disposal: ['date', 'Disposal date'],
    reconciliation: ['date', 'Verification date'], procurement: ['purchaseDate', 'Purchase date'], warranty: ['warrantyEnd', 'Warranty end date'],
    allocation: ['date', 'Assigned date'],
};

function sortRows(rows, order, definition) {
    const [field, , kind] = definition.columns.find(([name]) => name === order.key) ?? definition.columns[0];
    return rows.toSorted((left, right) => {
        const a = left[field];
        const b = right[field];
        if (a == null || a === '') return b == null || b === '' ? 0 : 1;
        if (b == null || b === '') return -1;
        if (kind === 'money' && left.currency !== right.currency) return left.currency.localeCompare(right.currency);
        const result = kind === 'number' || kind === 'money' ? Number(a) - Number(b) : String(a).localeCompare(String(b), 'en-IN', { numeric: true });
        return order.direction === 'desc' ? -result : result;
    });
}

function AssetReports({ assets, records }) {
    const heading = useId();
    const [reportId, setReportId] = useState(assetReports[0].id);
    const [filters, setFilters] = useState({});
    const [query, setQuery] = useState('');
    const [order, setOrder] = useState(emptyOrder);
    const [windowDays, setWindowDays] = useState('');
    const [warrantyScope, setWarrantyScope] = useState(officialWarrantyScope.id);
    const definition = assetReports.find(report => report.id === reportId);
    const isWarranty = definition.id === 'warranty';
    const exportScope = isWarranty ? warrantyScopes.find(scope => scope.id === warrantyScope) : sampleWarrantyScope;
    const reportAssets = isWarranty ? warrantyAssets(assets, warrantyScope) : assets;
    const [eventDate, dateLabel] = dateColumns[definition.id] ?? [];
    const selected = filterAssetRows(reportAssets, eventDate ? { ...filters, from: '', to: '' } : filters);
    const includeUnlinked = !assetFilterFields.some(([field]) => filters[field]);
    const built = definition.rows(selected, records, { now: today(), windowDays, includeUnlinked, warrantyScope });
    const search = query.trim().toLowerCase();
    const matches = built.filter(row => {
        if (eventDate && filters.from && (!row[eventDate] || row[eventDate] < filters.from)) return false;
        if (eventDate && filters.to && (!row[eventDate] || row[eventDate] > filters.to)) return false;
        return !search || definition.columns.some(([field]) => String(row[field] ?? '').toLowerCase().includes(search));
    });
    const filtered = sortRows(matches, order, definition);
    const pagination = useReportPagination(filtered, JSON.stringify([reportId, filters, query, order, windowDays, warrantyScope]));

    function clearFilters() {
        setQuery('');
        setFilters({});
        setWindowDays('');
    }

    function changeReport(value) {
        setReportId(value);
        setOrder(emptyOrder);
        setWarrantyScope(officialWarrantyScope.id);
        clearFilters();
    }
    return <>
        <section className="asset-panel" aria-label="Report filters">
            <div className="asset-form-grid">
                <SelectField label="Report" value={reportId} options={assetReports.map(item => ({ id: item.id, label: item.title }))}
                    onChange={changeReport} placeholder={null}/>
                <label className="asset-field">
                    <span>Search report</span><input type="search" value={query} onChange={event => setQuery(event.target.value)}/>
                </label>
                <SelectField label="Sort by" value={order.key || definition.columns[0][0]} options={definition.columns.map(([id, label]) => ({ id, label }))}
                    onChange={key => setOrder({ ...order, key })} placeholder={null}/>
                <SelectField label="Sort direction" value={order.direction} options={[{ id: 'asc', label: 'Ascending' }, { id: 'desc', label: 'Descending' }]}
                    onChange={direction => setOrder({ ...order, direction })} placeholder={null}/>
                {isWarranty && <>
                    <SelectField label="Data scope" value={warrantyScope} options={warrantyScopes} placeholder={null}
                        onChange={scope => { setWarrantyScope(scope); clearFilters(); }}/>
                    <SelectField label="Expiry window" value={windowDays}
                        options={[{ id: '30', label: 'Next 30 days' }, { id: '60', label: 'Next 60 days' },
                            { id: '90', label: 'Next 90 days' }, { id: 'expired', label: 'Expired' }]}
                        onChange={setWindowDays}/>
                </>}
                <FilterFields assets={reportAssets} filters={filters} onChange={setFilters} dateLabel={dateLabel}/>
            </div>
            <div className="asset-toolbar">
                <button type="button" className="asset-button" onClick={clearFilters}>Clear filters</button>
            </div>
        </section>
        <section className="asset-panel" aria-labelledby={heading}>
            <div className="asset-toolbar">
                <h2 id={heading}>{definition.title}</h2>
                {isWarranty && exportScope === sampleWarrantyScope && <span className="asset-sample-badge">SAMPLE</span>}
                <div className="asset-toolbar">
                    <button type="button" className="asset-button" disabled={!filtered.length} onClick={() => downloadReport(definition, filtered, exportScope)}>
                        <Download size={16} aria-hidden="true"/> Excel CSV
                    </button>
                    <button type="button" className="asset-button" disabled={!filtered.length} onClick={() => printReport(definition, filtered, exportScope)}>
                        <Printer size={16} aria-hidden="true"/> Print / PDF
                    </button>
                </div>
            </div>
            {filtered.length ? <AdminDataTable headingId={heading} regionLabel={definition.title}
                columns={definition.columns.map(([, label]) => label)} serverPagination={pagination}>
                {pagination.items.map((row, index) => <tr key={row.id ?? row.assetId + '-' + index}>
                    {definition.columns.map(([field, label, kind]) => <td key={label}>{formatReportCell(row[field], kind, row.currency)}</td>)}
                </tr>)}
            </AdminDataTable> : <p className="asset-empty" role="status">
                {isWarranty ? 'No ' + exportScope.label + ' warranty records match this report.' : 'No sample records match this report.'}
            </p>}
        </section>
    </>;
}

export function AssetReporting({ page, assets = [], data, role }) {
    const business = role === 'business_user';
    const records = data?.records ?? {};
    return <div className="asset-reporting admin-overview">
        {page === 'reports' && !business ? <AssetReports assets={assets} records={records}/>
            : <AssetDashboard assets={assets} records={records} business={business}/>}
    </div>;
}
