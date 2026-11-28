'use strict';

function percentage(seats, purchased) {
  if (purchased === 0n) return null;
  return Number((seats * 10000n + purchased / 2n) / purchased) / 100;
}

function calculateLicenseSeatMetrics(purchased, occupied) {
  const purchasedSeats = BigInt(purchased);
  const occupiedSeats = BigInt(occupied);
  const availableSeats = purchasedSeats - occupiedSeats;
  return {
    totalPurchased: Number(purchasedSeats),
    totalAllocated: Number(occupiedSeats),
    totalAvailable: Number(availableSeats),
    utilizationPercentage: percentage(occupiedSeats, purchasedSeats),
    unallocatedPercentage: percentage(availableSeats, purchasedSeats),
  };
}

function occupiedLicenseSeats(db, poolIds) {
  // The generated seat number is present for both Pending and Allocated rows.
  return db('license_allocations').whereNotNull('active_seat_number')
    .modify(query => { if (poolIds) query.whereIn('license_pool_id', poolIds); })
    .select('license_pool_id').count('* as seats')
    .select(db.raw("SUM(status = 'allocated') AS assigned"))
    .groupBy('license_pool_id').as('occupied');
}

async function readOperationalLicenseMetrics(db, { subscriptionIds } = {}) {
  const totals = await db('subscription_license_pools as pool')
    .innerJoin('subscriptions as s', 's.id', 'pool.subscription_id')
    .innerJoin('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id')
    .where({ 'pool.status': 'active', 's.status': 'active', 'lt.status': 'active' })
    .modify(query => {
      if (subscriptionIds) query.whereIn('s.id', subscriptionIds);
    })
    .first(
      db.raw('COUNT(*) AS activePools'),
      db.raw('COALESCE(SUM(pool.purchased_quantity), 0) AS totalPurchased'),
      db.raw('COALESCE(SUM(occupied.seats), 0) AS totalAllocated'),
      db.raw('COALESCE(SUM(occupied.assigned), 0) AS totalAssigned'),
    );
  const metrics = calculateLicenseSeatMetrics(totals.totalPurchased, totals.totalAllocated);
  const totalAssigned = Number(totals.totalAssigned);
  return {
    activePools: Number(totals.activePools),
    ...metrics,
    totalAssigned,
    totalPending: metrics.totalAllocated - totalAssigned,
  };
}

async function readOperationalPoolMetrics(db, { subscriptionIds } = {}) {
  const rows = await db('subscription_license_pools as pool')
    .innerJoin('subscriptions as s', 's.id', 'pool.subscription_id')
    .innerJoin('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id')
    .where({ 'pool.status': 'active', 's.status': 'active', 'lt.status': 'active' })
    .modify(query => {
      if (subscriptionIds) query.whereIn('s.id', subscriptionIds);
    })
    .select('pool.id as poolId', 's.id as subscriptionId', 's.subscription_name as subscriptionName',
      's.responsible_it_manager_user_id as responsibleManagerUserId',
      'pool.purchased_quantity as purchased',
      db.raw('COALESCE(occupied.seats, 0) AS occupied'), db.raw('COALESCE(occupied.assigned, 0) AS assigned'))
    .orderBy('pool.id');
  return rows.map(row => {
    const metrics = calculateLicenseSeatMetrics(row.purchased, row.occupied);
    const assignedSeats = Number(row.assigned);
    return {
      poolId: Number(row.poolId), subscriptionId: Number(row.subscriptionId), subscriptionName: row.subscriptionName,
      responsibleManagerUserId: row.responsibleManagerUserId == null ? null : Number(row.responsibleManagerUserId),
      purchasedSeats: metrics.totalPurchased, assignedSeats,
      pendingReservations: metrics.totalAllocated - assignedSeats, occupiedSeats: metrics.totalAllocated,
      availableSeats: metrics.totalAvailable, utilizationPercentage: metrics.utilizationPercentage,
      unusedCapacityPercentage: metrics.unallocatedPercentage,
    };
  });
}

module.exports = {
  calculateLicenseSeatMetrics, occupiedLicenseSeats, readOperationalLicenseMetrics, readOperationalPoolMetrics,
};
