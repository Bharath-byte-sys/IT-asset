'use strict';

// Turns the users already recorded on each subscription (its source entries) into license seats, so License Pools,
// Allocations and Cost Allocation all show them as assigned.
// - A source entry whose email matches an active employee becomes a normal employee seat.
// - Any other entry (SIM number, shared mailbox, account) becomes a recorded-holder seat with the entry's department.
// - "Org / Org" entries are organization-wide, not users, and are skipped.
// - A subscription is skipped when its users do not fit the purchased seats (raise the seats first).
// Requires migration 20261214000001. Dry run by default; --apply writes, with an audit event per change.
//
//   node src/scripts/import-recorded-license-holders.js [--database NAME] [--actor 1]
//     [--alias "Geek Resources|HR=12"]... [--revoke-allocation 634]... [--close-rules 39,40]
//     [--backup-dir DIR] [--apply]
const fs = require('node:fs');
const path = require('node:path');
const knex = require('knex');
const { readDatabaseConfig } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { writeAuditEvent } = require('../modules/audit/audit.service.js');
const { demoCondition } = require('../modules/finance/financial-read.service.js');
const { detectFinancialDataClass } = require('../modules/finance/financial-data-class.js');
const { entriesOf, loadOrganization } = require('../modules/cost-allocation/subscription-user-allocation.js');

function readArgs(argv) {
  const args = { apply: false, actor: 1, aliases: [], revoke: [], closeRules: [], database: null, backupDir: null };
  for (let index = 0; index < argv.length; index++) {
    const name = argv[index];
    const value = () => {
      const next = argv[++index];
      if (next == null) throw new Error(name + ' needs a value.');
      return next;
    };
    if (name === '--apply') args.apply = true;
    else if (name === '--actor') args.actor = Number(value());
    else if (name === '--database') args.database = value();
    else if (name === '--backup-dir') args.backupDir = value();
    else if (name === '--revoke-allocation') args.revoke.push(Number(value()));
    else if (name === '--close-rules') args.closeRules.push(...value().split(',').map(Number));
    else if (name === '--alias') {
      const match = /^(.+)\|(.+)=(\d+)$/u.exec(value());
      if (!match) throw new Error('Use --alias "Division|Department=departmentId".');
      args.aliases.push({ division: match[1].trim(), department: match[2].trim(), departmentId: Number(match[3]) });
    } else throw new Error('Unknown option ' + name);
  }
  return args;
}

