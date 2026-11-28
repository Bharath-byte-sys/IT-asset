export function validateEmail(email) {
    if (!email.trim())
        return 'Enter your official email.';
    if (email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
        return 'Enter a valid email address.';
}
const MIN_PASSWORD_LENGTH = 15;
const MAX_PASSWORD_LENGTH = 256;
export const passwordLengthMessage = `Use ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.`;

export function validateNewPassword(password) {
    if (!password.trim())
        return 'Enter a new password.';
    const length = Array.from(password.normalize('NFC')).length;
    if (length < MIN_PASSWORD_LENGTH || length > MAX_PASSWORD_LENGTH)
        return passwordLengthMessage;
}

export function validatePassword(password) {
    // Passwords are deliberately never trimmed or normalized.
    if (password.length === 0)
        return 'Enter your password.';
}
