import { Algorithm, hash, verify } from '@node-rs/argon2';

export const MIN_PASSWORD_LENGTH = 15;
export const MAX_PASSWORD_LENGTH = 256;

export function isPasswordInput(password: string): boolean {
  return password.length > 0
    && password.length <= MAX_PASSWORD_LENGTH * 2
    && !/[\uD800-\uDFFF]/u.test(password)
    && Array.from(password.normalize('NFC')).length <= MAX_PASSWORD_LENGTH;
}

export function hashPassword(password: string): Promise<string> {
  if (!isPasswordInput(password)) {
    throw new RangeError('Unsupported password input.');
  }
  return hash(password.normalize('NFC'), {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  if (!passwordHash.startsWith('$argon2id$') || !isPasswordInput(password)) {
    return false;
  }
  try {
    return await verify(passwordHash, password.normalize('NFC'));
  } catch {
    return false;
  }
}
