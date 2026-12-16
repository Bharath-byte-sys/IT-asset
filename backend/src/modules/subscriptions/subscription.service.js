'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { createSubscriptionRepository } = require('./subscription.repository.js');
const { createSubscriptionPurchaseService } = require('./subscription-purchase.service.js');
const { readSourceEntryPatch } = require('./subscription-source-entries.js');
const { readCatalogChoiceQuery, readDomainFilters, readDraft, readImportEntry, readLookupFilters, readMetadataPatch, readSubscriptionId } = require('./subscription-draft.validation.js');

async function subscriptionOperation(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_BAD_FIELD_ERROR') {
      throw new AuthError(503, 'SUBSCRIPTION_SCHEMA_UNAVAILABLE', 'The subscription tables or links are unavailable.');
    }
    if (error.code === 'ER_LOCK_DEADLOCK' || error.code === 'ER_LOCK_WAIT_TIMEOUT') {
      throw new AuthError(409, 'SUBSCRIPTION_SAVE_CONFLICT', 'The draft could not be locked for saving. Reload and try again.');
    }
    if (error.code === 'ER_NO_REFERENCED_ROW_2') {
      throw new AuthError(409, 'SUBSCRIPTION_LINK_CHANGED', 'A related record changed. Reload the available options and try again.');
    }
    if (error.code === 'ER_DUP_ENTRY' && /uq_subscriptions_reference/u.test(error.sqlMessage ?? error.message ?? '')) {
      throw new AuthError(409, 'SUBSCRIPTION_REFERENCE_EXISTS', 'This subscription reference ID is already in use.');
    }
    throw error;
  }
}

function createSubscriptionService(repository = createSubscriptionRepository(), purchase = createSubscriptionPurchaseService()) {
  return {
    list: options => subscriptionOperation(() => repository.list(options)),
    listPage: (page, options) => subscriptionOperation(() => repository.listPage(page, options)),
    catalog: options => subscriptionOperation(() => repository.catalog(options)),
    catalogChoices(query, options) {
      const criteria = readCatalogChoiceQuery(query, options);
      return subscriptionOperation(() => repository.catalogChoices(criteria, options));
    },
    listDomains(query, options) {
      const filters = readDomainFilters(query);
      return subscriptionOperation(() => repository.listDomains(filters, options));
    },
    domainCatalog: options => subscriptionOperation(() => repository.domainCatalog(options)),
    purchaseApprovalOptions: requesterId => subscriptionOperation(() => repository.purchaseApprovalOptions(requesterId)),
    lookups(kind, query, options) {
      const filters = readLookupFilters(kind, query);
      return subscriptionOperation(() => repository.lookups(kind, filters, options));
    },
    get(value, options) {
      const id = readSubscriptionId(value);
      return subscriptionOperation(async () => {
        const item = await repository.get(id, options);
        if (!item) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
        return item;
      });
    },
    previewOpeningPurchase: (id, body) => subscriptionOperation(() => purchase.preview(id, body)),
    activateLicensePurchase: (id, body, actorUserId, audit) => purchase.activate(id, body, actorUserId, audit),
    createDraft(value, options) {
      const draft = readDraft(value, { ...options, allowMissingVendor: true, allowMissingProduct: true });
      return subscriptionOperation(() => repository.createDraft(draft, options));
    },
    updateDraft(value, payload, options) {
      const id = readSubscriptionId(value);
      const draft = readDraft(payload, { ...options, allowMissingVendor: true, allowMissingProduct: true });
      return subscriptionOperation(() => repository.updateDraft(id, draft, options));
    },
    updateSourceEntries(value, payload, options) {
      const id = readSubscriptionId(value);
      const input = readSourceEntryPatch(payload);
      return subscriptionOperation(() => repository.updateSourceEntries(id, input, options));
    },
    updateMetadata(value, payload, options) {
      const id = readSubscriptionId(value);
      const input = readMetadataPatch(payload, options);
      return subscriptionOperation(() => repository.updateMetadata(id, input, options));
    },
    createImportedDrafts(entries, options) {
      const parsed = entries.map(entry => readImportEntry(entry, options));
      const sources = parsed.map(entry => entry.provenance.sourceKey);
      if (new Set(sources).size !== sources.length) {
        throw new AuthError(400, 'SUBSCRIPTION_DUPLICATE_SOURCE', 'The import contains duplicate source references.');
      }
      return subscriptionOperation(() => repository.createImportedDrafts(parsed, options));
    },
  };
}

module.exports = { createSubscriptionService };
