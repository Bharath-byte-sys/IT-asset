'use strict';

// Phase 2 PRD §4.3 / §5.16: read-only physical asset view for Business Unit, Division and Department Heads.
// Every query starts from physical_assets restricted to the caller's grants. Ownership follows the saved
// department -> division -> BUH hierarchy, the same rule the Phase 1 subscription dashboard uses.
// SAMPLE / TEST assets (data_class 'sample_test', or carrying the sample markers) never reach official counts or totals.

const { buhDisplayLabelSql } = require('../organization/buh-display-label.js');
const { sumMoney } = require('../finance/cost-calculation.service.js');
const { withCurrentAssetDepreciation } = require('../physical-assets/asset-depreciation-projection.js');
const { restrictToOrganizationGrants } = require('./business-dashboard-scope.js');

const WARRANTY_WARNING_DAYS = 30;
const SAMPLE_CLASS = 'sample_test';
const SAMPLE_NOTE_PREFIX = '[SAMPLE DATA]';
// Disposed assets have left the organization; they stay in history but not in current inventory.
const EXCLUDED_STATUSES = ['disposed'];

const isoDate = value => {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};
const money = value => value == null ? null : (typeof value === 'string' ? value : Number(value).toFixed(2));
const isSample = row => row.data_class === SAMPLE_CLASS
  || (typeof row.notes === 'string' && row.notes.startsWith(SAMPLE_NOTE_PREFIX) && /^DEMO-/iu.test(String(row.serial_number ?? '')));

function addDays(date, days) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function ownerColumns(db) {
  return {
    division: db.raw('CASE WHEN a.department_id IS NOT NULL THEN d.division_id ELSE a.division_id END'),
    buh: db.raw('CASE WHEN a.department_id IS NOT NULL OR a.division_id IS NOT NULL THEN v.buh_id ELSE a.buh_id END'),
  };
}

// The only entry point for asset rows: joins the current hierarchy and applies grants and validated filters.
function scopedAssets(db, grants, { buhId, divisionId, departmentId } = {}) {
  const owner = ownerColumns(db);
  const query = db('physical_assets as a')
    .leftJoin('departments as d', 'd.id', 'a.department_id')
    .leftJoin('divisions as v', 'v.id', owner.division)
    .leftJoin('buh_master as b', 'b.id', owner.buh)
    .whereNotIn('a.status', EXCLUDED_STATUSES);
  restrictToOrganizationGrants(query, grants, { buh: owner.buh, division: 'v.id', department: 'd.id' });
  if (buhId !== undefined) query.whereRaw('?? = ?', [owner.buh, buhId]);
  if (divisionId !== undefined) query.where('v.id', divisionId);
  if (departmentId !== undefined) query.where('d.id', departmentId);
  return query;
}

async function loadAssetRows(db, grants, filters, { hideEmployeeCodes }) {
  const query = scopedAssets(db, grants, filters)
    .innerJoin('asset_categories as c', 'c.id', 'a.category_id')
    .innerJoin('manufacturers as m', 'm.id', 'a.manufacturer_id')
    .innerJoin('asset_models as md', 'md.id', 'a.model_id')
    .leftJoin('asset_assignments as aa', 'aa.open_asset_id', 'a.id')
    .leftJoin('employees as e', 'e.id', 'aa.employee_id')
    .leftJoin('departments as ed', 'ed.id', 'e.department_id')
    .leftJoin('divisions as ev', 'ev.id', 'ed.division_id')
    .leftJoin('buh_master as eb', 'eb.id', 'ev.buh_id')
    .select(
      'a.id', 'a.asset_code', 'a.asset_name', 'a.serial_number', 'a.status', 'a.asset_condition', 'a.purchase_date',
      'a.currency', 'a.purchase_cost', 'a.data_class', 'a.notes',
      'c.id as category_id', 'c.category_name', 'm.manufacturer_name', 'md.model_name',
      'd.id as department_id', 'd.department_name', 'v.id as division_id', 'v.division_name', 'b.id as buh_id',
      db.raw(buhDisplayLabelSql(db, { buh: 'b', hideEmployeeCodes }) + ' AS buh_name'),
      'aa.id as assignment_id', 'aa.assigned_at', 'aa.condition_at_handover', 'aa.data_class as assignment_data_class',
      'e.id as employee_id', 'e.employee_code', 'e.full_name as employee_name', 'aa.employee_name_snapshot',
      'ed.department_name as employee_department_name', 'ev.division_name as employee_division_name',
      db.raw(buhDisplayLabelSql(db, { buh: 'eb', hideEmployeeCodes }) + ' AS employee_buh_name'),
      db('asset_warranties as w').max('w.end_date').whereRaw('w.asset_id = a.id').where('w.status', 'active').as('warranty_end'),
    )
    .orderBy('a.asset_code').orderBy('a.id');
  return withCurrentAssetDepreciation(db, query);
}

