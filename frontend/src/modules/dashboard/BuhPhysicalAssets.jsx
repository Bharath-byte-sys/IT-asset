import { useEffect, useId, useState } from 'react';
import { getBusinessUserPhysicalAssets } from '../../api/dashboard.api.js';
import { ApiError } from '../../api/client.js';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { formatFinanceMoney } from '../finance/finance-presentation.js';
import { DashboardNotice, ScopeFilterBar, departmentOptions } from './BuhDashboardShared.jsx';

// PRD Phase 2 §4.3 and §5.16: a view-only physical asset dashboard for the signed-in head's scope.
// The server restricts every row; this view only presents what it returns and offers no create, edit,
// assign or transfer controls.

const defaultFilters = { divisionId: '', departmentId: '' };
const missing = '—';
const notRecorded = 'Not recorded';
const notAvailable = 'Not available';
const statusLabels = {
    ordered: 'Ordered', received: 'Received', in_stock: 'In stock', available: 'Available', assigned: 'Assigned',
    under_inspection: 'Under inspection', under_maintenance: 'Under maintenance', under_repair: 'Under repair',
    lost: 'Lost', damaged: 'Damaged', retired: 'Retired', disposed: 'Disposed',
};
const conditionLabels = { new: 'New', good: 'Good', fair: 'Fair', poor: 'Poor', damaged: 'Damaged' };
const statusLabel = status => statusLabels[status] ?? status ?? missing;
const text = value => value == null || value === '' ? missing : value;
const moneyList = rows => rows?.length ? rows.map(row => formatFinanceMoney(row.currency, row.amount)).join('; ') : missing;
const monthLabel = month => {
    const [year, value] = String(month).split('-').map(Number);
    return Number.isInteger(year) && Number.isInteger(value)
        ? new Date(Date.UTC(year, value - 1, 1)).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })
        : month;
};

function warrantyText(asset) {
    if (!asset.warrantyEndDate) return notRecorded;
    if (asset.warrantyStatus === 'expired') return asset.warrantyEndDate + ' (expired)';
    if (asset.warrantyStatus === 'expiring') return asset.warrantyEndDate + ' (expiring soon)';
    return asset.warrantyEndDate;
}

function netBookText(nbv) {
    return nbv?.status === 'available' && nbv.amounts.length ? moneyList(nbv.amounts) : notAvailable;
}

function Metric({ title, children, note }) {
    return <div className="dashboard-card buh-metric">
        <h3>{title}</h3>
        {children}
        {note && <small>{note}</small>}
    </div>;
}

function CountValue({ value }) {
    return <p>{value.toLocaleString()}</p>;
}

function MoneyValues({ rows, empty }) {
    return rows.length ? <ul className="buh-monetary-values">
        {rows.map(row => <li key={row.currency}><strong>{formatFinanceMoney(row.currency, row.amount) ?? missing}</strong></li>)}
    </ul> : <p className="buh-empty-metric">{empty}</p>;
}

function bars(entries, magnitude) {
    const maximum = entries.reduce((max, entry) => Math.max(max, magnitude(entry)), 0);
    return entries.map(entry => ({ entry, width: maximum > 0 ? Math.round(magnitude(entry) / maximum * 10_000) / 100 : 0 }));
}

