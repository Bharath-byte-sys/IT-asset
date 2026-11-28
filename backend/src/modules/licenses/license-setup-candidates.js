'use strict';

const { readDraftNotes } = require('../subscriptions/subscription-draft.validation.js');

const categoryReviews = new Map([
  ['Domain Registration', 'domain'],
  ['Website Services', 'website'],
  ['Equipment Rental', 'rental'],
  ['Hardware & Spares', 'spare'],
  ['Cloud Infrastructure', 'usage'],
]);
const evidenceByClassification = {
  combined_service_review: 'Resolve which combined Service Review entries belong to the same contract or seated entitlement before creating a pool.',
  service_review: 'Confirm which contract or seated entitlement the Service Review entry covers.',
  domain: 'Confirm a distinct purchased seat entitlement apart from domain registration.',
  website: 'Confirm a distinct purchased seat entitlement apart from website services.',
  rental: 'Confirm a purchased seat entitlement apart from equipment rental.',
  spare: 'Confirm a purchased seat entitlement apart from hardware or spare purchases.',
  usage: 'Confirm whether the service is usage-based or includes a separate purchased seat entitlement.',
};

function classifySubscription(row, { recordType, workbookSources }) {
  // A combined source group calls for a boundary review. Its row count says nothing about seats.
  if (recordType === 'service_review' && Array.isArray(workbookSources)) {
    const sourceKeys = new Set(workbookSources
      .map(source => typeof source?.sourceKey === 'string' ? source.sourceKey.trim() : '')
      .filter(Boolean));
    if (sourceKeys.size > 1) return 'combined_service_review';
  }
  if (recordType === 'domain_tracking') return 'domain';
  if (recordType === 'website_tracking') return 'website';
  if (row.pricingModel === 'usage_based') return 'usage';
  return categoryReviews.get(row.productCategory) ?? (recordType === 'service_review' ? 'service_review' : 'general');
}

function reviewSubscription(row) {
  const provenance = readDraftNotes(row.internalNotes).metadata.provenance ?? {};
  const classification = classifySubscription(row, provenance);
  const requiredEvidence = evidenceByClassification[classification];
  return { classification, requiredEvidence, requiresEvidenceConfirmation: Boolean(requiredEvidence) };
}

module.exports = { reviewSubscription };