async function loadMaintenanceExpenditure(db, grants, filters, { officialOnly = false } = {}) {
  const assets = scopedAssets(db, grants, filters).select('a.id');
  if (officialOnly) assets.where('a.data_class', '<>', SAMPLE_CLASS)
    .whereRaw("NOT (COALESCE(a.notes, '') LIKE ? AND COALESCE(a.serial_number, '') LIKE ?)", ['[SAMPLE DATA]%', 'DEMO-%']);
  return db('maintenance_costs as mc')
    .whereIn('mc.asset_id', assets)
    .where('mc.recovered_from_warranty', false)
    .select('mc.currency', db.raw("DATE_FORMAT(mc.incurred_on, '%Y-%m') AS month"))
    .sum('mc.amount as amount')
    .groupByRaw("DATE_FORMAT(mc.incurred_on, '%Y-%m'), mc.currency")
    .orderBy('month').orderBy('mc.currency');
}

function moneyTotals(rows) {
  const byCurrency = new Map();
  for (const row of rows) {
    if (row.amount == null) continue;
    if (!byCurrency.has(row.currency)) byCurrency.set(row.currency, []);
    byCurrency.get(row.currency).push(row.amount);
  }
  return [...byCurrency].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amounts]) => ({ currency, amount: sumMoney(amounts) }));
}

function purchaseTotals(assets, complete) {
  const amounts = assets.map(asset => ({ currency: asset.currency, amount: asset.purchaseCost }));
  if (complete && amounts.some(row => row.amount == null || !/^[A-Z]{3}$/u.test(row.currency))) return [];
  return moneyTotals(amounts);
}

function statusCounts(assets) {
  return {
    totalAssets: assets.length,
    assignedAssets: assets.filter(asset => asset.status === 'assigned').length,
    availableAssets: assets.filter(asset => asset.status === 'available').length,
    // PRD 5.16 "Assets Under Repair": both repair and maintenance take the asset out of service.
    underRepairAssets: assets.filter(asset => ['under_repair', 'under_maintenance'].includes(asset.status)).length,
  };
}

// Net book value exists only when every asset in the set has a posted, unreversed depreciation entry.
function netBookValue(assets) {
  const valued = assets.filter(asset => asset.netBookValue != null && /^[A-Z]{3}$/u.test(asset.currency));
  if (!assets.length || valued.length !== assets.length) {
    return { status: 'not_available', amounts: [], assetsWithDepreciation: valued.length, assetsInScope: assets.length };
  }
  return {
    status: 'available',
    amounts: moneyTotals(valued.map(asset => ({ currency: asset.currency, amount: asset.netBookValue }))),
    assetsWithDepreciation: valued.length,
    assetsInScope: assets.length,
  };
}

function countBy(assets, key, name) {
  const groups = new Map();
  for (const asset of assets) {
    const id = asset[key];
    const group = groups.get(id) ?? { id, name: id == null ? null : asset[name], count: 0 };
    group.count += 1;
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')));
}

function monthly(assets, month, value) {
  const groups = new Map();
  for (const asset of assets) {
    const key = month(asset);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), asset]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).flatMap(([key, rows]) => value(key, rows));
}

