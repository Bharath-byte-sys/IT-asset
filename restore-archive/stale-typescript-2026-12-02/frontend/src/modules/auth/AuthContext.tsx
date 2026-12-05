import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../../api/client';
import { authMode, authService } from '../../services/auth.service';
import type { ChangePasswordRequest, LoginPreviewResponse, LoginRequest, LoginResponse, MeResponse } from '../../types/auth';

type SessionState =
  | { status: 'checking'; session: null }
  | { status: 'error'; session: null; message: string; accessDenied: boolean }
  | { status: 'ready'; session: MeResponse | null; passwordChanged?: boolean; sessionExpired?: boolean };

type AuthContextValue = SessionState & {
  login(request: LoginRequest): Promise<LoginResponse | LoginPreviewResponse>;
  logout(): Promise<void>;
  changePassword(request: ChangePasswordRequest): Promise<void>;
  clearSession(reason?: 'expired'): void;
  checkSession(): void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({
    status: authMode === 'mock' ? 'ready' : 'checking',
    session: null,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (authMode === 'mock') return;
    const controller = new AbortController();
    void authService.me(controller.signal).then(
      (session) => {
        if (!controller.signal.aborted) setState({ status: 'ready', session });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : 'The session could not be checked.';
        const accessDenied = error instanceof ApiError && error.status === 403;
        setState({ status: 'error', session: null, message, accessDenied });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const checkSession = useCallback(() => {
    setState({ status: 'checking', session: null });
    setAttempt((current) => current + 1);
  }, []);

  const clearSession = useCallback((reason?: 'expired') => {
    setState({ status: 'ready', session: null, sessionExpired: reason === 'expired' });
  }, []);

  async function login(request: LoginRequest) {
    const result = await authService.login(request);
    if (!('kind' in result)) setState({ status: 'ready', session: result });
    return result;
  }

  async function logout() {
    await authService.logout();
    clearSession();
  }

  async function changePassword(request: ChangePasswordRequest) {
    try {
      await authService.changePassword(request);
      setState({ status: 'ready', session: null, passwordChanged: true });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) clearSession('expired');
      throw error;
    }
  }

  return (
    <AuthContext.Provider value={{ ...state, login, logout, changePassword, clearSession, checkSession }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth must be used within AuthProvider.');
  return auth;
}
