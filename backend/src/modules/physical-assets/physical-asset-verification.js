'use strict';

const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { invalid } = require('./physical-asset.validation.js');

const auditModule = 'physical_assets';
const auditAction = 'asset_physically_verified';
const verifiedStatuses = ['found', 'not_found'];
const dateOnly = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const instant = value => value instanceof Date ? value.toISOString() : new Date(String(value).replace(' ', 'T') + 'Z').toISOString();
const numericId = value => value == null ? null : Number(value);
const sameSerial = (observed, registered) => observed.trim().toUpperCase() === String(registered ?? '').trim().toUpperCase();

function auditSnapshot(snapshot) {
  return typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
}

function scanQuery(db) {
  return db('asset_stocktake_items as i').join('asset_stocktakes as s', 's.id', 'i.stocktake_id')
    .join('physical_assets as a', 'a.id', 'i.asset_id').whereIn('i.verification_status', verifiedStatuses);
}

async function readVerifications(db, { assetId, stocktakeId } = {}) {
  function scope(query) {
    if (assetId != null) query.where('i.asset_id', assetId);
    if (stocktakeId != null) query.where('i.stocktake_id', stocktakeId);
    return query;
  }

  const [items, results] = await Promise.all([
    scope(scanQuery(db))
      .leftJoin('asset_locations as expected', 'expected.id', 'i.expected_location_id')
      .leftJoin('asset_locations as observed', 'observed.id', 'i.found_location_id')
      .leftJoin('users as verifier', 'verifier.id', 'i.verified_by_user_id')
      .leftJoin('employees as employee', 'employee.id', 'verifier.employee_id')
      .leftJoin('audit_logs as event', function joinVerificationAudit() {
        this.on('event.record_id', '=', 'i.asset_id').andOnVal('event.module', '=', auditModule)
          .andOnVal('event.action', '=', auditAction)
          .andOn(db.raw("JSON_UNQUOTE(JSON_EXTRACT(event.new_values, '$.stocktakeItemId')) = CAST(i.id AS CHAR)"));
      })
      .select('i.*', 's.stocktake_code', 's.planned_date', 'a.asset_code', 'a.asset_name', 'a.data_class',
        'expected.location_name as expected_name', 'observed.location_name as observed_name', 'employee.full_name as verified_by_name',
        'event.new_values as snapshot')
      .orderBy('s.planned_date', 'desc').orderBy('i.verified_at', 'desc').orderBy('i.id', 'desc'),
    scope(scanQuery(db)).join('asset_reconciliation_results as r', function joinVerificationResult() {
      this.on('r.stocktake_item_id', '=', 'i.id').andOn('r.stocktake_id', '=', 'i.stocktake_id');
    })
      .select('r.stocktake_item_id', 'r.discrepancy_type', 'r.expected_value', 'r.found_value', 'r.resolution').orderBy('r.id'),
  ]);
  const byItem = Map.groupBy(results, row => String(row.stocktake_item_id));
  return items.map(row => {
    const snapshot = auditSnapshot(row.snapshot);
    const discrepancies = (byItem.get(String(row.id)) ?? []).map(finding => ({
      type: finding.discrepancy_type, expectedValue: finding.expected_value, observedValue: finding.found_value, resolution: finding.resolution,
    }));
    const serialFinding = snapshot?.discrepancies?.find(finding => finding.type === 'serial_mismatch');
    if (serialFinding) discrepancies.unshift(serialFinding);
    const nativeResult = row.verification_status === 'not_found' ? 'missing'
      : discrepancies.some(finding => finding.type === 'location_mismatch') ? 'mismatch'
        : discrepancies.some(finding => finding.type === 'matched') ? 'matched' : 'found';
    return {
      id: String(row.id), stocktakeId: Number(row.stocktake_id), stocktakeCode: row.stocktake_code,
      assetId: Number(row.asset_id), assetCode: row.asset_code, assetName: row.asset_name, isSample: row.data_class === 'sample_test',
      verificationDate: dateOnly(row.planned_date), verifiedAt: instant(row.verified_at),
      verifiedByName: snapshot?.verifiedByName ?? row.verified_by_name,
      registeredSerialNumber: snapshot?.registeredSerialNumber ?? null,
      registeredLocationId: numericId(row.expected_location_id),
      registeredLocationName: snapshot ? snapshot.registeredLocationName : row.expected_name,
      observedSerialNumber: row.scanned_serial_number, observedLocationId: numericId(row.found_location_id),
      observedLocationName: snapshot ? snapshot.observedLocationName : row.observed_name,
      physicalCondition: row.observed_condition, result: snapshot?.result ?? nativeResult,
      findings: row.remarks, discrepancies,
    };
  });
}

const finding = (type, expectedValue, observedValue, resolution = 'pending') => ({ type, expectedValue, observedValue, resolution });

function compareEvidence(input, asset, expectedLocation, observedLocation) {
  if (input.result === 'missing') {
    return [finding('missing', asset.asset_code, null)];
  }

  const comparisons = [];
  if (!sameSerial(input.observedSerialNumber, asset.serial_number)) {
    comparisons.push(finding('serial_mismatch', asset.serial_number, input.observedSerialNumber));
  }
  if (input.observedLocationId !== numericId(asset.location_id)) {
    comparisons.push(finding('location_mismatch', expectedLocation, observedLocation));
  }
  const result = comparisons.length ? 'mismatch' : 'matched';
  if (input.result !== result) {
    throw invalid(result === 'mismatch'
      ? 'The observed serial number or location differs from the register. Select Mismatch.'
      : 'The observed serial number and location match the register. Select Matched.');
  }
  if (result === 'matched') comparisons.push(finding('matched', null, null, 'not_required'));
  if (asset.asset_condition && asset.asset_condition !== input.physicalCondition) {
    comparisons.push(finding('condition_mismatch', asset.asset_condition, input.physicalCondition));
  }
  return comparisons;
}