function inventory(assets, levels, completePurchases) {
  const groups = new Map();
  for (const asset of assets) {
    const key = [...levels.map(level => asset[level.id]), asset.categoryId].join('|');
    if (!groups.has(key)) groups.set(key, { asset, rows: [] });
    groups.get(key).rows.push(asset);
  }
  return [...groups.values()].map(({ asset, rows }) => ({
    ...Object.fromEntries(levels.flatMap(level => [[level.id, asset[level.id]], [level.name, asset[level.name]]])),
    categoryName: asset.categoryName,
    ...statusCounts(rows),
    purchaseValue: purchaseTotals(rows, completePurchases),
    netBookValue: netBookValue(rows),
  })).sort((a, b) => levels.map(level => String(a[level.name] ?? '').localeCompare(String(b[level.name] ?? '')))
    .find(order => order !== 0) ?? a.categoryName.localeCompare(b.categoryName));
}

function toAsset(row, { hideEmployeeCodes }) {
  const sample = isSample(row);
  return {
    id: Number(row.id), assetCode: row.asset_code, assetName: row.asset_name, serialNumber: row.serial_number,
    status: row.status, condition: row.asset_condition, purchaseDate: isoDate(row.purchase_date),
    currency: row.currency, purchaseCost: money(row.purchase_cost), isSample: sample,
    categoryId: Number(row.category_id), categoryName: row.category_name, manufacturerName: row.manufacturer_name,
    modelName: row.model_name,
    departmentId: row.department_id == null ? null : Number(row.department_id), departmentName: row.department_name ?? null,
    divisionId: row.division_id == null ? null : Number(row.division_id), divisionName: row.division_name ?? null,
    buhId: row.buh_id == null ? null : Number(row.buh_id), buhName: row.buh_name ?? null,
    warrantyEndDate: isoDate(row.warranty_end),
    netBookValue: row.net_book_value ?? null, accumulatedDepreciation: row.accumulated_depreciation ?? null,
    assignment: row.assignment_id == null ? null : {
      employeeId: row.employee_id == null ? null : Number(row.employee_id),
      employeeCode: hideEmployeeCodes ? null : row.employee_code ?? null,
      employeeName: row.employee_name ?? row.employee_name_snapshot ?? null,
      departmentName: row.employee_department_name ?? null,
      divisionName: row.employee_division_name ?? null,
      buhName: row.employee_buh_name ?? null,
      assignedDate: isoDate(row.assigned_at),
      condition: row.condition_at_handover,
      isTest: sample || row.assignment_data_class === SAMPLE_CLASS,
    },
  };
}

