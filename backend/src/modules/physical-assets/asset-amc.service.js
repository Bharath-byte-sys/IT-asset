'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { fields, invalid, pathId } = require('./physical-asset.validation.js');

const contractsTable = 'asset_amc_contracts';
const linksTable = 'asset_amc_contract_assets';
const frequencies = ['monthly', 'quarterly', 'half_yearly', 'yearly', 'on_call'];
const renewalWithinDays = 30;
const readOnly = () => new AuthError(409, 'AMC_CONTRACT_READ_ONLY', 'This AMC contract has ended and cannot be edited.');
const notFound = () => new AuthError(404, 'AMC_CONTRACT_NOT_FOUND', 'The AMC contract could not be found.');

function requiredDate(value, label) {
  const date = fields.date(value, label, { required: true });
  if (date < '1000-01-01') throw invalid('Enter ' + label + ' in year 1000 or later.');
  return date;
}

function readContract(input) {
  const body = fields.body(input, ['vendorId', 'contractReference', 'startDate', 'endDate',
    'renewalDate', 'contractValue', 'currency', 'coverageDetails', 'serviceFrequency', 'assetIds']);
  const start = requiredDate(body.startDate, 'contract start date');
  const end = requiredDate(body.endDate, 'contract end date');
  const renewal = requiredDate(body.renewalDate, 'renewal date');
  if (end < start) throw invalid('The end date cannot precede the contract start date.');
  if (renewal < start) throw invalid('The renewal date cannot precede the contract start date.');

  const amount = fields.money(body.contractValue, 'the contract value');
  if (amount == null) throw invalid('Enter the contract value.');
  if (typeof body.contractValue === 'number' && Math.abs(body.contractValue) >= Number.MAX_SAFE_INTEGER / 100) {
    throw invalid('Send large contract values as decimal text.');
  }
  const currency = fields.text(body.currency, 'a three-letter currency', { max: 3, required: true, pattern: /^[A-Za-z]{3}$/u });
  const details = fields.longText(body.coverageDetails, 'Coverage details', 2000);
  if (!details) throw invalid('Enter the coverage details.');
  const selectedAssets = body.assetIds ?? [];
  if (!Array.isArray(selectedAssets)) throw invalid('Send covered assets as a list.');
  const assetIds = selectedAssets.map(id => fields.id(id, 'covered asset', { required: true }));
  if (new Set(assetIds).size !== assetIds.length) throw invalid('Select each covered asset once.');
  return {
    fields: {
      vendor_id: fields.id(body.vendorId, 'AMC vendor', { required: true }),
      contract_reference: fields.text(body.contractReference, 'the contract reference', { max: 100, required: true }),
      start_date: start, end_date: end, renewal_date: renewal, contract_value: amount, currency: currency.toUpperCase(),
      coverage_details: details, service_frequency: fields.choice(body.serviceFrequency, 'service frequency', frequencies),
    },
    assetIds,
  };
}

function readStatus(input) {
  const body = fields.body(input, ['status', 'reason']);
  const status = fields.choice(body.status, 'contract status', ['active', 'terminated']);
  const reason = fields.text(body.reason, 'a status change reason', { max: 255 });
  if (status === 'terminated' && !reason) throw invalid('Enter the reason for terminating the AMC contract.');
  return { status, reason };
}

function dateOnly(value) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

async function reportDates(db) {
  const [[row]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
    "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL ? DAY), '%Y-%m-%d') AS renewalCutoff", [renewalWithinDays]);
  return row;
}

function coverageStatus(row, today) {
  if (row.status !== 'active') return row.status;
  if (dateOnly(row.end_date) < today) return 'expired';
  if (dateOnly(row.start_date) > today) return 'scheduled';
  return 'active';
}

function allowsEditing(coverage) {
  return ['draft', 'scheduled', 'active'].includes(coverage);
}

function nextStatuses(row, coverage, today) {
  if (coverage === 'draft') return dateOnly(row.end_date) < today ? ['terminated'] : ['active', 'terminated'];
  return ['scheduled', 'active'].includes(coverage) ? ['terminated'] : [];
}

