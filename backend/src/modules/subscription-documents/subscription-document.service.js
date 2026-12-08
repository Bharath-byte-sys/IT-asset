'use strict';
const { officialOnly, SAMPLE } = require('../finance/financial-data-class.js');

const { createHash, randomUUID } = require('node:crypto');
const { mkdir, lstat, open, realpath, unlink } = require('node:fs/promises');
const { homedir } = require('node:os');
const path = require('node:path');
const { getDatabase } = require('../../config/database.js');
const { loadEnvironment } = require('../../config/env.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { MIME_TYPES, MAX_BYTES, readOriginalFilename, validateDocument } = require('./document-content.js');

const documentTypes = ['contract', 'invoice', 'price_revision', 'financial_adjustment', 'renewal'];
const targetColumns = {
  contract: 'subscription_term_id',
  invoice: 'invoice_id',
  price_revision: 'financial_history_id',
  financial_adjustment: 'financial_history_id',
  renewal: 'renewal_id',
};
const unavailableSchemaCodes = new Set(['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']);
const keyFormat = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const applicationDirectory = path.resolve(__dirname, '../../../..');

function isPrivateDirectory(directory) {
  if (!path.isAbsolute(directory)) return false;
  const appRelation = path.relative(applicationDirectory, directory);
  return appRelation === '..' || appRelation.startsWith('..' + path.sep) || path.isAbsolute(appRelation);
}

function readDocumentSettings(environment = loadEnvironment()) {
  const storageDirectory = environment.SUBSCRIPTION_DOCUMENT_STORAGE?.trim()
    || path.join(homedir(), '.assetcentral', 'private-subscription-documents');
  const maxBytes = Number(environment.SUBSCRIPTION_DOCUMENT_MAX_BYTES ?? 10 * 1024 * 1024);
  if (!isPrivateDirectory(storageDirectory)) {
    throw new Error('SUBSCRIPTION_DOCUMENT_STORAGE must be an absolute private directory outside the application folder.');
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) {
    throw new Error('SUBSCRIPTION_DOCUMENT_MAX_BYTES must be an integer between 1 and 26214400.');
  }
  return { storageDirectory, maxBytes };
}

function invalidTarget(message) {
  return new AuthError(400, 'INVALID_DOCUMENT_TARGET', message);
}

function missingTarget() {
  return new AuthError(404, 'DOCUMENT_TARGET_NOT_FOUND', 'The selected record does not belong to this subscription.');
}

function unavailableFile() {
  return new AuthError(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Document storage is unavailable.');
}

function publicReadFailure(error) {
  if (unavailableSchemaCodes.has(error?.code)) {
    return new AuthError(503, 'SUBSCRIPTION_DOCUMENTS_UNAVAILABLE', 'Subscription documents are unavailable.');
  }
  return error;
}

function readDocumentId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/u.test(value) || BigInt(value) > 18446744073709551615n) {
    throw new AuthError(400, 'INVALID_DOCUMENT_ID', 'Select a valid document ID.');
  }
  return value;
}

function readTargetQuery(query, { create = false } = {}) {
  if (Object.keys(query).some(key => key !== 'documentType' && key !== 'relatedRecordId')) {
    throw invalidTarget('Choose a document type and its related record.');
  }
  const { documentType, relatedRecordId } = query;
  if (documentType === undefined && !create && relatedRecordId === undefined) return {};
  if (!documentTypes.includes(documentType)) throw invalidTarget('Choose a supported document type.');
  if (relatedRecordId === undefined && (!create || documentType === 'contract')) return { documentType };
  if (typeof relatedRecordId !== 'string' || !/^[1-9]\d{0,9}$/u.test(relatedRecordId) || Number(relatedRecordId) > 4294967295) {
    throw invalidTarget('Select the related record for this document.');
  }
  return { documentType, relatedRecordId: Number(relatedRecordId) };
}

function dateLabel(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value == null ? '' : String(value).slice(0, 10);
}

