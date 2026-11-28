'use strict';

const legacyDemoReferences = [
  'DEMO-LICENSE-MS365', 'DEMO-LICENSE-SLACK', 'DEMO-LICENSE-CURSOR',
  'DEMO-LICENSE-CLAUDE', 'DEMO-LICENSE-DOCUSIGN', 'DEMO-LICENSE-KEKA',
];

function operationalSubscriptions(query) {
  const placeholders = legacyDemoReferences.map(() => '?').join(', ');
  return query.where(builder => builder.where('s.status', '<>', 'archived')
    .orWhereRaw('COALESCE(CAST(?? AS BINARY), ?) NOT IN (' + placeholders + ')',
      ['s.subscription_reference_id', '', ...legacyDemoReferences]));
}

module.exports = { operationalSubscriptions };
