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

function buildDailySeatUsage({ first, last, allocations, events, memberships }) {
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
    const employee = historyByEmployee.get(allocation.employeeId) ?? [];
    for (let day = start; day <= end; day++) {
      const seats = dailySeats.get(day);
      const key = [allocation.poolId, allocation.seatNumber].join(':');
      if (seats.has(key)) {
        seats.set(key, { status: 'unknown' });
        continue;
      }
      let status = timeline.initial;
      if (status === 'pending' && day >= timeline.activationDay) status = 'allocated';
      if (status === 'allocated' && day < timeline.assignedFrom) status = 'unknown';
      const matches = status === 'allocated' ? employee.filter(period => period.from <= day && day < period.until) : [];
      const organization = matches.length === 1 ? matches[0] : null;
      seats.set(key, { status, organization });
    }
  }

  const dailyUsage = new Map();
  for (const [day, seats] of dailySeats) {
    const usage = { pending: 0, unknown: 0, allocated: [], ambiguous: false };
    const assigned = new Map();
    for (const { status, organization } of seats.values()) {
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
    dailyUsage.set(day, usage);
  }
  return dailyUsage;
}

module.exports = { buildDailySeatUsage };
