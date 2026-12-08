import { officialAssets, sampleAssets } from './physicalAssetData.js';

const DAY = 86_400_000;
export const today = () => new Date().toISOString().slice(0, 10);
const moneyFormats = new Map();

export function assetCurrency(row) {
    const currency = String(row?.currency ?? '').trim().toUpperCase();
    return /^[A-Z]{3}$/u.test(currency) ? currency : 'INR';
}

function formatMoney(value, currency) {
    if (!moneyFormats.has(currency)) {
        moneyFormats.set(currency, new Intl.NumberFormat('en-IN', {
            style: 'currency', currency, currencyDisplay: 'code', minimumFractionDigits: 0, maximumFractionDigits: 2,
        }));
    }
    return moneyFormats.get(currency).format(value);
}
const reportCount = new Intl.NumberFormat('en-IN');
const missing = '—';

export const assetFilterFields = [
    ['category', 'Category'], ['manufacturer', 'Manufacturer'], ['model', 'Model'],
    ['buh', 'BUH'], ['division', 'Division'], ['department', 'Department'],
    ['location', 'Location'], ['status', 'Status'],
];

export function filterAssetRows(assets, filters) {
    return assets.filter(asset => {
        if (assetFilterFields.some(([field]) => filters[field] && asset[field] !== filters[field])) return false;
        if (filters.from && (!asset.purchaseDate || asset.purchaseDate < filters.from)) return false;
        if (filters.to && (!asset.purchaseDate || asset.purchaseDate > filters.to)) return false;
        return !filters.financialYear || financialYear(asset.purchaseDate) === filters.financialYear;
    });
}

export function financialYear(date) {
    if (!date) return '';
    const year = Number(date.slice(0, 4)) - (date.slice(5, 7) < '04' ? 1 : 0);
    return year + '–' + (year + 1);
}

export function formatReportCell(value, kind, currency = 'INR') {
    if (value == null || value === '') return missing;
    if (kind === 'money') return formatMoney(value, currency);
    if (kind === 'number') return reportCount.format(value);
    return String(value);
}

export function totalValue(rows, field) {
    const values = rows.map(row => row[field]).filter(value => value != null && value !== '' && Number.isFinite(Number(value)));
    return values.length ? values.reduce((total, value) => total + Number(value), 0) : null;
}

export function totalByCurrency(rows, field) {
    return groupRows(rows.map(row => ({ ...row, currency: assetCurrency(row) })), ['currency'])
        .flatMap(({ dimensions, rows: group }) => {
            const amount = totalValue(group, field);
            return amount == null ? [] : [{ currency: dimensions[0], amount }];
        }).sort((left, right) => left.currency.localeCompare(right.currency));
}

export function groupRows(rows, fields) {
    const groups = new Map();
    for (const row of rows) {
        const values = fields.map(field => row[field] || 'Unspecified');
        const key = JSON.stringify(values);
        if (!groups.has(key)) groups.set(key, { dimensions: values, rows: [] });
        groups.get(key).rows.push(row);
    }
    return [...groups.values()];
}

export function countStatus(assets, status) {
    return assets.filter(asset => asset.status === status).length;
}

export function daysUntil(date, now = today()) {
    if (!date) return null;
    const days = Math.round((Date.parse(date) - Date.parse(now)) / DAY);
    return Number.isFinite(days) ? days : null;
}

function assetIndex(assets) {
    return new Map(assets.map(asset => [asset.id, asset]));
}

export function reportRecords(records, group, assets) {
    const eligible = assetIndex(assets);
    return (records[group] ?? []).filter(record => eligible.has(record.assetId))
        .map(record => ({ ...record, currency: assetCurrency({ currency: record.currency ?? eligible.get(record.assetId).currency }) }));
}

function mostRecentByAsset(records, dateField, assetField = 'assetId') {
    const byAsset = new Map();
    for (const item of records) {
        const key = item[assetField];
        if (!byAsset.has(key) || (item[dateField] ?? '') >= (byAsset.get(key)[dateField] ?? '')) byAsset.set(key, item);
    }
    return byAsset;
}

