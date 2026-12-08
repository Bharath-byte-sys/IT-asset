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

const table = 'asset_documents';
const documentType = 'warranty';

function readDocumentId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/u.test(value) || BigInt(value) > 18446744073709551615n) {
    throw new AuthError(400, 'INVALID_DOCUMENT_ID', 'Select a valid document ID.');
  }
  return value;
}

function publicDocument(row) {
  return {
    id: String(row.id), warrantyId: Number(row.warranty_id), assetId: Number(row.asset_id), documentType,
    originalFilename: row.original_filename, mimeType: row.mime_type, fileSize: Number(row.file_size_bytes),
    sha256: row.sha256, uploadedBy: Number(row.uploaded_by),
    uploadedAt: row.uploaded_at instanceof Date ? row.uploaded_at.toISOString()
      : String(row.uploaded_at).replace(' ', 'T').replace(/Z?$/u, 'Z'),
  };
}

async function getWarranty(tx, id, lock = false) {
  const query = tx('asset_warranties').where({ id }).first('id', 'asset_id');
  const item = await (lock ? query.forUpdate() : query);
  if (!item) throw new AuthError(404, 'ASSET_WARRANTY_NOT_FOUND', 'The warranty could not be found.');
  return item;
}

function documents(tx, warranty) {
  return tx(table).where({ warranty_id: warranty.id, asset_id: warranty.asset_id, document_type: documentType });
}

async function discardFailedUpload(db, storageKey, state) {
  if (!state.location) return;
  try {
    // If the commit outcome is ambiguous, retain a blob whose metadata already exists.
    if (state.readyToCommit && await db(table).where({ storage_key: storageKey }).first('id')) return;
    await unlink(state.location);
  } catch { /* Leave uncertain blobs in private storage for reconciliation. */ }
}

function createAssetWarrantyDocumentService({ database = getDatabase, settings = readDocumentSettings() } = {}) {
  const directory = path.join(settings.storageDirectory, 'physical-asset-warranties');
  const { maxBytes } = settings;
  const read = work => database().transaction(work, { readOnly: true });

  return {
    maxBytes,
    async list(rawId) {
      const id = pathId(rawId, 'asset warranty');
      return read(async tx => {
        const warranty = await getWarranty(tx, id);
        return (await documents(tx, warranty).orderBy('id', 'desc')).map(publicDocument);
      });
    },
    async download(rawId, rawDocumentId) {
      const id = pathId(rawId, 'asset warranty');
      const documentId = readDocumentId(rawDocumentId);
      const row = await read(async tx => {
        const warranty = await getWarranty(tx, id);
        const document = await documents(tx, warranty).where('id', documentId).first();
        if (!document) throw new AuthError(404, 'ASSET_WARRANTY_DOCUMENT_NOT_FOUND', 'The warranty document could not be found.');
        return document;
      });
      return { item: publicDocument(row), bytes: await loadPrivateFile(directory, row) };
    },
    async upload(rawId, { bytes, mimeType, encodedFilename }, { actorUserId, ipAddress }) {
      const id = pathId(rawId, 'asset warranty');
      const filename = readOriginalFilename(encodedFilename);
      let sha256;
      try {
        sha256 = validateDocument(bytes, mimeType, filename, maxBytes);
      } catch (error) {
        if (error.code === 'UNSUPPORTED_SUBSCRIPTION_DOCUMENT') {
          throw new AuthError(415, 'UNSUPPORTED_ASSET_WARRANTY_DOCUMENT', error.message);
        }
        throw error;
      }
      const storageKey = randomUUID();
      const state = { location: null, readyToCommit: false };
      const db = database();
      try {
        return await db.transaction(async tx => {
          const warranty = await getWarranty(tx, id, true);
          // The warranty lock serializes retries without changing the document table.
          const existing = await documents(tx, warranty).where({ sha256, mime_type: mimeType }).orderBy('id').first();
          if (existing) {
            await loadPrivateFile(directory, existing);
            return publicDocument(existing);
          }
          await writePrivateFile(directory, storageKey, bytes, state);
          const [documentId] = await tx(table).insert({
            document_type: documentType, warranty_id: warranty.id, asset_id: warranty.asset_id,
            original_filename: filename, storage_key: storageKey, mime_type: mimeType, file_size_bytes: bytes.length,
            sha256, uploaded_by: actorUserId, uploaded_at: tx.raw('UTC_TIMESTAMP(3)'),
          });
          const item = publicDocument(await documents(tx, warranty).where('id', documentId).first());
          await writeAuditEvent(tx, {
            module: 'physical_assets', action: 'asset_warranty_document_uploaded', recordId: id,
            actorUserId, ipAddress, newValues: { documentId: item.id, warrantyId: item.warrantyId, assetId: item.assetId,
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

module.exports = { createAssetWarrantyDocumentService };