async function loadBusinessPhysicalAssets(db, grants, filters = {}, { hideEmployeeCodes = false } = {}) {
  const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
  const warningEnd = addDays(today, WARRANTY_WARNING_DAYS);
  const [rows, maintenanceRows, officialMaintenanceRows] = await Promise.all([
    loadAssetRows(db, grants, filters, { hideEmployeeCodes }),
    loadMaintenanceExpenditure(db, grants, filters),
    loadMaintenanceExpenditure(db, grants, filters, { officialOnly: true }),
  ]);
  const assets = rows.map(row => toAsset(row, { hideEmployeeCodes }));
  const official = assets.filter(asset => !asset.isSample);
  const sample = assets.filter(asset => asset.isSample).map(asset => ({ ...asset, netBookValue: null, accumulatedDepreciation: null }));
  const warrantyState = asset => {
    if (!asset.warrantyEndDate) return 'not_recorded';
    if (asset.warrantyEndDate < today) return 'expired';
    return asset.warrantyEndDate <= warningEnd ? 'expiring' : 'active';
  };
  // Warranty expiry trend covers the current month and the next 11.
  const trendEnd = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + 11, 1));
  const lastTrendMonth = trendEnd.toISOString().slice(0, 7);
  const levels = {
    department: [{ id: 'departmentId', name: 'departmentName' }, { id: 'divisionId', name: 'divisionName' }, { id: 'buhId', name: 'buhName' }],
    division: [{ id: 'divisionId', name: 'divisionName' }, { id: 'buhId', name: 'buhName' }],
    buh: [{ id: 'buhId', name: 'buhName' }],
  };
  const withWarranty = asset => ({ ...asset, warrantyStatus: warrantyState(asset) });
  // The operational summary covers the authorized inventory. Accounting-facing figures remain scoped by data class.
  const summarize = (group, maintenance, completePurchases = false) => ({
    kpis: {
      ...statusCounts(group),
      warrantyExpiringSoon: group.filter(asset => warrantyState(asset) === 'expiring').length,
      warrantyNotRecorded: group.filter(asset => warrantyState(asset) === 'not_recorded').length,
      procurementCost: purchaseTotals(group, completePurchases),
      netBookValue: netBookValue(group),
    },
    charts: {
      categories: countBy(group, 'categoryId', 'categoryName'),
      departments: countBy(group, 'departmentId', 'departmentName'),
      divisions: countBy(group, 'divisionId', 'divisionName'),
      monthlyProcurement: monthly(group, asset => asset.purchaseDate?.slice(0, 7), (month, group) =>
        purchaseTotals(group, completePurchases).map(total => ({ month, ...total }))),
      acquisitionTrend: monthly(group, asset => asset.purchaseDate?.slice(0, 7), (month, group) => [{ month, count: group.length }]),
      warrantyExpiryTrend: monthly(group, asset => {
        const month = asset.warrantyEndDate?.slice(0, 7);
        return month && month >= today.slice(0, 7) && month <= lastTrendMonth ? month : null;
      }, (month, group) => [{ month, count: group.length }]),
      maintenanceExpenditure: maintenance.map(row => ({ month: row.month, currency: row.currency, amount: money(row.amount) })),
    },
    reports: {
      employeeAllocation: group.filter(asset => asset.assignment)
        .map(({ assignment, assetCode, modelName, manufacturerName, serialNumber, categoryName }) => ({
          ...assignment, assetCode, modelName, manufacturerName, serialNumber, categoryName,
        }))
        .sort((a, b) => String(a.employeeName ?? '').localeCompare(String(b.employeeName ?? '')) || a.assetCode.localeCompare(b.assetCode)),
      departmentInventory: inventory(group, levels.department, completePurchases),
      divisionInventory: inventory(group, levels.division, completePurchases),
      buhInventory: inventory(group, levels.buh, completePurchases),
      procurement: group.filter(asset => asset.purchaseDate)
        .map(({ assetCode, assetName, categoryName, manufacturerName, modelName, purchaseDate, currency, purchaseCost,
          departmentName, divisionName }) => ({
          assetCode, assetName, categoryName, manufacturerName, modelName, purchaseDate, currency, purchaseCost,
          departmentName, divisionName,
        }))
        .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate) || a.assetCode.localeCompare(b.assetCode)),
      assets: group.map(withWarranty),
    },
  });

  return {
    status: official.length ? 'ready' : 'empty',
    asOf: today,
    warrantyWarningDays: WARRANTY_WARNING_DAYS,
    operational: summarize(assets, maintenanceRows, true),
    official: summarize(official, officialMaintenanceRows),
    // Fictional hardware is listed apart and never summed into official figures.
    sample: {
      label: 'SAMPLE / TEST',
      counts: statusCounts(sample),
      assets: sample.map(withWarranty),
      // Illustrative figures for the same cards and charts; maintenance spend is official-only.
      summary: summarize(sample, []),
    },
  };
}

module.exports = { loadBusinessPhysicalAssets, WARRANTY_WARNING_DAYS };
