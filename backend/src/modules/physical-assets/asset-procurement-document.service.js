'use strict';

const { randomUUID } = require('node:crypto');
const { unlink } = require('node:fs/promises');
const path = require('node:path');
const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { readOriginalFilename, validateDocument } = require('../subscription-documents/document-content.js');
const { readDocumentSettings, writePrivateFile, loadPrivateFile } = require('../subscription-documents/subscription-document.service.js');
const { pathId } = require('./physical-asset.validation.js');

// Supporting evidence for a procurement (supplier invoice, purchase order, tax or other proof), stored in asset_documents.
// Documents are immutable (database triggers), so an upload is permanent once the procurement is saved.
const table = 'asset_documents';
const documentTypes = ['invoice', 'purchase_order', 'other'];

function readDocumentId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/u.test(value) || BigInt(value) > 18446744073709551615n) {
    throw new AuthError(400, 'INVALID_DOCUMENT_ID', 'Select a valid document ID.');
  }
  return value;
}

function readDocumentType(value) {
  const type = String(value ?? 'invoice').trim().toLowerCase();
  if (!documentTypes.includes(type)) {
    throw new AuthError(400, 'INVALID_PROCUREMENT_DOCUMENT_TYPE', 'Choose Invoice, Purchase order or Other for the document type.');
  }
  return type;
}

function publicDocument(row) {
  return {
    id: String(row.id), procurementId: Number(row.procurement_id), documentType: row.document_type,
    originalFilename: row.original_filename, mimeType: row.mime_type, fileSize: Number(row.file_size_bytes),
    sha256: row.sha256, uploadedBy: Number(row.uploaded_by),
    uploadedAt: row.uploaded_at instanceof Date ? row.uploaded_at.toISOString()
      : String(row.uploaded_at).replace(' ', 'T').replace(/Z?$/u, 'Z'),
  };
}

async function getProcurement(tx, id, lock = false) {
  const query = tx('asset_procurements').where({ id }).first('id', 'status');
  const item = await (lock ? query.forUpdate() : query);
  if (!item) throw new AuthError(404, 'ASSET_PROCUREMENT_NOT_FOUND', 'The procurement could not be found.');
  return item;
}

const documents = (tx, procurement) => tx(table).where({ procurement_id: procurement.id }).whereIn('document_type', documentTypes);

async function discardFailedUpload(db, storageKey, state) {
  if (!state.location) return;
  try {
    if (state.readyToCommit && await db(table).where({ storage_key: storageKey }).first('id')) return;
    await unlink(state.location);
  } catch { /* Leave uncertain blobs in private storage for reconciliation. */ }
}

function createAssetProcurementDocumentService({ database = getDatabase, settings = readDocumentSettings() } = {}) {
  const directory = path.join(settings.storageDirectory, 'physical-asset-procurements');
  const { maxBytes } = settings;
  const read = work => database().transaction(work, { readOnly: true });

  return {
    maxBytes,
    async list(rawId) {
      const id = pathId(rawId, 'procurement');
      return read(async tx => (await documents(tx, await getProcurement(tx, id)).orderBy('id', 'desc')).map(publicDocument));
    },
    async download(rawId, rawDocumentId) {
      const id = pathId(rawId, 'procurement');
      const documentId = readDocumentId(rawDocumentId);
      const row = await read(async tx => {
        const document = await documents(tx, await getProcurement(tx, id)).where('id', documentId).first();
        if (!document) throw new AuthError(404, 'ASSET_PROCUREMENT_DOCUMENT_NOT_FOUND', 'The procurement document could not be found.');
        return document;
      });
      return { item: publicDocument(row), bytes: await loadPrivateFile(directory, row) };
    },
    async upload(rawId, { bytes, mimeType, encodedFilename, documentType }, { actorUserId, ipAddress }) {
      const id = pathId(rawId, 'procurement');
      const type = readDocumentType(documentType);
      const filename = readOriginalFilename(encodedFilename);
      let sha256;
      try {
        sha256 = validateDocument(bytes, mimeType, filename, maxBytes);
      } catch (error) {
        if (error.code === 'UNSUPPORTED_SUBSCRIPTION_DOCUMENT') {
          throw new AuthError(415, 'UNSUPPORTED_ASSET_PROCUREMENT_DOCUMENT', error.message);
        }
        throw error;
      }
      const storageKey = randomUUID();
      const state = { location: null, readyToCommit: false };
      const db = database();
      try {
        return await db.transaction(async tx => {
          const procurement = await getProcurement(tx, id, true);
          if (procurement.status === 'cancelled') {
            throw new AuthError(409, 'ASSET_PROCUREMENT_CANCELLED', 'A cancelled procurement cannot receive documents.');
          }
          // The procurement lock serializes retries: the same file and type is returned instead of stored twice.
          const existing = await documents(tx, procurement).where({ sha256, mime_type: mimeType, document_type: type }).orderBy('id').first();
          if (existing) {
            await loadPrivateFile(directory, existing);
            return publicDocument(existing);
          }
          await writePrivateFile(directory, storageKey, bytes, state);
          const [documentId] = await tx(table).insert({
            document_type: type, procurement_id: procurement.id,
            original_filename: filename, storage_key: storageKey, mime_type: mimeType, file_size_bytes: bytes.length,
            sha256, uploaded_by: actorUserId, uploaded_at: tx.raw('UTC_TIMESTAMP(3)'),
          });
          const item = publicDocument(await documents(tx, procurement).where('id', documentId).first());
          await writeAuditEvent(tx, {
            module: 'physical_assets', action: 'asset_procurement_document_uploaded', recordId: id,
            actorUserId, ipAddress, newValues: { documentId: item.id, procurementId: item.procurementId, documentType: type,
              originalFilename: item.originalFilename, mimeType: item.mimeType, fileSize: item.fileSize },
          });
          state.readyToCommit = true;
          return item;
        });
      } catch (error) {
        await discardFailedUpload(db, storageKey, state);
        throw error;
      }
    },
  };
}

module.exports = { createAssetProcurementDocumentService, procurementDocumentTypes: documentTypes };