function publicDocument(row) {
  const relatedRecordId = row[targetColumns[row.document_type]];
  return {
    id: String(row.id), subscriptionId: Number(row.subscription_id), documentType: row.document_type,
    relatedRecordId: relatedRecordId == null ? null : Number(relatedRecordId),
    originalFilename: row.original_filename, mimeType: row.mime_type, fileSize: row.file_size_bytes,
    sha256: row.sha256, uploadedBy: Number(row.uploaded_by), uploadedByName: row.uploaded_by_name ?? null,
    uploadedAt: row.uploaded_at instanceof Date ? row.uploaded_at.toISOString()
      : String(row.uploaded_at).replace(' ', 'T').replace(/Z?$/u, 'Z'),
    // SAMPLE documents are fictional records, shown labelled and never linked to official records.
    isSample: row.data_class === SAMPLE,
  };
}

function documents(db) {
  return db('subscription_documents as d').join('users as u', 'u.id', 'd.uploaded_by')
    .join('employees as e', 'e.id', 'u.employee_id').select('d.*', 'e.full_name as uploaded_by_name');
}

async function getSubscription(db, id, lock = false) {
  const lookup = db('subscriptions').where({ id }).first('status');
  const subscription = await (lock ? lookup.forUpdate() : lookup);
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  return subscription;
}

async function getDocument(db, subscriptionId, documentId) {
  const row = await documents(db).where({ 'd.subscription_id': subscriptionId, 'd.id': documentId }).first();
  if (!row) throw new AuthError(404, 'SUBSCRIPTION_DOCUMENT_NOT_FOUND', 'The subscription document could not be found.');
  return row;
}

function terms(db, subscriptionId) {
  return officialOnly(db('subscription_terms as t'), 't').where('t.subscription_id', subscriptionId);
}

function invoices(db, subscriptionId) {
  return officialOnly(db('subscription_invoices as i'), 'i').where('i.subscription_id', subscriptionId);
}

function periods(db, subscriptionId) {
  return officialOnly(terms(db, subscriptionId).join('subscription_financial_history as f', 'f.subscription_term_id', 't.id'), 'f');
}

function renewals(db, subscriptionId) {
  return terms(db, subscriptionId).join('subscription_renewals as r', 'r.subscription_term_id', 't.id');
}

async function getTargets(db, subscriptionId, allowedTypes) {
  if (!allowedTypes.length) return {};
  const [termRows, invoiceRows, periodRows, renewalRows] = await Promise.all([
    terms(db, subscriptionId).select('t.id', 't.plan_name', 't.start_date').orderBy('t.id', 'desc'),
    invoices(db, subscriptionId).select('i.id', 'i.invoice_number', 'i.invoice_date').orderBy('i.id', 'desc'),
    periods(db, subscriptionId).select('f.id', 'f.effective_from').orderBy('f.effective_from', 'desc').orderBy('f.id', 'desc'),
    renewals(db, subscriptionId).select('r.id', 'r.renewal_date', 'r.renewal_status').orderBy('r.id', 'desc'),
  ]);
  const periodOptions = periodRows.map(item => ({
    id: Number(item.id), label: ['Financial period #' + item.id, dateLabel(item.effective_from)].filter(Boolean).join(' · '),
  }));
  return {
    contract: termRows.map(item => ({
      id: Number(item.id), label: [item.plan_name ?? 'Term #' + item.id, dateLabel(item.start_date)].filter(Boolean).join(' · '),
    })),
    invoice: invoiceRows.map(item => ({
      id: Number(item.id), label: [item.invoice_number ?? 'Invoice #' + item.id, dateLabel(item.invoice_date)].filter(Boolean).join(' · '),
    })),
    price_revision: periodOptions,
    ...(allowedTypes.includes('financial_adjustment') && { financial_adjustment: periodOptions }),
    renewal: renewalRows.map(item => ({
      id: Number(item.id), label: ['Renewal #' + item.id, dateLabel(item.renewal_date), item.renewal_status].filter(Boolean).join(' · '),
    })),
  };
}

