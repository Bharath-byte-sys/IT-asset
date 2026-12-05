import { AuthError } from './auth.service';

function invalidRequest(): never {
  throw new AuthError(400, 'INVALID_REQUEST', 'The request contains invalid fields.');
}

function fields(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalidRequest();
  return input as Record<string, unknown>;
}

function stringValue(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length === 0 || value.length > limit) return invalidRequest();
  return value;
}

export function validateLoginInput(input: unknown) {
  const body = fields(input);
  const email = stringValue(body.email, 254).trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) return invalidRequest();
  return { email, password: stringValue(body.password, 512) };
}

export function validateChangePassword(input: unknown) {
  return stringValue(fields(input).newPassword, 512);
}

export function validateResetPassword(input: unknown) {
  const body = fields(input);
  const token = stringValue(body.token, 43);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return invalidRequest();
  return { token, password: stringValue(body.password, 512) };
}
