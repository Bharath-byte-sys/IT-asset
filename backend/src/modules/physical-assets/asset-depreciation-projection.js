'use strict';

// Both staff inventory and the scoped business dashboard use posted depreciation against the capitalized asset basis.
function withCurrentAssetDepreciation(db, query, {
  asOf = db.raw('UTC_DATE()'), postedThrough = db.raw('UTC_TIMESTAMP(3)'),
} = {}) {
  const reversal = db('asset_depreciation_entries as reversal').select(db.raw('1'))
    .where('reversal.reversal_of_entry_id', db.ref('entry.id'))
    .where('reversal.asset_id', db.ref('entry.asset_id'))
    .where('reversal.status', 'posted')
    .where('reversal.period_end', '<=', asOf)
    .where('reversal.posted_at', '<=', postedThrough);
  const latest = db('asset_depreciation_entries as entry').select('entry.id')
    .where('entry.asset_id', db.ref('a.id'))
    .where('entry.status', 'posted').whereNull('entry.reversal_of_entry_id')
    .whereNotNull('entry.posted_by_user_id').where('entry.posted_at', '<=', postedThrough)
    .where('entry.period_end', '<=', asOf)
    .whereNotExists(reversal)
    .orderBy('entry.period_end', 'desc').orderBy('entry.id', 'desc').limit(1);

  // Validate the newest entry before reporting a value. An inconsistent newer posting must not expose an older balance.
  const verified = db('asset_depreciation_entries as verified_entry').select('verified_entry.id')
    .join('asset_depreciation_schedules as entry_schedule', 'entry_schedule.id', 'verified_entry.schedule_id')
    .leftJoin('app_settings as schedule_settings', 'schedule_settings.setting_key',
      db.raw("CONCAT('physical_assets.depreciation.schedule.', verified_entry.schedule_id)"))
    .where('verified_entry.id', latest)
    .where('verified_entry.closing_book_value', db.raw('entry_schedule.depreciable_cost - verified_entry.accumulated_depreciation'))
    .where(group => group.whereNull('schedule_settings.setting_key').orWhere(hasSnapshot => hasSnapshot
      .whereRaw("JSON_UNQUOTE(JSON_EXTRACT(schedule_settings.setting_value, '$.currency')) = a.currency")
      .where('entry_schedule.depreciable_cost', db.ref('a.capitalized_cost'))));

  return query.leftJoin('asset_depreciation_entries as posted_depreciation', function currentDepreciation() {
    this.on('posted_depreciation.id', '=', db.raw('(?)', [verified]))
      .andOnVal('a.capitalization_status', '=', 'capitalized')
      .andOnVal('posted_depreciation.accumulated_depreciation', '>=', 0)
      .andOn('posted_depreciation.accumulated_depreciation', '<=', 'a.capitalized_cost');
  }).select(
    db.raw('CAST(posted_depreciation.accumulated_depreciation AS CHAR) AS accumulated_depreciation'),
    db.raw('CAST(a.capitalized_cost - posted_depreciation.accumulated_depreciation AS CHAR) AS net_book_value'),
  );
}

function assetDepreciationAt(db, assetId, options) {
  return withCurrentAssetDepreciation(db, db('physical_assets as a').where('a.id', assetId).select('a.id'), options)
    .first();
}

module.exports = { withCurrentAssetDepreciation, assetDepreciationAt };
