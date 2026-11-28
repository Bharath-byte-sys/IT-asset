'use strict';

const PASSWORD_RESET_LIFETIME_SECONDS = 15 * 60;

function createPasswordResetLinkBuilder(frontendOrigin) {
    const origin = new URL(frontendOrigin);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
    if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) {
        throw new Error('Password recovery requires an HTTPS frontend origin outside local development.');
    }
    return (token) => {
        const link = new URL('/reset-password', origin.origin);
        // Fragments stay out of the HTTP request and its referrer.
        link.hash = 'token=' + encodeURIComponent(token);
        return link.href;
    };
}

module.exports = { PASSWORD_RESET_LIFETIME_SECONDS, createPasswordResetLinkBuilder };
