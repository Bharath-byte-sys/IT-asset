import { titleLabel } from './physicalAssetData.js';

const DAY = 86_400_000;
export const today = () => new Date().toISOString().slice(0, 10);
const moneyFormats = new Map();

export function assetFinancialCurrency(row) {
    if (!row) return null;
    const source = Object.hasOwn(row, 'financialCurrency') ? row.financialCurrency : row.currency;
    const currency = String(source ?? '').trim().toUpperCase();
    return /^[A-Z]{3}$/u.test(currency) ? currency : null;
}

export function assetCurrency(row) {
    return assetFinancialCurrency(row) ?? 'INR';
}

function minorUnits(value) {
    const parts = /^(-?)(\d+)(?:\.(\d{1,2}))?$/u.exec(String(value ?? '').trim());
    if (!parts) return null;
    const [, sign, whole, fraction = ''] = parts;
    return BigInt(sign + whole + fraction.padEnd(2, '0'));
}

function decimalAmount(cents) {
    const sign = cents < 0n ? '-' : '';
    const digits = (cents < 0n ? -cents : cents).toString().padStart(3, '0');
    return sign + digits.slice(0, -2) + '.' + digits.slice(-2);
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

export function formatReportCell(value, kind, currency) {
    if (kind === 'money') {
        const amount = minorUnits(value);
        const code = assetFinancialCurrency({ currency });
        return amount == null || !code ? 'N/A' : formatMoney(decimalAmount(amount), code);
    }
    if (value == null || value === '') return missing;
    if (kind === 'number') return reportCount.format(value);
    return String(value);
}

export function compareMoneyRows(left, right, field, ascending) {
    const leftCurrency = assetFinancialCurrency(left);
    const rightCurrency = assetFinancialCurrency(right);
    const leftAmount = leftCurrency ? minorUnits(left[field]) : null;
    const rightAmount = rightCurrency ? minorUnits(right[field]) : null;
    if (leftAmount == null || rightAmount == null) return Number(leftAmount == null) - Number(rightAmount == null);
    if (leftCurrency !== rightCurrency) return leftCurrency.localeCompare(rightCurrency);
    const order = Number(leftAmount > rightAmount) - Number(leftAmount < rightAmount);
    return ascending ? order : -order;
}

export function totalValue(rows, field) {
    const values = rows.map(row => minorUnits(row[field])).filter(value => value != null);
    return values.length ? decimalAmount(values.reduce((total, value) => total + value, 0n)) : null;
}

export function totalByCurrency(rows, field) {
    const priced = rows.flatMap(row => {
        const currency = assetFinancialCurrency(row);
        return currency ? [{ ...row, currency }] : [];
    });
    return groupRows(priced, ['currency'])
        .flatMap(({ dimensions, rows: group }) => {
            const amount = totalValue(group, field);
            return amount == null ? [] : [{ currency: dimensions[0], amount }];
        }).sort((left, right) => left.currency.localeCompare(right.currency));
}

export function completeAssetTotals(rows, field) {
    const totals = new Map();
    for (const row of rows) {
        const currency = assetFinancialCurrency(row);
        const amount = minorUnits(row[field]);
        if (!currency || amount == null || amount < 0n) return [];
        totals.set(currency, (totals.get(currency) ?? 0n) + amount);
    }
    return [...totals].sort(([left], [right]) => left.localeCompare(right))
        .map(([currency, amount]) => ({ currency, amount: decimalAmount(amount) }));
}

// Sums only the rows that carry a value (for example posted book value); `counted` says how many rows the total covers.
export function availableAssetTotals(rows, field) {
    const totals = new Map();
    let counted = 0;
    for (const row of rows) {
        const currency = assetFinancialCurrency(row);
        const amount = minorUnits(row[field]);
        if (!currency || amount == null || amount < 0n) continue;
        counted += 1;
        totals.set(currency, (totals.get(currency) ?? 0n) + amount);
    }
    return {
        counted,
        totals: [...totals].sort(([left], [right]) => left.localeCompare(right))
            .map(([currency, amount]) => ({ currency, amount: decimalAmount(amount) })),
    };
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
        .map(record => ({
            ...record, currency: record.currency == null
                ? assetFinancialCurrency(eligible.get(record.assetId)) : assetFinancialCurrency(record),
        }));
}

export function maintenanceCostLabel(costs) {
    return totalByCurrency(costs, 'amount').map(({ currency, amount }) =>
        formatReportCell(amount, 'money', currency)).join(' · ');
}

export function maintenanceCostRows(records, assets) {
    return reportRecords(records, 'maintenance', assets).flatMap(request => {
        if (request.costs) {
            return request.costs.filter(cost => !cost.recoveredFromWarranty)
                .map(cost => ({ ...cost, incurredOn: cost.incurredOn || request.reportedDate }));
        }
        const amount = request.cost ?? request.repairCost;
        return amount == null ? [] : [{ amount, currency: request.currency, incurredOn: request.reportedDate }];
    });
}

function mostRecentByAsset(records, dateField, assetField = 'assetId') {
    const byAsset = new Map();
    for (const item of records) {
        const key = item[assetField];
        if (!byAsset.has(key) || (item[dateField] ?? '') >= (byAsset.get(key)[dateField] ?? '')) byAsset.set(key, item);
    }
    return byAsset;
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
    const pricedAssets = assets.map(asset => ({ ...asset, currency: assetFinancialCurrency(asset) }));
    return groupRows(pricedAssets, dimensionsWithCurrency).map(({ dimensions, rows }) => ({
        ...Object.fromEntries(dimensionsWithCurrency.map((field, index) => [field, dimensions[index]])),
        count: rows.length, assigned: countStatus(rows, 'Assigned'), available: countStatus(rows, 'Available'),
        purchaseValue: completeAssetTotals(rows, 'purchaseValue')[0]?.amount ?? null,
        bookValue: completeAssetTotals(rows, 'bookValue')[0]?.amount ?? null,
    }));
}

function allocationRows(assets, records) {
    const byAsset = mostRecentByAsset(reportRecords(records, 'assignments', assets), 'date');
    return assets.filter(asset => asset.employee && asset.status === 'Assigned').map(asset => {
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
        financialCurrency: linked.get(asset.id)?.currency ?? assetFinancialCurrency(asset),
        vendor: linked.get(asset.id)?.vendor || asset.vendor || asset.supplier,
        assetName: asset.name, poNumber: linked.get(asset.id)?.poNumber || asset.poNumber || asset.purchaseOrder,
        invoiceNumber: linked.get(asset.id)?.invoiceNumber || asset.invoiceNumber,
        status: linked.get(asset.id)?.status || 'Recorded acquisition',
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

function transferHistoryRows(assets, records) {
    const byId = assetIndex(assets);
    return (records.transferHistory ?? []).flatMap(row => {
        const asset = byId.get(row.assetCode);
        if (!asset) return [];
        const status = titleLabel(row.status);
        const historicalAssets = ['previous', 'new'].map(side => ({
            ...asset, status, department: row[side + 'Department'], division: row[side + 'Division'],
            buh: row[side + 'Buh'], location: row[side + 'Location'],
        }));
        return [{
            id: row.id, assetId: row.assetCode, reference: row.reference, status, date: row.transferDate,
            previousEmployee: row.previousEmployee,
            newEmployee: row.newEmployee ?? (row.status === 'completed' ? row.previousEmployee : null),
            previousDepartment: row.previousDepartment, newDepartment: row.newDepartment,
            previousCostCenter: [row.previousCostCenterCode, row.previousCostCenter].filter(Boolean).join(' · '),
            newCostCenter: [row.newCostCenterCode, row.newCostCenter].filter(Boolean).join(' · '),
            approvalHistory: (row.history ?? []).map(entry =>
                [titleLabel(entry.toStatus), entry.actorName, entry.occurredAt?.slice(0, 10)].filter(Boolean).join(' · ')).join(' | '),
            filterAssets: historicalAssets,
        }];
    });
}

function disposalHistoryRows(assets, records) {
    const byId = assetIndex(assets);
    return (records.disposalHistory ?? []).flatMap(row => {
        const asset = byId.get(row.assetCode);
        if (!asset) return [];
        const currency = assetFinancialCurrency(row);
        const registeredCurrency = row.registeredCurrency ?? assetFinancialCurrency(asset);
        const status = titleLabel(row.status);
        return [{
            id: row.id, assetId: row.assetCode, reference: row.reference, currency,
            purchaseValue: currency && currency === registeredCurrency ? row.registeredPurchaseCost ?? asset.purchaseValue : null,
            accumulated: row.postedAccumulatedDepreciation ?? null, bookValue: row.postedBookValue ?? null,
            confirmedBookValue: row.bookValue, saleValue: row.disposalDate ? row.saleValue : null, date: row.disposalDate,
            method: titleLabel(row.method), reason: row.reason, status, approvedBy: row.approvedBy,
            filterAssets: [{ ...asset, status }],
        }];
    });
}

const amcColumns = [
    ['contractReference', 'Contract Reference'], ['vendorName', 'AMC Vendor'], ['assetCodes', 'Covered Assets'],
    ['startDate', 'Start Date'], ['endDate', 'End Date'], ['renewalDate', 'Renewal Date'],
    ['contractValue', 'Contract Value', 'money'], ['coverageStatus', 'Coverage Status'], ['renewal', 'Renewal Due'],
];

function amcRows(assets, records) {
    const authorized = new Map(assets.map(asset => [String(asset.recordId), asset]));
    return (records.amc ?? []).flatMap(contract => {
        const linked = contract.assets.map(asset => authorized.get(String(asset.id))).filter(Boolean);
        if (contract.assets.length && !linked.length) return [];
        return [{
            ...contract, filterAssets: linked, assetCodes: linked.map(asset => asset.id).join(', '),
            coverageStatus: titleLabel(contract.coverageStatus), renewal: contract.renewalDue ? 'Yes' : 'No',
        }];
    });
}

const reportDefinitions = [
    {
        id: 'register', title: 'Complete Asset Register',
        columns: [['id', 'Asset ID'], ['name', 'Asset Name'], ['category', 'Category'], ['manufacturer', 'Manufacturer'],
            ['model', 'Model'], ['serialNumber', 'Serial Number'], ['purchaseDate', 'Purchase Date'],
            ['purchaseValue', 'Purchase Cost', 'money'], ['bookValue', 'Current Book Value', 'money'],
            ['status', 'Current Status'], ['employee', 'Assigned Employee'], ['department', 'Department'],
            ['division', 'Division'], ['buh', 'BUH']],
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
        rows: assets => summarize(assets, ['department', 'category']),
    },
    {
        id: 'division', title: 'Division-wise Asset Report',
        columns: [['division', 'Division'], ['department', 'Department'], ['count', 'Asset Count', 'number'],
            ['purchaseValue', 'Procurement Cost', 'money'], ['bookValue', 'Current Book Value', 'money']],
        rows: assets => summarize(assets, ['division', 'department']),
    },
    {
        id: 'buh', title: 'BUH-wise Asset Report',
        columns: [['buh', 'BUH'], ['division', 'Division'], ['department', 'Department'], ['count', 'Asset Count', 'number'],
            ['purchaseValue', 'Purchase Value', 'money'], ['bookValue', 'Current Book Value', 'money']],
        rows: assets => summarize(assets, ['buh', 'division', 'department']),
    },
    {
        id: 'warranty', title: 'Warranty Expiry Report',
        columns: [['id', 'Asset ID'], ['manufacturer', 'Manufacturer'], ['model', 'Model'], ['serialNumber', 'Serial Number'],
            ['warrantyProvider', 'Warranty Provider'], ['warrantyEnd', 'Warranty End Date'], ['days', 'Remaining Warranty Days', 'number']],
        rows: (assets, records, { now, windowDays }) => withWarranty(assets, records, now)
            .filter(asset => asset.warrantyEnd)
            .map(asset => ({ ...asset, days: daysUntil(asset.warrantyEnd, now) }))
            .filter(asset => {
                if (!windowDays) return true;
                if (windowDays === 'expired') return asset.days < 0;
                return (!asset.warrantyStart || asset.warrantyStart <= now) && asset.days >= 0 && asset.days <= Number(windowDays);
            }),
    },
    {
        id: 'amcActive', title: 'Active AMC Contracts', columns: amcColumns, rows: amcRows,
    },
    {
        id: 'amcRenewals', title: 'AMC Renewals Due', columns: amcColumns, rows: amcRows,
    },
    {
        id: 'maintenance', title: 'Maintenance History',
        columns: [['assetId', 'Asset ID'], ['issue', 'Issue'], ['reportedDate', 'Reported Date'], ['cost', 'Repair Cost', 'money'],
            ['vendor', 'Vendor'], ['resolution', 'Resolution'], ['status', 'Status']],
        rows: (assets, records) => reportRecords(records, 'maintenance', assets).flatMap(row => {
            const reportRow = { ...row, cost: row.cost ?? row.repairCost, vendor: row.vendor || row.serviceProvider };
            const totals = totalByCurrency(row.costs ?? [], 'amount');
            return totals.length ? totals.map(({ currency, amount }) => ({
                ...reportRow, id: row.id + '-' + currency, cost: amount, currency,
            })) : [reportRow];
        }),
    },
    {
        id: 'transfer', title: 'Asset Transfer History',
        columns: [['assetId', 'Asset ID'], ['reference', 'Reference'], ['previousEmployee', 'Previous Employee'],
            ['newEmployee', 'New Employee'], ['previousDepartment', 'Previous Department'], ['newDepartment', 'New Department'],
            ['previousCostCenter', 'Previous Cost Center'], ['newCostCenter', 'New Cost Center'], ['date', 'Transfer Date'],
            ['status', 'Status'], ['approvalHistory', 'Approval History']],
        rows: transferHistoryRows,
    },
    {
        id: 'disposal', title: 'Asset Disposal Report',
        columns: [['assetId', 'Asset ID'], ['reference', 'Reference'], ['purchaseValue', 'Purchase Cost', 'money'],
            ['accumulated', 'Accumulated Depreciation', 'money'], ['bookValue', 'Net Book Value', 'money'],
            ['confirmedBookValue', 'Finance-Confirmed Book Value at Disposal', 'money'],
            ['saleValue', 'Disposal Value', 'money'], ['date', 'Disposal Date'], ['method', 'Method'],
            ['reason', 'Reason'], ['status', 'Status'], ['approvedBy', 'Approved By']],
        rows: disposalHistoryRows,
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
            ['date', 'Verification Date'], ['condition', 'Physical Condition'], ['verifiedBy', 'Verified By'],
            ['verificationStatus', 'Verification Result'], ['discrepancies', 'Discrepancies']],
        rows: (assets, records) => {
            const findings = reportRecords(records, 'stocktake', assets).map(check => ({
                ...check, sortDate: [check.date, check.verifiedAt, String(check.id ?? '').padStart(20, '0')].join('|'),
            }));
            const latest = mostRecentByAsset(findings, 'sortDate');
            return assets.map(asset => {
                const check = latest.get(asset.id);
                return {
                    ...asset, serialNumber: check?.serialNumber ?? asset.serialNumber,
                    location: check?.location ?? asset.location,
                    observedSerialNumber: check?.observedSerialNumber, observedLocation: check?.observedLocation,
                    date: check?.date, condition: check?.condition, verifiedBy: check?.verifiedBy,
                    verificationStatus: check?.status ?? 'Not verified', discrepancies: check?.discrepancies,
                };
            });
        },
    },
];

export const assetReports = reportDefinitions.map(report => {
    if (!report.columns.some(([, , kind]) => kind === 'money')) return report;
    return {
        ...report,
        columns: [...report.columns, ['currency', 'Currency']],
        rows: (...args) => report.rows(...args).map(row => ({ ...row, currency: assetFinancialCurrency(row) })),
    };
});
