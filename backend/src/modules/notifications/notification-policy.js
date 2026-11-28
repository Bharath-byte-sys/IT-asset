'use strict';

const { AuthError } = require('../auth/auth.service.js');

const settingKey = 'notification_policy';
const defaults = Object.freeze({
  renewalReminderDays: Object.freeze([60, 30, 15, 7]),
  paymentReminderDays: null,
  unusedCapacityThresholdPercent: null,
  dailyScheduleUtc: '00:15',
  weeklyScheduleUtc: Object.freeze({ day: 'monday', time: '00:45' }),
});
const weekDays = Object.freeze(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']);

function invalid(message) {
  return new AuthError(400, 'INVALID_NOTIFICATION_SETTINGS', message);
}

function parsedJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function requirements(policy) {
  const missing = [];
  if (policy.paymentReminderDays == null) {
    missing.push({ key: 'paymentReminderDays', message: 'Configure the unpaid-invoice reminder period before payment reminders can run.' });
  }
  if (policy.unusedCapacityThresholdPercent == null) {
    missing.push({ key: 'unusedCapacityThresholdPercent', message: 'Configure an authorized unused-capacity threshold before weekly alerts can run.' });
  }
  return {
    paymentReminderConfigured: policy.paymentReminderDays != null,
    unusedCapacityConfigured: policy.unusedCapacityThresholdPercent != null,
    missing,
  };
}

function time(value, label) {
  if (typeof value !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(value)) {
    throw invalid('Enter ' + label + ' as a UTC time in HH:mm format.');
  }
  return value;
}

function optionalInteger(value, minimum, maximum, label) {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalid('Enter ' + label + ' from ' + minimum + ' to ' + maximum + ', or leave it unconfigured.');
  }
  return value;
}

function optionalPercentage(value) {
  if (value === null) return null;
  const number = typeof value === 'string' && /^(?:0|[1-9][0-9]?|100)(?:\.[0-9]{1,2})?$/u.test(value)
    ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > 100 ||
      Math.round(number * 100) !== number * 100) {
    throw invalid('Enter an unused-capacity threshold from 0 to 100 with at most two decimal places, or leave it unconfigured.');
  }
  return number;
}

function reminderDays(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12 ||
      value.some(day => !Number.isInteger(day) || day < 1 || day > 730)) {
    throw invalid('Configure one to twelve renewal reminder days from 1 to 730.');
  }
  const unique = [...new Set(value)].sort((a, b) => b - a);
  if (unique.length !== value.length) throw invalid('Renewal reminder days must be unique.');
  return unique;
}

function readPolicyInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Send notification settings as an object.');
  const fields = new Set([
    'renewalReminderDays', 'paymentReminderDays', 'unusedCapacityThresholdPercent',
    'dailyScheduleUtc', 'weeklyScheduleUtc', 'expectedRevision',
  ]);
  if (Object.keys(body).some(key => !fields.has(key)) || !Object.hasOwn(body, 'expectedRevision')) {
    throw invalid('Use the supported notification settings fields.');
  }
  const expectedRevision = body.expectedRevision;
  if (expectedRevision !== null && (!Number.isInteger(expectedRevision) || expectedRevision < 1)) {
    throw invalid('Reload notification settings before saving.');
  }
  if (!body.weeklyScheduleUtc || typeof body.weeklyScheduleUtc !== 'object' || Array.isArray(body.weeklyScheduleUtc) ||
      Object.keys(body.weeklyScheduleUtc).some(key => !['day', 'time'].includes(key))) {
    throw invalid('Choose the weekly UTC day and time.');
  }
  const day = String(body.weeklyScheduleUtc.day ?? '').toLowerCase();
  if (!weekDays.includes(day)) throw invalid('Choose a valid weekly UTC day.');
  return {
    expectedRevision,
    policy: {
      renewalReminderDays: reminderDays(body.renewalReminderDays),
      paymentReminderDays: optionalInteger(body.paymentReminderDays, 1, 365, 'payment reminder period'),
      unusedCapacityThresholdPercent: optionalPercentage(body.unusedCapacityThresholdPercent),
      dailyScheduleUtc: time(body.dailyScheduleUtc, 'the daily schedule'),
      weeklyScheduleUtc: { day, time: time(body.weeklyScheduleUtc.time, 'the weekly schedule') },
    },
  };
}

function normalizeSavedPolicy(value) {
  try {
    const saved = parsedJson(value);
    return readPolicyInput({ ...saved, expectedRevision: null }).policy;
  } catch {
    throw new AuthError(503, 'NOTIFICATION_POLICY_INVALID', 'Notification settings are invalid. Ask an IT Admin to review them.');
  }
}

async function readNotificationPolicy(db, { lock = false } = {}) {
  const query = db('app_settings').where('setting_key', settingKey).first('setting_value', 'revision', 'updated_at');
  const row = await (lock ? query.forUpdate() : query);
  const policy = row ? normalizeSavedPolicy(row.setting_value) : {
    ...defaults, renewalReminderDays: [...defaults.renewalReminderDays], weeklyScheduleUtc: { ...defaults.weeklyScheduleUtc },
  };
  return { ...policy, revision: row ? Number(row.revision) : null, configuration: requirements(policy) };
}

module.exports = {
  settingKey, defaults, weekDays, readPolicyInput, readNotificationPolicy, requirements,
};