export function warrantyAssets(assets, scope) {
    return scope === 'sample' ? sampleAssets(assets) : officialAssets(assets);
}

export function withWarranty(assets, records, now = today()) {
    const warranties = reportRecords(records, 'warranties', assets).filter(item => !item.readOnly);
    const started = mostRecentByAsset(warranties.filter(item => !item.startDate || item.startDate <= now), 'endDate');
    const scheduled = new Map();
    for (const item of warranties) {
        if (item.startDate > now && (!scheduled.has(item.assetId) || item.endDate < scheduled.get(item.assetId).endDate)) {
            scheduled.set(item.assetId, item);
        }
    }
    return assets.map(asset => {
        const warranty = started.get(asset.id) ?? scheduled.get(asset.id);
        return { ...asset, warrantyEnd: warranty?.endDate || asset.warrantyEnd || asset.warrantyEndDate,
            warrantyProvider: warranty?.provider || asset.warrantyProvider, warrantyStart: warranty?.startDate };
    });
}

function summarize(assets, fields) {
    const dimensionsWithCurrency = [...fields, 'currency'];
    const pricedAssets = assets.map(asset => ({ ...asset, currency: assetCurrency(asset) }));
    return groupRows(pricedAssets, dimensionsWithCurrency).map(({ dimensions, rows }) => ({
        ...Object.fromEntries(dimensionsWithCurrency.map((field, index) => [field, dimensions[index]])),
        count: rows.length, assigned: countStatus(rows, 'Assigned'), available: countStatus(rows, 'Available'),
        purchaseValue: totalValue(rows, 'purchaseValue'), bookValue: totalValue(rows, 'bookValue'),
    }));
}

// Official reports leave out fictional sample hardware and its TEST assignments; the register report lists them by Data Class.
const official = assets => assets.filter(asset => !asset.isSample && !asset.assignmentIsTest);

function allocationRows(assets, records) {
    const byAsset = mostRecentByAsset(reportRecords(records, 'assignments', assets), 'date');
    return official(assets).filter(asset => asset.employee && asset.status === 'Assigned').map(asset => {
        const saved = byAsset.get(asset.id);
        const assignment = saved?.employee === asset.employee ? saved : {};
        // Employee-wise allocation reports the employee's organization at assignment, not the asset's owning unit.
        return { ...asset, department: asset.employeeDepartment || assignment.department, division: asset.employeeDivision || assignment.division,
            buh: asset.employeeBuh || assignment.buh, employeeId: asset.employeeId || assignment.employeeId,
            date: asset.assignedDate || assignment.date, condition: assignment.condition || asset.condition };
    });
}

function procurementRows(assets, records, includeUnlinked) {
    const saved = reportRecords(records, 'procurement', assets);
    const linked = mostRecentByAsset(saved, 'purchaseDate');
    const purchases = assets.filter(asset => asset.purchaseDate).map(asset => ({
        ...asset, ...linked.get(asset.id), quantity: 1,
        currency: linked.get(asset.id)?.currency || asset.currency,
        vendor: linked.get(asset.id)?.vendor || asset.vendor || asset.supplier,
        assetName: asset.name, poNumber: linked.get(asset.id)?.poNumber || asset.poNumber || asset.purchaseOrder,
        invoiceNumber: linked.get(asset.id)?.invoiceNumber || asset.invoiceNumber,
        status: linked.get(asset.id)?.status || 'Sample acquisition',
    }));
    if (!includeUnlinked) return purchases;
    const drafts = (records.procurement ?? []).filter(row => !row.assetId).map(row => ({
        ...row, purchaseDate: row.purchaseDate || row.date, vendor: row.vendor || row.supplier,
        assetName: row.assetName || row.name, purchaseValue: row.purchaseValue ?? row.amount,
    }));
    return [...purchases, ...drafts];
}

