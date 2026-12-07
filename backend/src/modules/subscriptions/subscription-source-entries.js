'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { eligibleDepartment, eligibleDivision } = require('../organization/organization-eligibility.js');

const sourceEntryFields = {
  sourceService: 'Domain',
  identifier: 'Domain ID',
  billingCycle: 'Renewal',
  threeYear: '3year',
  twoYear: '2year',
  yearlyInrAmount: 'Yearly INR Amount',
  monthlyInrAmount: 'Monthly INR Amount',
  yearlyUsdAmount: 'Yearly USD Amount',
  monthlyUsdAmount: 'Monthly usd',
  division: 'Division',
  department: 'Department',
  sourceHead: 'Dep-Heads',
  financeTerms: 'Finance Terms',
};
const amountFields = ['monthlyInrAmount', 'monthlyUsdAmount'];
const organizationFields = ['buhId', 'divisionId', 'departmentId', 'division', 'department'];
const patchFields = ['sourceKey', 'email', 'divisionId', 'departmentId', ...amountFields];
const searchableCorrectionFields = ['email', ...amountFields, 'division', 'department'];
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/iu;
const decimalPattern = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/u;
const editableStatuses = new Set(['draft', 'active']);
const invalid = message => new AuthError(400, 'INVALID_SUBSCRIPTION_SOURCE_ENTRY', message);
const object = value => value != null && typeof value === 'object' && !Array.isArray(value);
const validId = value => Number.isSafeInteger(value) && value >= 1 && value <= 4294967295;
const validKey = value => typeof value === 'string' && /^[a-z0-9_-]{1,100}$/iu.test(value);
function isEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || /[\u0000-\u001f\u007f]/u.test(value)) return false;
  const email = value.trim();
  if (!emailPattern.test(email)) return false;
  const [local, domain] = email.split('@');
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..')
    && domain.split('.').every(label => label.length <= 63);
}

function sourcesOf(provenance) {
  if (!Array.isArray(provenance?.workbookSources)) return [];
  return provenance.workbookSources.filter(source =>
    typeof source?.sourceKey === 'string' && source.sourceKey && source.values);
}

function correctableGroup(provenance, sources) {
  return provenance?.recordType === 'service_review' && sources.length > 1
    && sources.length === provenance.workbookSources.length && sources.every(source => validKey(source.sourceKey) && object(source.values))
    && new Set(sources.map(source => source.sourceKey)).size === sources.length;
}

function canCorrectSourceEntries(provenance, status) {
  return editableStatuses.has(status) && correctableGroup(provenance, sourcesOf(provenance));
}

function correctionsOf(provenance) {
  const corrections = Array.isArray(provenance?.sourceEntryCorrections) ? provenance.sourceEntryCorrections : [];
  return new Map(corrections.filter(correction => validKey(correction?.sourceKey))
    .map(correction => [correction.sourceKey, correction]));
}

function readSourceEntries(provenance) {
  const sources = sourcesOf(provenance);
  const grouped = correctableGroup(provenance, sources);
  const corrections = grouped ? correctionsOf(provenance) : new Map();
  return sources.map(source => {
    const fields = Object.fromEntries(Object.entries(sourceEntryFields).map(([field, label]) => {
      const value = source.values[label];
      return [field, typeof value === 'string' || Number.isFinite(value) ? value : null];
    }));
    const canCorrectEmail = isEmail(fields.identifier);
    const correction = corrections.get(source.sourceKey);
    if (correction) {
      for (const field of [...amountFields, ...organizationFields]) {
        if (Object.hasOwn(correction, field)) fields[field] = correction[field];
      }
      if (canCorrectEmail && Object.hasOwn(correction, 'email')) fields.identifier = correction.email;
    }
    return { sourceKey: source.sourceKey, ...fields, ...(grouped && { canCorrectEmail }),
      ...(correction && { corrected: true }) };
  });
}