async function targetValues(db, subscriptionId, documentType, relatedRecordId) {
  switch (documentType) {
    case 'contract':
      if (relatedRecordId == null) return {};
      if (!await terms(db, subscriptionId).where('t.id', relatedRecordId).first('t.id')) throw missingTarget();
      return { subscription_term_id: relatedRecordId };
    case 'invoice':
      if (!await invoices(db, subscriptionId).where('i.id', relatedRecordId).first('i.id')) throw missingTarget();
      return { invoice_id: relatedRecordId };
    case 'renewal': {
      const row = await renewals(db, subscriptionId).where('r.id', relatedRecordId).first('r.subscription_term_id');
      if (!row) throw missingTarget();
      return { renewal_id: relatedRecordId, subscription_term_id: row.subscription_term_id };
    }
    default: {
      const row = await periods(db, subscriptionId).where('f.id', relatedRecordId).first('f.subscription_term_id');
      if (!row) throw missingTarget();
      return { financial_history_id: relatedRecordId, subscription_term_id: row.subscription_term_id };
    }
  }
}

function allowedTypes(status, access) {
  if (!access.canUpload || status === 'archived') return [];
  return access.canUploadAdjustment ? documentTypes : documentTypes.filter(type => type !== 'financial_adjustment');
}

async function writePrivateFile(directory, storageKey, bytes, state) {
  try {
    const location = path.join(await privateDirectory(directory, true), storageKey);
    const file = await open(location, 'wx', 0o600);
    state.location = location;
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
  } catch {
    throw unavailableFile();
  }
}

async function privateDirectory(directory, create = false) {
  if (!isPrivateDirectory(directory)) throw unavailableFile();
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  const resolved = await realpath(directory);
  if (!isPrivateDirectory(resolved)) throw unavailableFile();
  return resolved;
}

async function loadPrivateFile(directory, row) {
  if (!keyFormat.test(row.storage_key) || row.file_size_bytes > MAX_BYTES) throw unavailableFile();
  try {
    const location = path.join(await privateDirectory(directory), row.storage_key);
    if (!(await lstat(location)).isFile()) throw unavailableFile();
    const file = await open(location, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size !== row.file_size_bytes) throw unavailableFile();
      const buffer = Buffer.alloc(row.file_size_bytes);
      let position = 0;
      while (position < buffer.length) {
        const { bytesRead } = await file.read(buffer, position, buffer.length - position, position);
        if (!bytesRead) throw unavailableFile();
        position += bytesRead;
      }
      if (createHash('sha256').update(buffer).digest('hex') !== row.sha256) throw unavailableFile();
      return buffer;
    } finally {
      await file.close();
    }
  } catch {
    throw unavailableFile();
  }
}

// A lost commit response can leave a valid metadata row. Preserve its blob and
// leave reconciliation to the operator if the commit outcome cannot be read.
async function discardFailedUpload(db, storageKey, state) {
  if (!state.location) return;
  try {
    if (state.readyToCommit && await db('subscription_documents').where('storage_key', storageKey).first('id')) return;
    await unlink(state.location);
  } catch { /* Private orphan reconciliation is an operator task. */ }
}