const agingBands = ['Less than 1 year', '1–2 years', '2–3 years', '3–5 years', 'More than 5 years'];
function agingBand(date, now) {
    if (!date) return 'Purchase date unspecified';
    const years = Number(now.slice(0, 4)) - Number(date.slice(0, 4)) - (now.slice(5) < date.slice(5) ? 1 : 0);
    if (years < 0 || !Number.isFinite(years)) return 'Purchase date unspecified';
    if (years < 3) return agingBands[years];
    const fiveYearMark = String(Number(date.slice(0, 4)) + 5) + date.slice(4);
    return agingBands[now <= fiveYearMark ? 3 : 4];
}

const reportDefinitions = [
    {
        id: 'register', title: 'Complete Asset Register',
        columns: [['id', 'Asset ID'], ['name', 'Asset Name'], ['category', 'Category'], ['manufacturer', 'Manufacturer'],
            ['model', 'Model'], ['serialNumber', 'Serial Number'], ['purchaseDate', 'Purchase Date'],
            ['purchaseValue', 'Purchase Cost', 'money'], ['status', 'Current Status'], ['employee', 'Assigned Employee'],
            ['department', 'Department'], ['division', 'Division'], ['buh', 'BUH'], ['dataClass', 'Data Class']],
        rows: assets => assets,
    },
    {
        id: 'allocation', title: 'Employee-wise Asset Allocation',
        columns: [['employeeId', 'Employee ID'], ['employee', 'Employee Name'], ['department', 'Department'],
            ['division', 'Division'], ['buh', 'BUH'], ['id', 'Asset ID'], ['model', 'Model'],
            ['serialNumber', 'Serial Number'], ['date', 'Assigned Date'], ['condition', 'Asset Condition']],
        rows: allocationRows,
    },
    {
        id: 'department', title: 'Department-wise Asset Report',
        columns: [['department', 'Department'], ['category', 'Asset Category'], ['count', 'Total Assets', 'number'],
            ['assigned', 'Assigned Assets', 'number'], ['available', 'Available Assets', 'number'],
            ['purchaseValue', 'Total Purchase Value', 'money'], ['bookValue', 'Net Book Value', 'money']],
        rows: assets => summarize(official(assets), ['department', 'category']),
    },
    {
        id: 'division', title: 'Division-wise Asset Report',
        columns: [['division', 'Division'], ['department', 'Department'], ['count', 'Asset Count', 'number'],
            ['purchaseValue', 'Procurement Cost', 'money'], ['bookValue', 'Current Book Value', 'money']],
        rows: assets => summarize(official(assets), ['division', 'department']),
    },
    {
        id: 'buh', title: 'BUH-wise Asset Report',
        columns: [['buh', 'BUH'], ['division', 'Division'], ['department', 'Department'], ['count', 'Asset Count', 'number'],
            ['purchaseValue', 'Purchase Value', 'money'], ['bookValue', 'Current Book Value', 'money']],
        rows: assets => summarize(official(assets), ['buh', 'division', 'department']),
    },
    {
        id: 'warranty', title: 'Warranty Expiry Report',
        columns: [['id', 'Asset ID'], ['manufacturer', 'Manufacturer'], ['model', 'Model'], ['serialNumber', 'Serial Number'],
            ['warrantyProvider', 'Warranty Provider'], ['warrantyEnd', 'Warranty End Date'], ['days', 'Remaining Warranty Days', 'number']],
        rows: (assets, records, { now, windowDays, warrantyScope }) => withWarranty(warrantyAssets(assets, warrantyScope), records, now)
            .filter(asset => asset.warrantyEnd)
            .map(asset => ({ ...asset, days: daysUntil(asset.warrantyEnd, now) }))
            .filter(asset => {
                if (!windowDays) return true;
                if (windowDays === 'expired') return asset.days < 0;
                return (!asset.warrantyStart || asset.warrantyStart <= now) && asset.days >= 0 && asset.days <= Number(windowDays);
            }),
    },
    {
        id: 'maintenance', title: 'Maintenance History',
        columns: [['assetId', 'Asset ID'], ['issue', 'Issue'], ['reportedDate', 'Reported Date'], ['cost', 'Repair Cost', 'money'],
            ['vendor', 'Vendor'], ['resolution', 'Resolution'], ['status', 'Status']],
        rows: (assets, records) => reportRecords(records, 'maintenance', assets).map(row => ({
            ...row, cost: row.cost ?? row.repairCost, vendor: row.vendor || row.serviceProvider,
        })),
    },
    {
        id: 'transfer', title: 'Asset Transfer History',
        columns: [['assetId', 'Asset ID'], ['previousEmployee', 'Previous Employee'], ['newEmployee', 'New Employee'],
            ['previousDepartment', 'Previous Department'], ['newDepartment', 'New Department'], ['date', 'Transfer Date'],
            ['status', 'Status']],
        rows: (assets, records) => reportRecords(records, 'transfers', assets),
    },
    {
        id: 'disposal', title: 'Asset Disposal Report',
        columns: [['assetId', 'Asset ID'], ['purchaseValue', 'Purchase Cost', 'money'],
            ['accumulated', 'Accumulated Depreciation', 'money'], ['bookValue', 'Net Book Value', 'money'],
            ['saleValue', 'Disposal Value', 'money'], ['date', 'Disposal Date'], ['status', 'Status']],
        rows: (assets, records) => {
            const byId = assetIndex(assets);
            const previews = mostRecentByAsset(reportRecords(records, 'depreciation', assets), 'asOfDate');
            return reportRecords(records, 'disposal', assets).map(row => ({
                ...row, purchaseValue: byId.get(row.assetId)?.purchaseValue,
                accumulated: row.accumulated ?? previews.get(row.assetId)?.accumulated,
            }));
        },
    },
    {
        id: 'procurement', title: 'Procurement Report',
        columns: [['purchaseDate', 'Purchase Date'], ['vendor', 'Vendor'], ['poNumber', 'Purchase Order'],
            ['invoiceNumber', 'Invoice Number'], ['assetName', 'Asset Name'], ['category', 'Asset Category'], ['quantity', 'Quantity', 'number'],
            ['purchaseValue', 'Total Purchase Cost', 'money'], ['status', 'Status']],
        rows: (assets, records, { includeUnlinked }) => procurementRows(assets, records, includeUnlinked),
    },
    {
        id: 'aging', title: 'Asset Aging Report',
        columns: [['id', 'Asset ID'], ['name', 'Asset Name'], ['category', 'Category'], ['purchaseDate', 'Purchase Date'],
            ['age', 'Age Band'], ['status', 'Status'], ['bookValue', 'Book Value', 'money']],
        rows: (assets, _records, { now }) => assets.map(asset => ({ ...asset, age: agingBand(asset.purchaseDate, now) })),
    },
    {
        id: 'reconciliation', title: 'Asset Reconciliation Report',
        columns: [['id', 'Asset ID'], ['serialNumber', 'Registered Serial Number'], ['location', 'Registered Location'],
            ['observedSerialNumber', 'Observed Serial Number'], ['observedLocation', 'Observed Location'],
            ['date', 'Verification Date'], ['verificationStatus', 'Verification Result']],
        rows: (assets, records) => {
            const latest = mostRecentByAsset(reportRecords(records, 'stocktake', assets), 'date');
            return assets.map(asset => {
                const check = latest.get(asset.id);
                return { ...asset, observedSerialNumber: check?.observedSerialNumber,
                    observedLocation: check?.observedLocation, date: check?.date, verificationStatus: check?.status ?? 'Not verified' };
            });
        },
    },
];

export const assetReports = reportDefinitions.map(report => {
    if (!report.columns.some(([, , kind]) => kind === 'money')) return report;
    return {
        ...report,
        columns: [...report.columns, ['currency', 'Currency']],
        rows: (...args) => report.rows(...args).map(row => ({ ...row, currency: assetCurrency(row) })),
    };
});
