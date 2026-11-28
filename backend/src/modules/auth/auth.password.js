'use strict';

const { Algorithm, hash, verify } = require("@node-rs/argon2");
const MIN_PASSWORD_LENGTH = 15;
const MAX_PASSWORD_LENGTH = 256;
function isPasswordInput(password) {
    return password.length > 0
        && password.length <= MAX_PASSWORD_LENGTH * 2
        && !/[\uD800-\uDFFF]/u.test(password)
        && Array.from(password.normalize('NFC')).length <= MAX_PASSWORD_LENGTH;
}
function hashPassword(password) {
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
async function verifyPassword(passwordHash, password) {
    if (!passwordHash.startsWith('$argon2id$') || !isPasswordInput(password)) {
        return false;
    }
    try {
        return await verify(passwordHash, password.normalize('NFC'));
    }
    catch {
        return false;
    }
}

module.exports = {
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  isPasswordInput,
  hashPassword,
  verifyPassword,
};
