import { AuthError, newAuthToken } from './auth.service';
import { cookieSettings, readSessionCookie, type AuthHttpOptions } from './auth.http';
import { validateChangePassword, validateLoginInput, validateResetPassword } from './auth.validation';
import type { Request, RequestHandler } from 'express';

export function createAuthController({ service, secureCookies }: AuthHttpOptions) {
  const cookies = cookieSettings(secureCookies);
  const tokenFrom = (request: Request) => readSessionCookie(request, cookies.session);

  const csrf: RequestHandler = (_request, response) => {
    const csrfToken = newAuthToken();
    response.cookie(cookies.csrf, csrfToken, { ...cookies.options, maxAge: 30 * 60_000 });
    response.json({ csrfToken });
  };

  const login: RequestHandler = async (request, response) => {
    const { email, password } = validateLoginInput(request.body);
    const { token, expiresAt, user, passwordChangeRequired } = await service.login(email, password);
    response.cookie(cookies.session, token, { ...cookies.options, expires: expiresAt });
    response.json({ user, passwordChangeRequired });
  };

  const me: RequestHandler = async (request, response) => {
    const session = await service.getSession(tokenFrom(request));
    if (!session) throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
    const { user, passwordChangeRequired } = session;
    response.json({ user, passwordChangeRequired });
  };

  const logout: RequestHandler = async (request, response) => {
    await service.logout(tokenFrom(request));
    response.clearCookie(cookies.session, cookies.options);
    response.json({ message: 'Signed out.' });
  };

  const changePassword: RequestHandler = async (request, response) => {
    const token = tokenFrom(request);
    if (!token) throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
    await service.changePassword(token, validateChangePassword(request.body));
    response.clearCookie(cookies.session, cookies.options);
    response.json({ message: 'Password changed. Sign in with your new password.' });
  };

  const forgotPassword: RequestHandler = (_request, response) => {
    response.status(202).json({ message: 'Contact the local operator for password recovery.' });
  };

  const resetPassword: RequestHandler = async (request, response) => {
    const { token, password } = validateResetPassword(request.body);
    await service.resetPassword(token, password);
    response.clearCookie(cookies.session, cookies.options);
    response.json({ message: 'Password reset. Sign in with your new password.' });
  };
  return { csrf, login, me, logout, changePassword, forgotPassword, resetPassword };
}
