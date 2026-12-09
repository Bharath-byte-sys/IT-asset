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
const disposalDocumentTypes = ['disposal', 'sanitization'];

function readDocumentId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/u.test(value) || BigInt(value) > 18446744073709551615n) {
    throw new AuthError(400, 'INVALID_DOCUMENT_ID', 'Select a valid document ID.');
  }
  return value;
}

function viewDisposalDocument(row) {
  return {
    id: String(row.id), disposalId: Number(row.disposal_id), assetId: Number(row.asset_id),
    documentType: row.document_type, originalFilename: row.original_filename,
    mimeType: row.mime_type, fileSize: Number(row.file_size_bytes),
  };
}

async function getDisposal(db, id, lock = false) {
  const query = db('asset_disposals').where({ id }).first('id', 'asset_id', 'status', 'requested_by_user_id');
  const row = await (lock ? query.forUpdate() : query);
  if (!row) throw new AuthError(404, 'ASSET_DISPOSAL_NOT_FOUND', 'The disposal request could not be found.');
  return row;
}

function disposalDocuments(db, disposal) {
  return db(table).where({ disposal_id: disposal.id, asset_id: disposal.asset_id }).whereIn('document_type', disposalDocumentTypes);
}

const acceptsDocuments = status => ['requested', 'pending_approval', 'approved'].includes(status);
const actorCanUpload = (disposal, actor) => acceptsDocuments(disposal.status)
  && (actor.role === 'admin' || Number(disposal.requested_by_user_id) === Number(actor.id ?? actor.actorUserId));

function createAssetDisposalDocumentService({ database = getDatabase, settings = readDocumentSettings() } = {}) {
  const directory = path.join(settings.storageDirectory, 'physical-asset-disposals');
  const { maxBytes } = settings;
  const read = work => database().transaction(work, { readOnly: true });

  return {
    maxBytes,
    list(rawId, actor) {
      return read(async db => {
        const disposal = await getDisposal(db, pathId(rawId, 'disposal request'));
        const items = (await disposalDocuments(db, disposal).orderBy('id')).map(viewDisposalDocument);
        return { items, canUpload: Boolean(actor && actorCanUpload(disposal, actor)) };
      });
    },
    async download(rawId, rawDocumentId) {
      const row = await read(async db => {
        const disposal = await getDisposal(db, pathId(rawId, 'disposal request'));
        const doc = await disposalDocuments(db, disposal).where('id', readDocumentId(rawDocumentId)).first();
        if (!doc) throw new AuthError(404, 'ASSET_DISPOSAL_DOCUMENT_NOT_FOUND', 'The disposal document could not be found.');
        return doc;
      });
      return { item: viewDisposalDocument(row), bytes: await loadPrivateFile(directory, row) };
    },
    async upload(rawId, { bytes, mimeType, encodedFilename, documentType }, context) {
      const id = pathId(rawId, 'disposal request');
      if (!disposalDocumentTypes.includes(documentType)) {
        throw new AuthError(400, 'INVALID_ASSET_DISPOSAL_DOCUMENT_TYPE', 'Choose Disposal evidence or Sanitization evidence.');
      }
      const filename = readOriginalFilename(encodedFilename);
      const sha256 = validateDocument(bytes, mimeType, filename, maxBytes);
      const storageKey = randomUUID();
      const state = { location: null, readyToCommit: false };
      const db = database();
      try {
        return await db.transaction(async tx => {
          const disposal = await getDisposal(tx, id, true);
          if (!acceptsDocuments(disposal.status)) {
            throw new AuthError(409, 'ASSET_DISPOSAL_DOCUMENTS_CLOSED', 'Closed disposal requests cannot accept documents.');
          }
          if (!actorCanUpload(disposal, context)) {
            throw new AuthError(403, 'ASSET_DISPOSAL_DOCUMENTS_FORBIDDEN', 'Only the requester or an authorized IT Admin can attach disposal evidence.');
          }
          const existing = await disposalDocuments(tx, disposal).where({ sha256, mime_type: mimeType, document_type: documentType }).orderBy('id');
          for (const row of existing) {
            try {
              await loadPrivateFile(directory, row);
              return viewDisposalDocument(row);
            } catch (error) {
              if (error.code !== 'DOCUMENT_STORAGE_UNAVAILABLE') throw error;
            }
          }
          await writePrivateFile(directory, storageKey, bytes, state);
          const [documentId] = await tx(table).insert({
            document_type: documentType, disposal_id: id, asset_id: disposal.asset_id, original_filename: filename,
            storage_key: storageKey, mime_type: mimeType, file_size_bytes: bytes.length, sha256, uploaded_by: context.actorUserId,
          });
          const item = viewDisposalDocument(await disposalDocuments(tx, disposal).where('id', documentId).first());
          await writeAuditEvent(tx, { module: 'physical_assets', action: 'asset_disposal_document_uploaded',
            recordId: disposal.asset_id, actorUserId: context.actorUserId, ipAddress: context.ipAddress,
            newValues: { disposalId: id, documentId: item.id, documentType } });
          state.readyToCommit = true;
          return item;
        });
      } catch (error) {
        if (state.location) try {
          // Preserve a blob if an ambiguous commit actually stored its metadata.
          if (!(state.readyToCommit && await db(table).where({ storage_key: storageKey }).first('id'))) await unlink(state.location);
        } catch { /* Leave uncertain blobs in private storage for reconciliation. */ }
        throw error;
      }
    },
    async assertCompletionEvidence(trx, disposal, sanitizationRequired) {
      const rows = await disposalDocuments(trx, disposal).orderBy('id');
      for (const type of sanitizationRequired ? disposalDocumentTypes : ['disposal']) {
        const matching = rows.filter(row => row.document_type === type);
        if (!matching.length) {
          const label = type === 'disposal' ? 'supporting disposal evidence' : 'a sanitization certificate';
          throw new AuthError(409, 'ASSET_DISPOSAL_EVIDENCE_REQUIRED', 'Upload ' + label + ' before completing the disposal.');
        }
        let available = false;
        for (const row of matching) {
          try {
            await loadPrivateFile(directory, row);
            available = true;
            break;
          } catch (error) {
            if (error.code !== 'DOCUMENT_STORAGE_UNAVAILABLE') throw error;
          }
        }
        if (!available) {
          throw new AuthError(409, 'ASSET_DISPOSAL_EVIDENCE_UNAVAILABLE', 'Reupload the unavailable ' + type + ' evidence before completing the disposal.');
        }
      }
    },
  };
}

module.exports = { createAssetDisposalDocumentService, disposalDocumentTypes, viewDisposalDocument };