function contractView(row, links, { today, renewalCutoff }) {
  const coverage = coverageStatus(row, today);
  const renewalDate = dateOnly(row.renewal_date);
  const assets = links.map(link => ({
    id: Number(link.asset_id), assetCode: link.asset_code, assetName: link.asset_name,
    coveredFrom: dateOnly(link.covered_from), coveredTo: dateOnly(link.covered_to),
    allocatedValue: link.allocated_value == null ? null : String(link.allocated_value),
  }));
  return {
    id: Number(row.id), vendorId: Number(row.vendor_id), vendorName: row.vendor_name,
    contractReference: row.contract_reference, startDate: dateOnly(row.start_date), endDate: dateOnly(row.end_date), renewalDate,
    contractValue: String(row.contract_value), currency: row.currency, coverageDetails: row.coverage_details,
    serviceFrequency: row.service_frequency, status: row.status, coverageStatus: coverage,
    renewalDue: ['active', 'expired'].includes(row.status) && renewalDate != null && renewalDate <= renewalCutoff,
    editable: allowsEditing(coverage), allowedStatuses: nextStatuses(row, coverage, today),
    assetIds: assets.map(asset => asset.id), assets,
  };
}

function contractRows(db) {
  return db(contractsTable + ' as c').join('vendors as v', 'v.id', 'c.vendor_id').select('c.*', 'v.vendor_name');
}

function linkedRows(db, ids) {
  return db(linksTable + ' as l').join('physical_assets as a', 'a.id', 'l.asset_id')
    .whereIn('l.amc_contract_id', ids)
    .select('l.*', 'a.asset_code', 'a.asset_name').orderBy('a.asset_code').orderBy('a.id');
}

async function viewOne(db, id, dates) {
  const row = await contractRows(db).where('c.id', id).first();
  if (!row) throw notFound();
  return contractView(row, await linkedRows(db, [id]), dates);
}

async function list(db, report) {
  const dates = await reportDates(db);
  const query = contractRows(db).orderBy('c.end_date').orderBy('c.id');
  if (report === 'active') {
    query.where('c.status', 'active').where('c.start_date', '<=', dates.today).where('c.end_date', '>=', dates.today);
  } else if (report === 'renewals-due') {
    query.whereIn('c.status', ['active', 'expired']).where('c.renewal_date', '<=', dates.renewalCutoff)
      .clearOrder().orderBy('c.renewal_date').orderBy('c.id');
  }
  const rows = await query;
  const linked = rows.length ? await linkedRows(db, rows.map(row => row.id)) : [];
  const byContract = Map.groupBy(linked, link => String(link.amc_contract_id));
  return {
    items: rows.map(row => contractView(row, byContract.get(String(row.id)) ?? [], dates)),
    asOf: dates.today, renewalWithinDays,
  };
}

async function validVendor(db, vendorId) {
  const row = await db('vendors').where('id', vendorId).first('status').forShare();
  if (!row || row.status?.toLowerCase() !== 'active') throw invalid('Select an active AMC vendor.');
}

async function validateAssets(db, assetIds, currentIds = []) {
  if (!assetIds.length) return;
  const rows = await db('physical_assets').whereIn('id', assetIds).orderBy('id').select('id', 'status').forShare();
  const existing = new Set(currentIds);
  if (rows.length !== assetIds.length || rows.some(row => row.status === 'disposed' && !existing.has(Number(row.id)))) {
    throw invalid('Choose registered assets that have not been disposed.');
  }
}

function byId(db, id) {
  return db(contractsTable).where('id', id);
}

async function lockContract(db, id) {
  const row = await byId(db, id).first().forUpdate();
  if (!row) throw notFound();
  return row;
}

async function writeLinks(db, id, data, previous) {
  const linked = db(linksTable).where('amc_contract_id', id);
  const rows = previous ? await linked.clone().select('*').forUpdate() : [];
  const current = new Map(rows.map(row => [Number(row.asset_id), row]));
  const requested = new Set(data.assetIds);
  await validateAssets(db, data.assetIds, [...current.keys()]);

  const removed = [...current.keys()].filter(assetId => !requested.has(assetId));
  if (removed.some(assetId => current.get(assetId).allocated_value != null)) {
    throw new AuthError(409, 'AMC_ALLOCATED_LINK', 'An asset with allocated contract value cannot be unlinked.');
  }
  if (removed.length) await linked.clone().whereIn('asset_id', removed).delete();

  const additions = [];
  for (const assetId of data.assetIds) {
    const existing = current.get(assetId);
    const start = data.fields.start_date;
    const end = data.fields.end_date;
    if (!existing) {
      additions.push({ amc_contract_id: id, asset_id: assetId, covered_from: start, covered_to: end });
      continue;
    }
    const originalStart = dateOnly(existing.covered_from);
    const originalEnd = dateOnly(existing.covered_to);
    const followsContract = originalStart === dateOnly(previous.start_date) && originalEnd === dateOnly(previous.end_date);
    if (followsContract && (start !== originalStart || end !== originalEnd)) {
      await linked.clone().where('asset_id', assetId).update({ covered_from: start, covered_to: end });
    } else if (!followsContract && (originalStart < start || originalEnd > end)) {
      throw new AuthError(409, 'AMC_COVERAGE_OUTSIDE_CONTRACT', 'The amended contract dates must include the existing asset coverage dates.');
    }
  }
  if (additions.length) await db(linksTable).insert(additions);
}

