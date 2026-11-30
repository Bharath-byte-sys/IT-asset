'use strict';

const { timingSafeEqual } = require("node:crypto");
const { AuthError, LOCAL_SESSION_PREFIXES } = require("./auth.service.js");
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SESSION_PREFIXES = Object.values(LOCAL_SESSION_PREFIXES);
const cookiePrefixes = { demo: 'iam_demo_', 'dashboard-fixture': 'iam_dashboard_fixture_' };
function cookieSettings(secure, namespace) {
    if (namespace !== undefined && !Object.hasOwn(cookiePrefixes, namespace)) {
        throw new TypeError('Unsupported authentication cookie namespace.');
    }
    const prefix = (secure ? '__Host-' : '') + (namespace === undefined ? 'iam_' : cookiePrefixes[namespace]);
    const options = {
        secure, httpOnly: true, sameSite: 'strict', path: secure ? '/' : '/api/v1',
    };
    return { session: prefix + 'session', csrf: prefix + 'csrf', options };
}
function readSessionCookie(request, name) {
    return readOpaqueCookie(request, name, SESSION_PREFIXES);
}
function readOpaqueCookie(request, name, prefixes = []) {
    let token;
    for (const entry of (request.headers.cookie ?? '').split(';')) {
        const [key, value] = entry.trim().split('=', 2);
        if (key !== name)
            continue;
        if (token || !value)
            return undefined;
        const prefix = prefixes.find(candidate => value.startsWith(candidate));
        const randomPart = prefix ? value.slice(prefix.length) : value;
        if (!TOKEN.test(randomPart))
            return undefined;
        token = value;
    }
    return token;
}
function authOrigin(allowedOrigin, allowedMethods = 'GET, POST, OPTIONS', allowedHeaders = 'Content-Type, X-CSRF-Token') {
    return (request, response, next) => {
        response.set('Cache-Control', 'no-store');
        response.vary('Origin');
        const origin = request.get('Origin');
        if (origin && origin !== allowedOrigin) {
            next(new AuthError(403, 'ORIGIN_REJECTED', 'The request origin is not allowed.'));
            return;
        }
        if (origin) {
            response.set('Access-Control-Allow-Origin', allowedOrigin);
            response.set('Access-Control-Allow-Credentials', 'true');
        }
        if (request.method === 'OPTIONS') {
            response.set('Access-Control-Allow-Methods', allowedMethods);
            response.set('Access-Control-Allow-Headers', allowedHeaders);
            response.status(204).end();
            return;
        }
        next();
    };
}
function requireCsrf(allowedOrigin, cookieName) {
    return (request, _response, next) => {
        const cookie = readOpaqueCookie(request, cookieName);
        const token = request.get('X-CSRF-Token');
        if (request.get('Origin') !== allowedOrigin || !cookie || !token || !TOKEN.test(token)
            || !timingSafeEqual(Buffer.from(cookie), Buffer.from(token))) {
            next(new AuthError(403, 'CSRF_REJECTED', 'Request verification failed.'));
            return;
        }
        next();
    };
}

module.exports = {
  cookieSettings,
  readSessionCookie,
  authOrigin,
  requireCsrf,
};
