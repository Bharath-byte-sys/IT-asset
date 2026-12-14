'use strict';

const { dayIndex } = require('./cost-calculation.service.js');

const infinity = Number.POSITIVE_INFINITY;
const occupancy = new Set(['allocated', 'pending']);

function classifyHistory(allocation, events) {
  let initial = 'unknown';
  let activationDay = infinity;
  for (const event of events) {
    const { eventType, previousStatus, newStatus } = event;
    if (eventType === 'activated' || (previousStatus === 'pending' && newStatus === 'allocated')) {
      activationDay = Math.min(activationDay, dayIndex(event.occurredDate));
      if (initial === 'unknown') initial = 'pending';
    } else if (initial === 'unknown' && previousStatus == null) {
      if (occupancy.has(newStatus)) initial = newStatus;
      else if (eventType === 'allocated') initial = 'allocated';
      else if (eventType === 'reserved') initial = 'pending';
    }
  }
  return {
    initial,
    activationDay,
    occupiedFrom: dayIndex(allocation.allocatedDate),
    assignedFrom: dayIndex(allocation.effectiveDate),
    occupiedUntil: Math.min(
      allocation.revokedDate == null ? infinity : dayIndex(allocation.revokedDate),
      allocation.expiryDate == null ? infinity : dayIndex(allocation.expiryDate) + 1,
    ),
  };
}

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const list = groups.get(row[key]) ?? [];
    list.push(row);
    groups.set(row[key], list);
  }
  return groups;
}

function buildDailySeatUsage({ first, last, allocations, events, memberships, asOfDay }) {
  const eventsByAllocation = groupBy(events, 'allocationId');
  const historyByEmployee = groupBy(memberships.map(history => ({
    ...history,
    from: dayIndex(history.effectiveFrom),
    until: history.effectiveTo == null ? infinity : dayIndex(history.effectiveTo),
  })), 'employeeId');
  const dailySeats = new Map();
  for (let day = first; day <= last; day++) dailySeats.set(day, new Map());

  for (const allocation of allocations) {
    const timeline = classifyHistory(allocation, eventsByAllocation.get(allocation.id) ?? []);
    const start = Math.max(first, timeline.occupiedFrom);
    const end = Math.min(last, timeline.occupiedUntil - 1);
    // A recorded holder (a user saved on the subscription without an employee record) keeps the seat's own
    // department for every day it holds the seat.
    const holder = allocation.employeeId == null;
    const holderOrganization = holder && allocation.departmentId != null ? {
      departmentId: allocation.departmentId, departmentName: allocation.departmentName ?? null,
      divisionId: allocation.divisionId ?? null, divisionName: allocation.divisionName ?? null,
      buhId: allocation.buhId ?? null, buhName: allocation.buhName ?? null,
    } : null;
    const employee = holder ? [] : historyByEmployee.get(allocation.employeeId) ?? [];
    for (let day = start; day <= end; day++) {
      const seats = dailySeats.get(day);
      const key = [allocation.poolId, allocation.seatNumber].join(':');
      if (seats.has(key)) {
        seats.set(key, { status: 'unknown', poolId: allocation.poolId });
        continue;
      }
      let status = timeline.initial;
      if (status === 'pending' && day >= timeline.activationDay) status = 'allocated';
      if (day === asOfDay && occupancy.has(allocation.currentStatus)) status = allocation.currentStatus;
      if (status === 'allocated' && day < timeline.assignedFrom) status = 'unknown';
      const matches = status === 'allocated' ? employee.filter(period => period.from <= day && day < period.until) : [];
      const organization = holder ? (status === 'allocated' ? holderOrganization : null)
        : matches.length === 1 ? matches[0] : null;
      seats.set(key, { status, organization, poolId: allocation.poolId });
    }
  }

  const dailyUsage = new Map();
  for (const [day, seats] of dailySeats) {
    const allSeats = [...seats.values()];
    const byPool = new Map([...groupBy(allSeats, 'poolId')].map(([poolId, rows]) => [poolId, summarize(rows)]));
    dailyUsage.set(day, { ...combineSeatUsage(byPool.values()), byPool });
  }
  return dailyUsage;
}

function summarize(seats) {
  const usage = { pending: 0, unknown: 0, allocated: [], ambiguous: false };
  const assigned = new Map();
  for (const { status, organization } of seats) {
    if (status === 'pending') usage.pending++;
    else if (status !== 'allocated') usage.unknown++;
    else {
      const key = organization ? [organization.departmentId, organization.divisionId, organization.buhId].join(':') : '';
      const row = assigned.get(key);
      assigned.set(key, { organization, count: (row?.count ?? 0) + 1 });
    }
  }
  usage.ambiguous = usage.unknown > 0;
  usage.allocated = [...assigned.values()];
  return usage;
}

function combineSeatUsage(usages) {
  const combined = { allocated: [], pending: 0, unknown: 0, ambiguous: false };
  for (const usage of usages) {
    if (!usage) continue;
    combined.allocated.push(...usage.allocated);
    combined.pending += usage.pending;
    combined.unknown += usage.unknown;
    combined.ambiguous ||= usage.ambiguous;
  }
  return combined;
}

function poolStateOn(pool, date, mutations) {
  if (pool.updatedDate <= date) {
    return { status: pool.status, purchased: Number(pool.purchased), capacitySource: 'saved_pool' };
  }

  // Rewind only dated, linked changes beginning at the pool's last saved update.
  if (pool.status !== 'active' || mutations[0]?.recordedDate !== pool.updatedDate) {
    return { status: 'unverified', purchased: null, capacitySource: null };
  }
  let expected = Number(pool.purchased);
  for (const change of mutations) {
    if (change.after !== expected) break;
    if (date >= change.effectiveFrom) {
      return { status: 'active', purchased: expected, capacitySource: change.source };
    }
    if (change.previousFrom <= date && date <= change.previousTo) {
      return { status: 'active', purchased: change.before, capacitySource: change.source };
    }
    expected = change.before;
  }
  return { status: 'unverified', purchased: null, capacitySource: null };
}

function buildDatedPoolStates({ first, last, pools, mutationsByPool }) {
  const byDay = new Map();
  for (let day = first; day <= last; day++) {
    const date = new Date(day * 86400000).toISOString().slice(0, 10);
    const recorded = pools.filter(pool => pool.createdDate <= date);
    if (pools.length && !recorded.length) continue;
    const states = recorded.map(pool => ({ poolId: pool.poolId, licenseType: pool.licenseType,
      ...poolStateOn(pool, date, mutationsByPool.get(pool.poolId) ?? []) }))
      .filter(pool => pool.status !== 'inactive');
    byDay.set(day, states);
  }
  return byDay;
}

module.exports = { buildDailySeatUsage, buildDatedPoolStates, combineSeatUsage };
