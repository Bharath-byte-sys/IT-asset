'use strict';

const { mkdtemp, readdir, unlink, rmdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createAssetDisposalDocumentService } = require('../src/modules/physical-assets/asset-disposal-document.service.js');

async function createDisposalEvidenceFixture(database) {
  const storageDirectory = await mkdtemp(path.join(tmpdir(), 'itam-disposal-'));
  const documents = createAssetDisposalDocumentService({ database, settings: { storageDirectory, maxBytes: 1024 } });
  return {
    documents,
    async cleanup() {
      const directory = path.join(storageDirectory, 'physical-asset-disposals');
      const names = await readdir(directory).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (names) {
        for (const name of names) await unlink(path.join(directory, name));
        await rmdir(directory);
      }
      await rmdir(storageDirectory);
    },
  };
}

module.exports = { createDisposalEvidenceFixture };
