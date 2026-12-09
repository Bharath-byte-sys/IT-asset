'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { invalid, validateModelSpecification } = require('./physical-asset.validation.js');

function readAssetSpecifications(db, assetId) {
  const values = db('asset_specifications as s').join('physical_assets as a', 'a.id', 's.asset_id')
    .join('asset_specification_attributes as spec', 'spec.id', 's.attribute_id')
    .where('spec.category_id', db.ref('a.category_id'))
    .select('s.asset_id', 's.attribute_id', 's.value_text')
    .orderBy('spec.sort_order').orderBy('s.attribute_id');
  if (assetId != null) values.where('s.asset_id', assetId);
  return values;
}

function assetSpecificationView(rows = []) {
  return rows.map(({ attribute_id, value_text }) => ({ attributeId: attribute_id, value: value_text }));
}

async function saveAssetSpecifications(trx, assetId, values, edits, previous) {
  const categoryChanged = previous != null && previous.category_id !== values.category_id;
  const modelChanged = previous != null && previous.model_id !== values.model_id;
  if (previous && !categoryChanged && !modelChanged && !edits?.length) return null;

  const table = () => trx('asset_specifications').where('asset_id', assetId);
  const saved = previous ? await table().select('attribute_id', 'value_text').forUpdate() : [];
  if (categoryChanged && saved.length) {
    throw new AuthError(409, 'ASSET_SPECIFICATIONS_IN_USE', 'Clear the saved asset overrides before changing the asset category.');
  }
  const attributes = await trx('asset_specification_attributes').where('category_id', values.category_id)
    .whereIn('applies_to', ['asset', 'both']).orderBy('id').forShare();
  const byId = new Map(attributes.map(row => [row.id, row]));
  const before = new Map(saved.map(row => [row.attribute_id, row.value_text]));
  const after = new Map(before);
  const upserts = [];
  const removals = [];
  for (const { attributeId, value } of edits ?? []) {
    const attribute = byId.get(attributeId);
    if (!attribute || (attribute.status !== 'active' && (value !== null || !before.has(attributeId)))) {
      throw invalid('Choose active technical specifications that apply to this asset category.');
    }
    if (value === (before.get(attributeId) ?? null)) continue;
    const checked = validateModelSpecification(attribute, value);
    if (checked === null) {
      after.delete(attributeId);
      removals.push(attributeId);
    } else {
      after.set(attributeId, checked);
      upserts.push({ asset_id: assetId, attribute_id: attributeId, value_text: checked });
    }
  }

  const missing = attributes.filter(row => row.status === 'active' && row.is_required && !after.has(row.id));
  if (missing.length) {
    const inherited = await trx('model_specifications').where('model_id', values.model_id)
      .whereIn('attribute_id', missing.filter(row => row.applies_to === 'both').map(row => row.id))
      .select('attribute_id', 'value_text');
    const defaults = new Map(inherited.map(row => [row.attribute_id, row.value_text]));
    const required = missing.find(row => !defaults.get(row.id)?.trim());
    if (required) throw invalid('Enter a value for ' + required.attribute_label + '.');
  }
  if (upserts.length) {
    await trx('asset_specifications').insert(upserts).onConflict(['asset_id', 'attribute_id']).merge(['value_text']);
  }
  if (removals.length) await table().whereIn('attribute_id', removals).del();
  if (upserts.length || removals.length) {
    return { before: Object.fromEntries(before), after: Object.fromEntries(after) };
  }
  return null;
}

module.exports = { readAssetSpecifications, assetSpecificationView, saveAssetSpecifications };