function createSubscriptionDocumentService({ database = getDatabase, settings = readDocumentSettings() } = {}) {
  const { storageDirectory, maxBytes } = settings;
  async function withRead(work) {
    try { return await database().transaction(work, { readOnly: true }); }
    catch (error) { throw publicReadFailure(error); }
  }
  return {
    maxBytes,
    async list(rawId, query, access) {
      const subscriptionId = readSubscriptionId(rawId);
      const filters = readTargetQuery(query);
      return withRead(async db => {
        const subscription = await getSubscription(db, subscriptionId);
        const types = allowedTypes(subscription.status, access);
        const list = documents(db).where('d.subscription_id', subscriptionId).orderBy('d.uploaded_at', 'desc').orderBy('d.id', 'desc');
        if (filters.documentType) list.where('d.document_type', filters.documentType);
        if (filters.relatedRecordId) list.where('d.' + targetColumns[filters.documentType], filters.relatedRecordId);
        const [rows, targets] = await Promise.all([list, getTargets(db, subscriptionId, types)]);
        const hasWriteAccess = filters.documentType ? types.includes(filters.documentType) : types.length > 0;
        const targetAvailable = filters.relatedRecordId == null ||
          targets[filters.documentType]?.some(target => target.id === filters.relatedRecordId) === true;
        const canUpload = hasWriteAccess && targetAvailable;
        let uploadBlocker = null;
        if (subscription.status === 'archived') uploadBlocker = 'Archived subscriptions retain read access to their documents.';
        else if (!hasWriteAccess) uploadBlocker = filters.documentType === 'financial_adjustment'
          ? 'An authorized administrator can upload financial adjustment evidence.'
          : 'A staff member authorized to update this subscription can upload documents.';
        else if (!targetAvailable) uploadBlocker = rows.some(row => row.data_class === SAMPLE)
          ? 'SAMPLE documents are read-only.' : 'The selected record is unavailable for document uploads.';
        return { items: rows.map(publicDocument), actions: { upload: canUpload }, uploadBlocker,
          options: { maxBytes, mimeTypes: MIME_TYPES, targets, allowedDocumentTypes: types } };
      });
    },
    async read(rawId, rawDocumentId) {
      const subscriptionId = readSubscriptionId(rawId);
      const documentId = readDocumentId(rawDocumentId);
      return withRead(async db => publicDocument(await getDocument(db, subscriptionId, documentId)));
    },
    async download(rawId, rawDocumentId) {
      const subscriptionId = readSubscriptionId(rawId);
      const documentId = readDocumentId(rawDocumentId);
      const row = await withRead(db => getDocument(db, subscriptionId, documentId));
      return { item: publicDocument(row), bytes: await loadPrivateFile(storageDirectory, row) };
    },
    async upload(rawId, query, { bytes, mimeType, encodedFilename }, access) {
      const subscriptionId = readSubscriptionId(rawId);
      const { documentType, relatedRecordId } = readTargetQuery(query, { create: true });
      if (!access.canUpload || (documentType === 'financial_adjustment' && !access.canUploadAdjustment)) {
        throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
      }
      const name = readOriginalFilename(encodedFilename);
      const checksum = validateDocument(bytes, mimeType, name, maxBytes);
      const db = database();
      const storageKey = randomUUID();
      const state = { location: null, readyToCommit: false };
      try {
        return await db.transaction(async tx => {
          const subscription = await getSubscription(tx, subscriptionId, true);
          if (subscription.status === 'archived') {
            throw new AuthError(409, 'ARCHIVED_SUBSCRIPTION_READ_ONLY', 'Archived subscription documents are read-only.');
          }
          const target = await targetValues(tx, subscriptionId, documentType, relatedRecordId);
          // The subscription lock makes file retries safe without a new unique index.
          const existing = await officialOnly(documents(tx), 'd').where({
            'd.subscription_id': subscriptionId, 'd.document_type': documentType, 'd.mime_type': mimeType,
            'd.sha256': checksum, ['d.' + targetColumns[documentType]]: relatedRecordId ?? null,
          }).orderBy('d.id').first();
          if (existing) {
            await loadPrivateFile(storageDirectory, existing);
            return publicDocument(existing);
          }
          await writePrivateFile(storageDirectory, storageKey, bytes, state);
          const [id] = await tx('subscription_documents').insert({
            subscription_id: subscriptionId, document_type: documentType, ...target,
            original_filename: name, storage_key: storageKey, mime_type: mimeType, file_size_bytes: bytes.length,
            sha256: checksum, uploaded_by: access.actorUserId, uploaded_at: tx.raw('UTC_TIMESTAMP(3)'),
          });
          const item = publicDocument(await getDocument(tx, subscriptionId, String(id)));
          await writeAuditEvent(tx, {
            module: 'subscription_documents', action: 'document_uploaded', recordId: id,
            actorUserId: access.actorUserId, ipAddress: access.ipAddress,
            newValues: { subscriptionId, documentType, relatedRecordId: relatedRecordId ?? null,
              originalFilename: name, mimeType, fileSize: bytes.length },
            remarks: 'Subscription document uploaded.',
          });
          state.readyToCommit = true;
          return item;
        });
      } catch (error) {
        await discardFailedUpload(db, storageKey, state);
        throw publicReadFailure(error);
      }
    },
  };
}

module.exports = { createSubscriptionDocumentService, readDocumentSettings, writePrivateFile, loadPrivateFile };
