'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');

// Historical snapshots for the License Utilization and Unused License reports (PRD §5.12).
//
// Basis: an end-of-day UTC snapshot for one selected date D, measured at D 23:59:59.999.
// - Pool capacity and pool status come from license_pool_capacity_history, the period covering that instant.
// - Seat status comes from license_allocation_history: each allocation's latest event at or before the
//   instant (ties broken by id). Pending and Allocated seats are occupied; only Allocated seats are assigned.
// - The unused cost estimate uses the unique financial period effective on D, as the current report does.
// Pools that existed but have no capacity evidence for the instant are excluded and counted separately,
// so an unknown capacity is never reported as a number.

const statusFromEvent = `COALESCE(h.new_status, CASE h.event_type
  WHEN 'reserved' THEN 'pending' WHEN 'allocated' THEN 'allocated' WHEN 'activated' THEN 'allocated'
  WHEN 'revoked' THEN 'revoked' WHEN 'expired' THEN 'expired' END)`;

function endOfDay(date) {
  return date + ' 23:59:59.999';
}

// SQL for one allocation's status at the instant, from its event timeline.
function allocationStatusAt(db, allocationColumn, at) {
  return db.raw('(SELECT ' + statusFromEvent + ' FROM license_allocation_history AS h ' +
    'WHERE h.license_allocation_id = ?? AND h.occurred_at <= ? ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1)',
  [allocationColumn, at]);
}

function occupiedSeatsAt(db, at) {
  const states = db('license_allocations as seat').where('seat.allocated_at', '<=', at)
    .select('seat.license_pool_id', db.raw('?? AS status_at', [allocationStatusAt(db, 'seat.id', at)]));
  return db.from(states.as('seat_state')).whereIn('seat_state.status_at', ['pending', 'allocated'])
    .select('seat_state.license_pool_id').count('* as seats')
    .select(db.raw("SUM(seat_state.status_at = 'allocated') AS assigned"))
    .groupBy('seat_state.license_pool_id').as('occupied');
}

function capacityAt(db, alias, at) {
  return join => join.on(alias + '.license_pool_id', 'pool.id')
    .andOn(alias + '.effective_from', '<=', db.raw('?', [at]))
    .andOn(db.raw('(?? IS NULL OR ?? > ?)', [alias + '.effective_to', alias + '.effective_to', at]));
}

// Pools as of the instant. With `missingEvidence`, return the existing pools that lack capacity evidence.
function historicalPoolQuery(db, at, { missingEvidence = false } = {}) {
  const query = db('subscription_license_pools as pool')
    .join('subscriptions as s', 's.id', 'pool.subscription_id')
    .join('vendors as v', 'v.id', 's.vendor_id')
    .join('products as p', join => join.on('p.id', 's.product_id').andOn('p.vendor_id', 's.vendor_id'))
    .join('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as dv', 'dv.id', 's.division_id')
    .leftJoin('buh_master as b', 'b.id', 's.buh_id')
    .where('pool.created_at', '<=', at);
  if (missingEvidence) {
    return query.leftJoin('license_pool_capacity_history as cap', capacityAt(db, 'cap', at)).whereNull('cap.id');
  }
  return query.join('license_pool_capacity_history as cap', capacityAt(db, 'cap', at))
    .where('cap.status', 'active')
    .leftJoin(occupiedSeatsAt(db, at), 'occupied.license_pool_id', 'pool.id');
}

// The financial period effective on a date for the joined term `t`, when exactly one applies.
function financialRecordOn(db, date) {
  return officialOnly(db('subscription_financial_history as fp'), 'fp')
    .min('fp.id')
    .whereColumn('fp.subscription_term_id', 't.id')
    .where('fp.effective_from', '<=', date)
    .where(period => period.whereNull('fp.effective_to').orWhere('fp.effective_to', '>=', date))
    .where(term => term.whereNull('t.start_date').orWhere('t.start_date', '<=', date))
    .where(term => term.whereNull('t.end_date').orWhere('t.end_date', '>=', date))
    .havingRaw('COUNT(*) = 1');
}

function withPricingOn(db, query, date, at) {
  // A quote is usable only when its quantity matches the subscription's active capacity at the instant.
  const capacity = db('subscription_license_pools as priced_pool')
    .join('license_pool_capacity_history as priced_cap', join => join.on('priced_cap.license_pool_id', 'priced_pool.id')
      .andOn('priced_cap.effective_from', '<=', db.raw('?', [at]))
      .andOn(db.raw('(priced_cap.effective_to IS NULL OR priced_cap.effective_to > ?)', [at])))
    .where('priced_cap.status', 'active')
    .select('priced_pool.subscription_id').sum('priced_cap.purchased_quantity as quantity')
    .groupBy('priced_pool.subscription_id').as('capacity');
  // The term in force on the date, falling back to the current term when its dates are unrecorded.
  const termOn = officialOnly(db('subscription_terms as dated_term'), 'dated_term').whereColumn('dated_term.subscription_id', 's.id')
    .where(term => term.whereNull('dated_term.start_date').orWhere('dated_term.start_date', '<=', date))
    .where(term => term.whereNull('dated_term.end_date').orWhere('dated_term.end_date', '>=', date))
    .orderByRaw("TRIM(dated_term.status) = 'current' DESC").orderBy('dated_term.id', 'desc').select('dated_term.id').limit(1);
  return query
    .join(capacity, 'capacity.subscription_id', 's.id')
    .leftJoin('subscription_terms as t', 't.id', termOn)
    .leftJoin('subscription_financial_history as f', 'f.id', financialRecordOn(db, date))
    .select('capacity.quantity as subscriptionPurchasedSeats', 't.billing_cycle as billingCycle',
      db.raw('COALESCE(f.pricing_model, s.pricing_model) AS pricingModel'),
      'f.currency as quoteCurrency', 'f.quantity as pricedQuantity', 'f.monthly_equivalent as monthlyEquivalent');
}

module.exports = { allocationStatusAt, endOfDay, historicalPoolQuery, withPricingOn };