async function audit(db, id, action, context, previousValues, newValues, remarks) {
  await writeAuditEvent(db, {
    module: 'physical_assets', action, recordId: id, actorUserId: context.actorUserId, ipAddress: context.ipAddress,
    previousValues, newValues, remarks,
  });
}

async function create(db, data, context) {
  await validVendor(db, data.fields.vendor_id);
  const [id] = await db(contractsTable).insert({ ...data.fields, status: 'draft', created_by: context.actorUserId });
  await writeLinks(db, id, data);
  const item = await viewOne(db, id, await reportDates(db));
  await audit(db, id, 'amc_contract_created', context, null, item);
  return item;
}

async function update(db, id, data, context) {
  const row = await lockContract(db, id);
  const dates = await reportDates(db);
  const old = await viewOne(db, id, dates);
  if (!old.editable) throw readOnly();
  if (row.status === 'active' && (!data.assetIds.length || data.fields.end_date < dates.today)) {
    throw invalid('An active AMC contract needs covered assets and an end date of today or later.');
  }
  if (Number(row.vendor_id) !== data.fields.vendor_id) await validVendor(db, data.fields.vendor_id);
  await writeLinks(db, id, data, row);
  await byId(db, id).update(data.fields);
  const item = await viewOne(db, id, dates);
  if (JSON.stringify(old) !== JSON.stringify(item)) await audit(db, id, 'amc_contract_updated', context, old, item);
  return item;
}

async function setStatus(db, id, input, context) {
  await lockContract(db, id);
  const dates = await reportDates(db);
  const old = await viewOne(db, id, dates);
  if (old.status === input.status) return old;
  if (!old.allowedStatuses.includes(input.status)) {
    throw new AuthError(409, 'INVALID_AMC_TRANSITION', 'This AMC contract cannot move to the selected status.');
  }
  if (input.status === 'active') {
    if (!old.assetIds.length || !old.coverageDetails?.trim() || !old.renewalDate) {
      throw invalid('Complete the renewal date, coverage details and covered assets before activating the AMC contract.');
    }
    await validVendor(db, old.vendorId);
    await validateAssets(db, old.assetIds);
  }
  await byId(db, id).update({ status: input.status });
  const item = await viewOne(db, id, dates);
  await audit(db, id, 'amc_contract_status_changed', context, { status: old.status }, { status: item.status }, input.reason);
  return item;
}

function createAssetAmcService(database = getDatabase) {
  const read = work => database().transaction(work, { readOnly: true });
  async function write(work) {
    try {
      return await database().transaction(work, { isolationLevel: 'read committed' });
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        throw new AuthError(409, 'AMC_DUPLICATE_REFERENCE', 'This vendor already has an AMC contract with that reference.');
      }
      if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_NO_REFERENCED_ROW_2'].includes(error.code)) {
        throw new AuthError(409, 'AMC_CONTRACT_CHANGED', 'The AMC contract or its relationships changed. Refresh and try again.');
      }
      throw error;
    }
  }
  return {
    list: (query = {}) => {
      const { report } = fields.body(query, ['report']);
      const selected = fields.choice(report, 'an AMC report', ['active', 'renewals-due'], { required: false });
      return read(db => list(db, selected));
    },
    get: rawId => read(async db => viewOne(db, pathId(rawId, 'AMC contract'), await reportDates(db))),
    create: (body, context) => write(db => create(db, readContract(body), context)),
    update: (rawId, body, context) => write(db => update(db, pathId(rawId, 'AMC contract'), readContract(body), context)),
    setStatus: (rawId, body, context) => write(db => setStatus(db, pathId(rawId, 'AMC contract'), readStatus(body), context)),
  };
}

module.exports = { createAssetAmcService };