function readSourceEntryPatch(value) {
  if (!object(value) || Object.keys(value).some(key => !['entries', 'revision'].includes(key))
    || typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(value.revision)
    || !Array.isArray(value.entries) || value.entries.length < 1 || value.entries.length > 100) {
    throw invalid('Reload the subscription and provide 1 to 100 source entry corrections.');
  }
  const keys = new Set();
  const entries = value.entries.map(entry => {
    if (!object(entry) || !validKey(entry.sourceKey) || Object.keys(entry).length < 2
      || Object.keys(entry).some(key => !patchFields.includes(key))) {
      throw invalid('Submit only supported corrections for an existing source entry.');
    }
    if (keys.has(entry.sourceKey)) throw invalid('A source entry can appear only once in a save.');
    keys.add(entry.sourceKey);
    const result = { sourceKey: entry.sourceKey };
    if (Object.hasOwn(entry, 'email')) {
      if (!isEmail(entry.email)) throw invalid('Enter a valid source email address.');
      result.email = entry.email.trim();
    }
    if (Object.hasOwn(entry, 'divisionId') || Object.hasOwn(entry, 'departmentId')) {
      if (!validId(entry.divisionId) || (entry.departmentId != null && !validId(entry.departmentId))) {
        throw invalid('Select a valid division and, if applicable, a department within it.');
      }
      result.divisionId = entry.divisionId;
      result.departmentId = entry.departmentId ?? null;
    }
    for (const field of amountFields) {
      if (!Object.hasOwn(entry, field)) continue;
      const amount = entry[field];
      if (amount !== null && (typeof amount !== 'string' || !decimalPattern.test(amount))) {
        throw invalid('Enter nonnegative source amounts with at most two decimal places.');
      }
      if (amount === null) result[field] = null;
      else {
        const [whole, fraction = ''] = amount.split('.');
        result[field] = whole + '.' + fraction.padEnd(2, '0');
      }
    }
    return result;
  });
  return { revision: value.revision, entries };
}

async function loadOrganization(db, divisionId, departmentId) {
  const invalidMapping = () => invalid('Select an active division and an active department that belongs to it.');
  if (departmentId != null) {
    const department = await db('departments as d').modify(eligibleDepartment, 'd')
      .where({ 'd.id': departmentId, 'd.division_id': divisionId }).first('d.department_name as department',
        'eligible_division.division_name as division', 'eligible_division.buh_id as buhId').forShare();
    if (!department) throw invalidMapping();
    return { ...department, divisionId, departmentId };
  }
  const division = await db('divisions as d').modify(eligibleDivision, 'd')
    .where('d.id', divisionId).first('d.division_name as division', 'd.buh_id as buhId').forShare();
  if (!division) throw invalidMapping();
  return { ...division, divisionId, departmentId: null, department: null };
}

function sameAmount(current, updated) {
  if (current === updated) return true;
  return updated !== null && decimalPattern.test(String(current)) && Number(current) === Number(updated);
}

function auditEntry(sourceKey, values) {
  return { sourceKey, ...values, ...(Object.hasOwn(values, 'email') && values.email != null && { email: '[REDACTED]' }) };
}

async function correctSourceEntries(db, provenance, entries) {
  const current = new Map(readSourceEntries(provenance).map(row => [row.sourceKey, row]));
  const corrections = correctionsOf(provenance);
  const previousValues = [];
  const newValues = [];
  const organizations = new Map();
  for (const entry of entries) {
    const row = current.get(entry.sourceKey);
    if (!row) throw invalid('The selected source entry does not belong to this subscription.');
    const change = {};
    for (const field of amountFields) {
      if (Object.hasOwn(entry, field) && !sameAmount(row[field], entry[field])) change[field] = entry[field];
    }
    if (Object.hasOwn(entry, 'email')) {
      if (!row.canCorrectEmail) throw invalid('Only source identifiers imported as email addresses can be corrected.');
      if (entry.email !== row.identifier) change.email = entry.email;
    }
    if (entry.divisionId != null) {
      const key = entry.divisionId + '/' + entry.departmentId;
      if (!organizations.has(key)) organizations.set(key, await loadOrganization(db, entry.divisionId, entry.departmentId));
      const organization = organizations.get(key);
      if (organizationFields.some(field => (row[field] ?? null) !== organization[field])) Object.assign(change, organization);
    }
    if (!Object.keys(change).length) continue;
    const before = Object.fromEntries(Object.keys(change).map(field =>
      [field, (field === 'email' ? row.identifier : row[field]) ?? null]));
    previousValues.push(auditEntry(entry.sourceKey, before));
    newValues.push(auditEntry(entry.sourceKey, change));
    corrections.set(entry.sourceKey, { ...corrections.get(entry.sourceKey), sourceKey: entry.sourceKey, ...change });
  }

  const next = { ...provenance, sourceEntryCorrections: [...corrections.values()] };
  if (entries.some(entry => Object.hasOwn(entry, 'email'))) {
    const emails = readSourceEntries(next).filter(row => row.canCorrectEmail).map(row => row.identifier.trim().toLowerCase());
    if (new Set(emails).size !== emails.length) {
      throw new AuthError(409, 'SUBSCRIPTION_DUPLICATE_SOURCE_EMAIL', 'Source email addresses must be unique within this subscription.');
    }
  }
  return { provenance: next, previousValues, newValues };
}

module.exports = { canCorrectSourceEntries, correctSourceEntries, readSourceEntries, readSourceEntryPatch,
  searchableCorrectionFields, sourceEntryFields };