function stocktakeCode(uuid) {
  return 'PV-' + Buffer.from(uuid.replaceAll('-', ''), 'hex').toString('base64url');
}

async function existingVerification(trx, input, snapshot, actor) {
  const [saved] = await readVerifications(trx, { stocktakeId: snapshot.id });
  if (!saved || ![snapshot.created_by, snapshot.conducted_by_user_id].every(userId => Number(userId) === actor)
      || ['assetId', 'verificationDate', 'observedSerialNumber', 'observedLocationId', 'physicalCondition', 'result', 'findings']
        .some(key => saved[key] !== input[key])) {
    throw new AuthError(409, 'ASSET_VERIFICATION_REQUEST_CONFLICT', 'This verification submission has already been used. Open a new verification.');
  }
  return saved;
}

async function createVerification(trx, input, context) {
  const asset = await trx('physical_assets').where('id', input.assetId).forUpdate()
    .first('id', 'asset_code', 'asset_name', 'serial_number', 'location_id', 'status', 'asset_condition',
      'buh_id', 'division_id', 'department_id', 'category_id', 'data_class');
  if (!asset) throw new AuthError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
  const actor = context.actorUserId;
  const code = stocktakeCode(input.requestKey);
  const prior = await trx('asset_stocktakes').where('stocktake_code', code).first('id', 'created_by', 'conducted_by_user_id');
  if (prior) return existingVerification(trx, input, prior, actor);
  if (asset.status === 'disposed') throw new AuthError(409, 'ASSET_DISPOSED', 'Disposed assets are read-only.');

  const locationIds = [...new Set([numericId(asset.location_id), input.observedLocationId].filter(id => id != null))];
  const locations = await trx('asset_locations').whereIn('id', locationIds).select('id', 'location_name', 'status');
  const expected = locations.find(location => numericId(location.id) === numericId(asset.location_id));
  const observed = locations.find(location => numericId(location.id) === input.observedLocationId);
  if (input.observedLocationId != null && (!observed || (observed.status !== 'active' && observed.id !== expected?.id))) {
    throw invalid('Select an active observed location or the currently registered location.');
  }

  const expectedName = expected?.location_name ?? null;
  const observedName = observed?.location_name ?? null;
  const discrepancies = compareEvidence(input, asset, expectedName, observedName);
  const assignment = await trx('asset_assignments').where('open_asset_id', asset.id).first('employee_id');
  const now = trx.raw('UTC_TIMESTAMP(3)');
  const [stocktakeId] = await trx('asset_stocktakes').insert({
    stocktake_code: code, title: 'Physical verification of ' + asset.asset_code,
    scope_location_id: asset.location_id, scope_buh_id: asset.buh_id, scope_division_id: asset.division_id,
    scope_department_id: asset.department_id, scope_category_id: asset.category_id,
    planned_date: input.verificationDate, started_at: now, completed_at: now,
    status: 'completed', conducted_by_user_id: actor, created_by: actor,
  });
  const [itemId] = await trx('asset_stocktake_items').insert({
    stocktake_id: stocktakeId, asset_id: asset.id, was_expected: true,
    expected_location_id: asset.location_id, expected_employee_id: assignment?.employee_id ?? null, expected_status: asset.status,
    scanned_serial_number: input.observedSerialNumber, found_location_id: input.observedLocationId, observed_condition: input.physicalCondition,
    verification_status: input.result === 'missing' ? 'not_found' : 'found', verified_by_user_id: actor, verified_at: now, remarks: input.findings,
  });
  const stored = discrepancies.filter(entry => entry.type !== 'serial_mismatch');
  if (stored.length) {
    await trx('asset_reconciliation_results').insert(stored.map(entry => ({
      stocktake_id: stocktakeId, stocktake_item_id: itemId, asset_id: asset.id,
      discrepancy_type: entry.type, expected_value: entry.expectedValue, found_value: entry.observedValue, resolution: entry.resolution,
      resolved_by_user_id: entry.resolution === 'not_required' ? actor : null,
      resolved_at: entry.resolution === 'not_required' ? now : null,
    })));
  }
  await writeAuditEvent(trx, {
    actorUserId: actor, ipAddress: context.ipAddress, module: auditModule, action: auditAction, recordId: asset.id, remarks: input.findings,
    newValues: {
      stocktakeId: Number(stocktakeId), stocktakeItemId: String(itemId), stocktakeCode: code, verificationDate: input.verificationDate,
      assetCode: asset.asset_code, data_class: asset.data_class, verifiedByName: context.actorName ?? null,
      registeredSerialNumber: asset.serial_number, registeredLocationId: numericId(asset.location_id), registeredLocationName: expectedName,
      registeredCondition: asset.asset_condition, observedSerialNumber: input.observedSerialNumber, observedLocationId: input.observedLocationId,
      observedLocationName: observedName, physicalCondition: input.physicalCondition, result: input.result, discrepancies,
    },
  });
  const [saved] = await readVerifications(trx, { stocktakeId });
  return saved;
}

module.exports = { createVerification, readVerifications };
