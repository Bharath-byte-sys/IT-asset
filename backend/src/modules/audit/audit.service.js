'use strict';

const { isIP } = require('node:net');
const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { readAuditQuery } = require('./audit.validation.js');

const sensitiveKey = /(?:password|passphrase|password_hash|token|secret|session|cookie|authorization|api[_-]?key|private[_-]?key|credential)/i;
const namePattern = /^[A-Za-z0-9_.:-]{1,80}$/;
const sortColumns = {
  id: 'a.id', userName: 'e.full_name', module: 'a.module', action: 'a.action',
  recordId: 'a.record_id', occurredAt: 'a.occurred_at', remarks: 'a.remarks',
};

function redactAuditValues(value, seen = new WeakSet()) {
  if (value == null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[REDACTED_CIRCULAR]';
  seen.add(value);
  if (Array.isArray(value)) return value.map(item => redactAuditValues(item, seen));
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, sensitiveKey.test(key) ? '[REDACTED]' : redactAuditValues(item, seen)]));
}

function json(value) {
  return value == null ? null : JSON.stringify(redactAuditValues(value));
}

function identifier(value, name, { nullable = false } = {}) {
  if (value == null && nullable) return null;
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
    throw new TypeError(name + ' must be a positive integer.');
  }
  return Number(value);
}

function eventName(value, name) {
  if (typeof value !== 'string' || !namePattern.test(value)) throw new TypeError(name + ' is invalid.');
  return value;
}

function safeRemarks(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new TypeError('Audit remarks must be text.');
  return value.trim().slice(0, 255) || null;
}

async function writeAuditEvent(db, {
  actorUserId, action, module, recordId = null, previousValues = null, newValues = null,
  occurredAt, ipAddress = null, remarks = null, approvalHistoryId = null,
}) {
  const entry = {
    actor_user_id: identifier(actorUserId, 'Audit actor', { nullable: true }),
    module: eventName(module, 'Audit module'), action: eventName(action, 'Audit action'),
    record_id: identifier(recordId, 'Audit record', { nullable: true }),
    previous_values: json(previousValues), new_values: json(newValues),
    // Audit times are read and shown as UTC, so do not use the database session's local time.
    occurred_at: occurredAt ?? db.raw('UTC_TIMESTAMP(3)'),
    ip_address: typeof ipAddress === 'string' && isIP(ipAddress) ? ipAddress : null,
    remarks: safeRemarks(remarks),
    approval_history_id: identifier(approvalHistoryId, 'Approval history', { nullable: true }),
  };
  const [id] = await db('audit_logs').insert(entry);
  return String(id);
}

function parsedJson(value) {
  if (value == null || typeof value === 'object') return value ?? null;
  try { return JSON.parse(value); } catch { return null; }
}

function instant(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value).replace(' ', 'T').replace(/(\.\d{3})\d*$/, '$1') + (String(value).includes('Z') ? '' : 'Z');
}

function publicRow(row) {
  return {
    id: String(row.id), userId: row.userId == null ? null : String(row.userId),
    userName: row.userName ?? 'System', module: row.module, action: row.action,
    recordId: row.recordId == null ? null : String(row.recordId), occurredAt: instant(row.occurredAt),
    remarks: row.remarks ?? null, previousValues: parsedJson(row.previousValues),
    newValues: parsedJson(row.newValues), ipAddress: row.ipAddress ?? null,
  };
}

function auditQuery(db) {
  return db('audit_logs as a')
    .leftJoin('users as u', 'u.id', 'a.actor_user_id')
    .leftJoin('employees as e', 'e.id', 'u.employee_id');
}

function applyFilters(builder, filters) {
  if (filters.userId) builder.where('a.actor_user_id', filters.userId);
  if (filters.module) builder.where('a.module', filters.module);
  if (filters.action) builder.where('a.action', filters.action);
  if (filters.from) builder.where('a.occurred_at', '>=', filters.from + ' 00:00:00.000');
  if (filters.to) builder.where('a.occurred_at', '<', dbDayAfter(builder.client, filters.to));
  if (filters.q) {
    const escaped = filters.q.replace(/[\\%_]/g, '\\$&');
    builder.where(group => group.where('a.module', 'like', '%' + escaped + '%')
      .orWhere('a.action', 'like', '%' + escaped + '%')
      .orWhere('a.remarks', 'like', '%' + escaped + '%')
      .orWhere('e.full_name', 'like', '%' + escaped + '%')
      .orWhere('e.employee_code', 'like', '%' + escaped + '%')
      .orWhereRaw('CAST(a.record_id AS CHAR) LIKE ? ESCAPE \'\\\\\'', ['%' + escaped + '%']));
  }
  return builder;
}

function dbDayAfter(client, date) {
  return client.raw('DATE_ADD(?, INTERVAL 1 DAY)', [date]);
}

async function readRows(db, filters, { all = false } = {}) {
  const query = applyFilters(auditQuery(db), filters)
    .select('a.id', 'a.actor_user_id as userId', 'e.full_name as userName', 'a.module', 'a.action',
      'a.record_id as recordId', 'a.occurred_at as occurredAt', 'a.remarks',
      'a.previous_values as previousValues', 'a.new_values as newValues', 'a.ip_address as ipAddress')
    .orderBy(sortColumns[filters.sort], filters.direction).orderBy('a.id', filters.direction);
  if (!all) query.limit(filters.pageSize).offset((filters.page - 1) * filters.pageSize);
  return (await query).map(publicRow);
}

async function filterOptions(db) {
  const [users, modules, actions] = await Promise.all([
    db('audit_logs as a').join('users as u', 'u.id', 'a.actor_user_id').join('employees as e', 'e.id', 'u.employee_id')
      .distinct('u.id', 'e.full_name as name').orderBy('e.full_name').orderBy('u.id'),
    db('audit_logs').distinct('module').orderBy('module'),
    db('audit_logs').distinct('action').orderBy('action'),
  ]);
  return { users: users.map(row => ({ id: String(row.id), name: row.name })),
    modules: modules.map(row => row.module), actions: actions.map(row => row.action) };
}

function createAuditService({ database = getDatabase } = {}) {
  async function read(work) {
    try { return await database().transaction(work, { readOnly: true }); }
    catch (error) {
      if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error?.code)) {
        throw new AuthError(503, 'AUDIT_LOG_UNAVAILABLE', 'Audit records are unavailable.');
      }
      throw error;
    }
  }
  return {
    async list(query) {
      const filters = readAuditQuery(query);
      return read(async db => {
        const countQuery = applyFilters(auditQuery(db), filters).count({ total: 'a.id' }).first();
        const [count, options] = await Promise.all([countQuery, filterOptions(db)]);
        const total = Number(count.total);
        const totalPages = Math.max(1, Math.ceil(total / filters.pageSize));
        const page = Math.min(filters.page, totalPages);
        const items = await readRows(db, { ...filters, page });
        return { items, filterOptions: options,
          pagination: { page, pageSize: filters.pageSize, total, totalPages } };
      });
    },
    async exportRows(query) {
      const filters = readAuditQuery(query, { exporting: true });
      return read(db => readRows(db, filters, { all: true }));
    },
  };
}

module.exports = { createAuditService, writeAuditEvent, redactAuditValues };
