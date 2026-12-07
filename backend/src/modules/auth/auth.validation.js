'use strict';

const { AuthError } = require("./auth.service.js");
function invalidRequest() {
    throw new AuthError(400, 'INVALID_REQUEST', 'The request contains invalid fields.');
}
function fields(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return invalidRequest();
    return input;
}
function stringValue(value, limit) {
    if (typeof value !== 'string' || value.length === 0 || value.length > limit)
        return invalidRequest();
    return value;
}
function validateEmail(value) {
    const email = stringValue(value, 254).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))
        return invalidRequest();
    return email;
}
function validateLoginInput(input) {
    const body = fields(input);
    if (body.purpose !== undefined && !['login', 'password-change'].includes(body.purpose))
        return invalidRequest();
    return { email: validateEmail(body.email), password: stringValue(body.password, 512), purpose: body.purpose ?? 'login' };
}
function validateForgotPassword(input) {
    return validateEmail(fields(input).email);
}
function validateChangePassword(input) {
    return stringValue(fields(input).newPassword, 512);
}
function validateCredentialPasswordChange(input) {
    const body = fields(input);
    const email = validateEmail(body.email);
    const oldPassword = stringValue(body.oldPassword, 512);
    const newPassword = stringValue(body.newPassword, 512);
    const confirmPassword = stringValue(body.confirmPassword, 512);
    if (newPassword !== confirmPassword)
        throw new AuthError(400, 'PASSWORD_CONFIRMATION_MISMATCH', 'The new passwords do not match.');
    return { email, oldPassword, newPassword };
}
function validateResetPassword(input) {
    const body = fields(input);
    const token = stringValue(body.token, 43);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
        return invalidRequest();
    return { token, password: stringValue(body.password, 512) };
}

module.exports = {
  validateLoginInput,
  validateChangePassword,
  validateCredentialPasswordChange,
  validateForgotPassword,
  validateResetPassword,
};
