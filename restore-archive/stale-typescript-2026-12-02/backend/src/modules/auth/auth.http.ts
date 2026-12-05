import { timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Request, RequestHandler } from 'express';
import { AuthError, DEVELOPMENT_SESSION_PREFIX, type createAuthService } from './auth.service';

export interface AuthHttpOptions {
  enabled: boolean;
  origin: string;
  secureCookies: boolean;
  service: ReturnType<typeof createAuthService>;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function cookieSettings(secure: boolean) {
  const prefix = secure ? '__Host-' : '';
  const options: CookieOptions = {
    secure, httpOnly: true, sameSite: 'strict', path: secure ? '/' : '/api/v1',
  };
  return { session: prefix + 'iam_session', csrf: prefix + 'iam_csrf', options };
}

export function readSessionCookie(request: Request, name: string): string | undefined {
  return readOpaqueCookie(request, name, DEVELOPMENT_SESSION_PREFIX);
}

function readOpaqueCookie(request: Request, name: string, optionalPrefix?: string): string | undefined {
  let token: string | undefined;
  for (const entry of (request.headers.cookie ?? '').split(';')) {
    const [key, value] = entry.trim().split('=', 2);
    if (key !== name) continue;
    if (token || !value) return undefined;
    const randomPart = optionalPrefix && value.startsWith(optionalPrefix) ? value.slice(optionalPrefix.length) : value;
    if (!TOKEN.test(randomPart)) return undefined;
    token = value;
  }
  return token;
}

export function authOrigin(allowedOrigin: string): RequestHandler {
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
      response.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.set('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token');
      response.status(204).end();
      return;
    }
    next();
  };
}

export function requireCsrf(allowedOrigin: string, cookieName: string): RequestHandler {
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