// Bars are decorative; the same values are always available as text and in a data table.
function AssetChart({ title, label, rows, kind = 'count', empty, rowLabel = row => text(row.name) }) {
    const heading = useId();
    const groups = new Map();
    for (const row of rows) {
        const key = kind === 'money' ? row.currency : '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    const value = row => kind === 'money' ? formatFinanceMoney(row.currency, row.amount) ?? missing : row.count.toLocaleString();
    const columns = kind === 'money' ? [label, 'Currency', 'Amount'] : [label, 'Assets'];
    return <section className="dashboard-card buh-chart" aria-labelledby={heading}>
        <h3 id={heading}>{title}</h3>
        {!rows.length ? <p>{empty}</p> : <>
            <div className="buh-chart-series" role="group" aria-label={title + ' chart'}>
                {[...groups].map(([currency, entries]) => <div key={currency || 'count'}>
                    {currency && <h4>{currency}</h4>}
                    <ol>
                        {bars(entries, row => kind === 'money' ? Number(row.amount) : row.count).map(({ entry, width }, index) =>
                            <li key={index}>
                                <div className="buh-chart-label"><span>{rowLabel(entry)}</span><strong>{value(entry)}</strong></div>
                                <div className="buh-chart-track" aria-hidden="true">
                                    <span className="buh-chart-bar" style={{ width: width + '%' }}/>
                                </div>
                            </li>)}
                    </ol>
                </div>)}
            </div>
            <details className="buh-chart-data">
                <summary>View data table</summary>
                <AdminDataTable headingId={heading} columns={columns} className="buh-breakdown-table" paginationKey={rows}>
                    {rows.map((row, index) => <tr key={index}>
                        <td>{rowLabel(row)}</td>
                        {kind === 'money' ? <><td>{row.currency}</td><td>{formatFinanceMoney(row.currency, row.amount) ?? missing}</td></>
                            : <td>{row.count.toLocaleString()}</td>}
                    </tr>)}
                </AdminDataTable>
            </details>
        </>}
    </section>;
}

function ReportTable({ title, description, columns, rows, empty, renderRow, className = '' }) {
    const heading = useId();
    return <section className="dashboard-card buh-asset-report" aria-labelledby={heading}>
        <h3 id={heading}>{title}</h3>
        {description && <p className="buh-comparison-note">{description}</p>}
        {rows.length ? <AdminDataTable headingId={heading} columns={columns} className={'buh-asset-table ' + className} paginationKey={rows}>
            {rows.map(renderRow)}
        </AdminDataTable> : <p>{empty}</p>}
    </section>;
}

const inventoryCells = row => <>
    <td>{text(row.categoryName)}</td><td>{row.totalAssets}</td><td>{row.assignedAssets}</td><td>{row.availableAssets}</td>
    <td>{row.underRepairAssets}</td><td>{moneyList(row.purchaseValue)}</td><td>{netBookText(row.netBookValue)}</td>
</>;
const inventoryColumns = ['Asset category', 'Total', 'Assigned', 'Available', 'Under repair', 'Total purchase value', 'Net book value'];

function OfficialAssets({ data, showDivisions }) {
    const { kpis, charts, reports } = data.official;
    const nbv = kpis.netBookValue;
    const empty = 'No official assets are recorded for this selection.';
    // With nothing official in scope, one notice replaces seven empty charts and five empty reports.
    const hasOfficialRows = [...Object.values(charts), ...Object.values(reports)].some(rows => rows.length > 0);
    return <>
        <section aria-labelledby="buh-asset-summary-heading" className="buh-report-section">
            <h2 id="buh-asset-summary-heading">Official asset summary</h2>
            <p>Official company assets owned by your authorized organization scope, as of {data.asOf}.
                SAMPLE / TEST hardware is not included in these figures.</p>
            <div className="buh-summary-grid">
                <Metric title="Total Assets"><CountValue value={kpis.totalAssets}/></Metric>
                <Metric title="Assigned Assets"><CountValue value={kpis.assignedAssets}/></Metric>
                <Metric title="Available Assets"><CountValue value={kpis.availableAssets}/></Metric>
                <Metric title="Assets Under Repair"><CountValue value={kpis.underRepairAssets}/></Metric>
                <Metric title="Assets Nearing Warranty Expiry" note={'Within ' + data.warrantyWarningDays + ' days'
                    + (kpis.warrantyNotRecorded ? '. Warranty not recorded for ' + kpis.warrantyNotRecorded.toLocaleString()
                        + (kpis.warrantyNotRecorded === 1 ? ' asset.' : ' assets.') : '.')}>
                    <CountValue value={kpis.warrantyExpiringSoon}/>
                </Metric>
                <Metric title="Total Procurement Cost" note="Recorded purchase cost, excluding tax.">
                    <MoneyValues rows={kpis.procurementCost} empty="No official procurement cost recorded."/>
                </Metric>
                <Metric title="Current Net Book Value" note={nbv.status === 'available' ? 'From posted depreciation records.'
                    : 'Shown once valid depreciation records exist for every asset ('
                        + nbv.assetsWithDepreciation + ' of ' + nbv.assetsInScope + ' recorded).'}>
                    {nbv.status === 'available' ? <MoneyValues rows={nbv.amounts} empty={notAvailable}/> : <p>{notAvailable}</p>}
                </Metric>
            </div>
        </section>
        {!hasOfficialRows && <section aria-labelledby="buh-asset-charts-heading" className="buh-report-section">
            <h2 id="buh-asset-charts-heading">Asset charts and reports</h2>
            <p className="buh-section-empty">No official assets, procurement, warranty or maintenance records exist for this
                selection. Charts and the employee, department, division, BUH and procurement reports appear once IT
                records official assets in your scope.</p>
        </section>}
        {hasOfficialRows && <><section aria-labelledby="buh-asset-charts-heading" className="buh-report-section">
            <h2 id="buh-asset-charts-heading">Asset charts</h2>
            <div className="buh-chart-grid">
                <AssetChart title="Asset Category Distribution" label="Category" rows={charts.categories} empty={empty}/>
                <AssetChart title="Department-wise Asset Count" label="Department" rows={charts.departments} empty={empty}
                    rowLabel={row => row.name ?? 'Department not recorded'}/>
                {showDivisions && <AssetChart title="Division-wise Asset Count" label="Division" rows={charts.divisions} empty={empty}
                    rowLabel={row => row.name ?? 'Division not recorded'}/>}
                <AssetChart title="Monthly Procurement Cost" label="Month" kind="money" rows={charts.monthlyProcurement}
                    empty="No official procurement cost recorded." rowLabel={row => monthLabel(row.month)}/>
                <AssetChart title="Asset Acquisition Trend" label="Month" rows={charts.acquisitionTrend}
                    empty="No official acquisitions recorded." rowLabel={row => monthLabel(row.month)}/>
                <AssetChart title="Warranty Expiry Trend" label="Month" rows={charts.warrantyExpiryTrend}
                    empty="No warranty expiries are recorded for the next 12 months." rowLabel={row => monthLabel(row.month)}/>
                <AssetChart title="Maintenance Expenditure" label="Month" kind="money" rows={charts.maintenanceExpenditure}
                    empty="No maintenance expenditure recorded." rowLabel={row => monthLabel(row.month)}/>
            </div>
        </section>
        <section aria-labelledby="buh-asset-reports-heading" className="buh-report-section">
            <h2 id="buh-asset-reports-heading">Detailed reports</h2>
            <ReportTable title="Employee-wise Asset Allocation" rows={reports.employeeAllocation}
                empty="No official assets in this scope are assigned to employees."
                columns={['Employee ID', 'Employee name', 'Department', 'Division', 'BUH', 'Asset ID', 'Model', 'Serial number', 'Assigned date', 'Condition']}
                renderRow={row => <tr key={row.assetCode}>
                    <td>{text(row.employeeCode)}</td><td>{text(row.employeeName)}</td><td>{text(row.departmentName)}</td>
                    <td>{text(row.divisionName)}</td><td>{text(row.buhName)}</td><td>{row.assetCode}</td>
                    <td>{text([row.manufacturerName, row.modelName].filter(Boolean).join(' '))}</td><td>{text(row.serialNumber)}</td>
                    <td>{text(row.assignedDate)}</td><td>{conditionLabels[row.condition] ?? text(row.condition)}</td>
                </tr>}/>
            <ReportTable title="Department-wise Asset Inventory" rows={reports.departmentInventory} empty={empty}
                columns={['Department', 'Division', ...inventoryColumns]}
                renderRow={(row, index) => <tr key={index}>
                    <td>{row.departmentName ?? 'Department not recorded'}</td><td>{text(row.divisionName)}</td>{inventoryCells(row)}
                </tr>}/>
            {showDivisions && <ReportTable title="Division-wise Asset Inventory" rows={reports.divisionInventory} empty={empty}
                columns={['Division', 'BUH', ...inventoryColumns]}
                renderRow={(row, index) => <tr key={index}>
                    <td>{row.divisionName ?? 'Division not recorded'}</td><td>{text(row.buhName)}</td>{inventoryCells(row)}
                </tr>}/>}
            {showDivisions && <ReportTable title="BUH-wise Asset Inventory" rows={reports.buhInventory} empty={empty}
                columns={['BUH', ...inventoryColumns]}
                renderRow={(row, index) => <tr key={index}><td>{text(row.buhName)}</td>{inventoryCells(row)}</tr>}/>}
            <ReportTable title="Hardware Procurement Expenditure" rows={reports.procurement}
                description="Recorded purchase cost of official assets, excluding tax."
                empty="No official hardware procurement is recorded for this selection."
                columns={['Purchase date', 'Asset ID', 'Asset', 'Category', 'Model', 'Department', 'Purchase cost']}
                renderRow={row => <tr key={row.assetCode}>
                    <td>{row.purchaseDate}</td><td>{row.assetCode}</td><td>{text(row.assetName)}</td><td>{text(row.categoryName)}</td>
                    <td>{text([row.manufacturerName, row.modelName].filter(Boolean).join(' '))}</td><td>{text(row.departmentName)}</td>
                    <td>{formatFinanceMoney(row.currency, row.purchaseCost) ?? missing}</td>
                </tr>}/>
        </section></>}
    </>;
}

function SampleAssets({ sample }) {
    const heading = useId();
    const { counts, assets } = sample;
    return <section className="dashboard-card buh-sample" aria-labelledby={heading}>
        <div className="buh-sample-banner" role="note">
            <strong>SAMPLE / TEST DATA</strong>
            <span>Fictional hardware used for testing. These are not company assets and are excluded from every
                official count, cost, net book value and report on this page. Assignments are TEST assignments,
                not genuine custody.</span>
        </div>
        <h2 id={heading}>Sample / test assets in scope</h2>
        <dl className="buh-sample-counts">
            <div><dt>Sample assets</dt><dd>{counts.totalAssets}</dd></div>
            <div><dt>TEST assigned</dt><dd>{counts.assignedAssets}</dd></div>
            <div><dt>Available</dt><dd>{counts.availableAssets}</dd></div>
            <div><dt>Under repair</dt><dd>{counts.underRepairAssets}</dd></div>
        </dl>
        <details>
        <summary>Show sample asset list ({assets.length.toLocaleString()})</summary>
        <AdminDataTable headingId={heading} className="buh-asset-table" paginationKey={assets}
            columns={['Asset ID', 'Category', 'Model', 'Serial number', 'Status', 'Department', 'TEST holder', 'Warranty expiry']}>
            {assets.map(asset => <tr key={asset.id}>
                <td>{asset.assetCode} <span className="buh-sample-badge">SAMPLE</span></td>
                <td>{text(asset.categoryName)}</td>
                <td>{text([asset.manufacturerName, asset.modelName].filter(Boolean).join(' '))}</td>
                <td>{text(asset.serialNumber)}</td><td>{statusLabel(asset.status)}</td><td>{text(asset.departmentName)}</td>
                <td>{asset.assignment ? text(asset.assignment.employeeName) + ' (TEST)' : missing}</td>
                <td>{warrantyText(asset)}</td>
            </tr>)}
        </AdminDataTable>
        </details>
    </section>;
}

export function BuhPhysicalAssets({ scope, handleSessionError, loseAccess }) {
    const [draftFilters, setDraftFilters] = useState(defaultFilters);
    const [appliedFilters, setAppliedFilters] = useState(defaultFilters);
    const [report, setReport] = useState({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        void getBusinessUserPhysicalAssets(appliedFilters, controller.signal).then(data => {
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

    const hasDivisionAccess = scope.divisions.length > 0;
    const options = { divisionId: scope.divisions, departmentId: departmentOptions(scope, draftFilters.divisionId) };
    const draftEntries = Object.entries(draftFilters);
    const canApply = draftEntries.some(([name, value]) => value !== appliedFilters[name])
        && draftEntries.every(([name, value]) => !value || options[name].some(option => String(option.id) === value));
    const hasAppliedFilters = Object.values(appliedFilters).some(Boolean);
    const canReset = hasAppliedFilters || Object.values(draftFilters).some(Boolean);

    function changeFilter(name, value) {
        setDraftFilters(current => ({ ...current, [name]: value, ...(name === 'divisionId' && { departmentId: '' }) }));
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
        <ScopeFilterBar idPrefix="buh-asset" scope={scope} filters={draftFilters} onChange={changeFilter}
            onApply={applyFilters} onReset={resetFilters} canApply={canApply} canReset={canReset}/>
        <p className="buh-read-only-note">View only. Physical assets are registered, assigned and transferred by IT.</p>
        {report.status === 'loading' && <DashboardNotice message="Loading physical assets..."/>}
        {report.status === 'error' && <DashboardNotice message="The physical asset report could not be loaded." retry={() => {
            setReport({ status: 'loading' });
            setAttempt(current => current + 1);
        }}/>}
        {report.status === 'ready' && <>
            <OfficialAssets data={report.data} showDivisions={hasDivisionAccess}/>
            {report.data.sample.assets.length > 0 && <SampleAssets sample={report.data.sample}/>}
        </>}
    </>;
}