const key = value => String(value ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();
const email = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(String(value ?? '').trim()) ? String(value).trim().toLowerCase() : null;

async function candidates(db) {
  return db('subscriptions as s')
    .join('subscription_license_pools as pool', 'pool.subscription_id', 's.id')
    .join('license_types as lt', 'lt.id', 'pool.license_type_id')
    .where({ 's.status': 'active', 'pool.status': 'active', 'lt.status': 'active' })
    .whereRaw('NOT ??', [demoCondition(db)])
    .whereExists(db('subscription_license_pools as only').whereColumn('only.subscription_id', 's.id')
      .where('only.status', 'active').groupBy('only.subscription_id').havingRaw('COUNT(*) = 1').select(db.raw('1')))
    .select('s.id', 's.subscription_name as name', 's.internal_notes as internalNotes', 'pool.id as poolId',
      'pool.purchased_quantity as purchased',
      db.raw("(SELECT DATE_FORMAT(MIN(t.start_date), '%Y-%m-%d') FROM subscription_terms t WHERE t.subscription_id = s.id " +
        "AND TRIM(t.status) = 'current' AND t.data_class = 'official') AS termStart"),
      db.raw("DATE_FORMAT(pool.created_at, '%Y-%m-%d') AS poolCreated"))
    .orderBy('s.id');
}

async function plan(db, { aliases }) {
  const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
  const baseMatch = await loadOrganization(db);
  const departments = new Map((await db('departments as d').leftJoin('divisions as v', 'v.id', 'd.division_id')
    .select('d.id', 'd.department_name as departmentName', 'v.id as divisionId', 'v.division_name as divisionName'))
    .map(row => [Number(row.id), row]));
  const match = entry => {
    const alias = aliases.find(item => key(item.division) === key(entry.division) && key(item.department) === key(entry.department));
    if (alias && entry.departmentId == null) {
      const department = departments.get(alias.departmentId);
      if (!department) throw new Error('Alias department ' + alias.departmentId + ' does not exist.');
      return { department: { ...department, id: alias.departmentId }, alias: true };
    }
    return baseMatch(entry);
  };
  const employees = await db('employees').where('is_active', 1).whereNull('exit_date')
    .select('id', 'full_name as name', 'work_email as email');
  const byEmail = new Map();
  for (const employee of employees) {
    const address = email(employee.email);
    if (address) byEmail.set(address, [...(byEmail.get(address) ?? []), employee]);
  }

  const plans = [];
  for (const subscription of await candidates(db)) {
    const entries = entriesOf(subscription.internalNotes).filter(entry => match(entry).reason !== 'organization');
    if (!entries.length) continue;
    const open = await db('license_allocations').where('license_pool_id', subscription.poolId)
      .whereIn('status', ['allocated', 'pending']).select('id', 'employee_id as employeeId', 'seat_number as seat',
        ...(await db.schema.hasColumn('license_allocations', 'source_entry_key') ? ['source_entry_key as sourceKey'] : []));
    const seats = [];
    const skipped = [];
    for (const entry of entries) {
      const address = email(entry.identifier);
      const matches = address ? byEmail.get(address) ?? [] : [];
      const employee = matches.length === 1 ? matches[0] : null;
      if (open.some(row => row.sourceKey === entry.sourceKey)
          || (employee && open.some(row => Number(row.employeeId) === Number(employee.id)))) {
        skipped.push({ sourceKey: entry.sourceKey, reason: 'already assigned' });
        continue;
      }
      const organization = match(entry);
      seats.push({
        sourceKey: entry.sourceKey, employeeId: employee?.id ?? null, employeeName: employee?.name ?? null,
        holderLabel: employee ? null : String(entry.identifier ?? '').trim().slice(0, 150) || 'Source entry ' + entry.sourceKey,
        departmentId: employee ? null : organization.department?.id ?? null,
        divisionId: employee ? null : organization.department ? null : organization.reason === 'department_not_found'
          ? divisionIdFor(entry, departments) : null,
        departmentName: organization.department?.departmentName ?? null,
        sourceOrganization: [entry.division, entry.department].filter(Boolean).join(' / ') || null,
        alias: Boolean(organization.alias),
      });
    }
    // A seat cannot be held before its pool exists, so it starts at the later of the term start and the pool's creation.
    const start = [subscription.termStart, subscription.poolCreated].filter(Boolean).sort().at(-1) ?? today;
    const free = Number(subscription.purchased) - open.length;
    plans.push({ subscriptionId: Number(subscription.id), name: subscription.name, poolId: Number(subscription.poolId),
      purchased: Number(subscription.purchased), openSeats: open.length, start: start > today ? today : start,
      seats, skipped, fits: seats.length <= free, free });
  }
  return { today, plans };
}

// Division for an entry whose department has no match (its share is shown under the division, unattributed).
function divisionIdFor(entry, departments) {
  const division = [...departments.values()].find(row => key(row.divisionName) === key(entry.division));
  return division ? Number(division.divisionId) : null;
}

async function freeSeatNumbers(db, poolId, capacity, count) {
  const used = new Set((await db('license_allocations').where('license_pool_id', poolId).whereNotNull('active_seat_number')
    .pluck('active_seat_number')).map(Number));
  const numbers = [];
  for (let seat = 1; seat <= capacity && numbers.length < count; seat++) if (!used.has(seat)) numbers.push(seat);
  return numbers;
}

async function revokeAllocation(db, id, actor) {
  const row = await db('license_allocations').where('id', id).first('id', 'status', 'subscription_id', 'license_pool_id', 'employee_id').forUpdate();
  if (!row || !['allocated', 'pending'].includes(row.status)) throw new Error('Allocation ' + id + ' is not open.');
  // A test seat never held real usage: it ends when it started, so it does not overlap the recorded users' seats.
  await db('license_allocations').where('id', id).update({
    status: 'revoked', pending_deallocation: false, revoked_by_user_id: actor, revoked_at: db.raw('allocated_at'),
  });
  const remarks = 'Test allocation closed from its start date so the users recorded on the subscription hold the seats.';
  await db('license_allocation_history').insert({ license_allocation_id: id, event_type: 'revoked', actor_user_id: actor,
    remarks, previous_status: row.status, new_status: 'revoked' });
  await writeAuditEvent(db, { actorUserId: actor, module: 'licenses', action: 'license_revoked', recordId: id,
    previousValues: { allocationId: id, status: row.status }, newValues: { allocationId: id, status: 'revoked' }, remarks });
  return row;
}

async function closeRules(db, subscriptionIds, actor) {
  const closed = [];
  for (const subscriptionId of subscriptionIds) {
    const rows = await db('subscription_cost_allocation_rules').where('subscription_id', subscriptionId)
      .whereNull('effective_to').whereNotNull('rule_set_id').forUpdate();
    if (!rows.length) continue;
    const effectiveFrom = rows[0].effective_from;
    const day = effectiveFrom instanceof Date ? effectiveFrom.toISOString().slice(0, 10) : String(effectiveFrom).slice(0, 10);
    await db('subscription_cost_allocation_rules').where('subscription_id', subscriptionId).whereNull('effective_to')
      .whereNotNull('rule_set_id').update({ effective_to: day });
    await writeAuditEvent(db, { actorUserId: actor, module: 'cost_allocation', action: 'rule_closed', recordId: subscriptionId,
      previousValues: { ruleSetId: rows[0].rule_set_id, method: rows[0].allocation_method, effectiveFrom: day, effectiveTo: null,
        departments: rows.map(row => row.department_id) },
      newValues: { ruleSetId: rows[0].rule_set_id, effectiveTo: day, nextBasis: 'assigned_seats' },
      remarks: 'Placeholder rule closed; cost follows the seats of the users recorded on the subscription.' });
    closed.push({ subscriptionId, rows });
  }
  return closed;
}

async function importSeats(db, item, actor) {
  const numbers = await freeSeatNumbers(db, item.poolId, item.purchased, item.seats.length);
  const ids = [];
  for (const [index, seat] of item.seats.entries()) {
    const remarks = 'Recorded on the subscription (source entry ' + seat.sourceKey + ').';
    const [id] = await db('license_allocations').insert({
      license_pool_id: item.poolId, subscription_id: item.subscriptionId, employee_id: seat.employeeId,
      holder_label: seat.holderLabel, source_entry_key: seat.sourceKey, seat_number: numbers[index], is_exclusive: true,
      status: 'allocated', allocated_by_user_id: actor, effective_date: item.start,
      allocated_at: item.start + ' 00:00:00.000', notes: remarks,
      department_id: seat.departmentId, division_id: seat.departmentId ? null : seat.divisionId,
    });
    await db('license_allocation_history').insert({ license_allocation_id: id, event_type: 'allocated', actor_user_id: actor,
      remarks, previous_status: null, new_status: 'allocated' });
    await writeAuditEvent(db, { actorUserId: actor, module: 'licenses', action: 'license_allocated', recordId: id,
      previousValues: null, newValues: { allocationId: id, licensePoolId: item.poolId, subscriptionId: item.subscriptionId,
        employeeId: seat.employeeId, recordedHolder: seat.holderLabel != null, workbookSourceKey: seat.sourceKey,
        seatNumber: numbers[index], status: 'allocated', effectiveDate: item.start }, remarks });
    ids.push(id);
  }
  return ids;
}

function report({ plans }) {
  for (const item of plans) {
    const holders = item.seats.filter(seat => seat.holderLabel).length;
    console.log('#' + item.subscriptionId, item.name, '| seats', item.openSeats + '/' + item.purchased,
      '| to add', item.seats.length, '(' + (item.seats.length - holders) + ' employees, ' + holders + ' recorded holders)',
      item.fits ? '' : '| SKIPPED: needs ' + item.seats.length + ' seats, only ' + item.free + ' free', '| from', item.start);
    for (const seat of item.seats) {
      console.log('    ', seat.sourceKey, seat.employeeName ?? seat.holderLabel, '->',
        seat.employeeId ? 'employee department' : seat.departmentName ?? 'unattributed (' + (seat.sourceOrganization ?? 'no department') + ')',
        seat.alias ? '(alias)' : '');
    }
  }
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const environment = loadEnvironment();
  const config = readDatabaseConfig({ ...environment, DB_NAME: args.database ?? environment.DB_NAME });
  const db = knex(config);
  try {
    const [[{ name }]] = await db.raw('SELECT DATABASE() AS name');
    console.log((args.apply ? 'APPLY' : 'DRY RUN') + ' on database ' + name);
    if (!await db.schema.hasColumn('license_allocations', 'holder_label')) throw new Error('Run migration 20261214000001 first.');
    await detectFinancialDataClass(db);
    await db.transaction(async trx => {
      const backup = { database: name, at: new Date().toISOString(), revoked: [], closedRules: [], inserted: [] };
      for (const id of args.revoke) backup.revoked.push(await revokeAllocation(trx, id, args.actor));
      backup.closedRules = await closeRules(trx, args.closeRules, args.actor);
      const result = await plan(trx, args);
      report(result);
      for (const item of result.plans.filter(entry => entry.fits && entry.seats.length)) {
        backup.inserted.push({ subscriptionId: item.subscriptionId, allocationIds: await importSeats(trx, item, args.actor) });
      }
      console.log('Revoked', backup.revoked.length, '| closed rules on', backup.closedRules.length, 'subscriptions | seats added',
        backup.inserted.reduce((sum, item) => sum + item.allocationIds.length, 0));
      if (!args.apply) throw Object.assign(new Error('dry run'), { dryRun: true });
      if (args.backupDir) {
        fs.mkdirSync(args.backupDir, { recursive: true });
        fs.writeFileSync(path.join(args.backupDir, 'recorded-holder-import-' + name + '.json'), JSON.stringify(backup, null, 2));
      }
    });
    console.log('Committed.');
  } catch (error) {
    if (!error.dryRun) throw error;
    console.log('Dry run rolled back; nothing was saved.');
  } finally {
    await db.destroy();
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { plan, readArgs };
