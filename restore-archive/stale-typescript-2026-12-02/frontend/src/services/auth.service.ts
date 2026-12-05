import { authApi } from '../api/auth.api';
import { ApiError } from '../api/client';
import { authMock } from '../mocks/auth.mock';
import type { AuthService } from '../types/auth';

function configuredMode() {
  return import.meta.env.VITE_AUTH_MODE || 'api';
}

const liveService: AuthService = {
  login: authApi.login,
  async me(signal) {
    try {
      return await authApi.me(signal);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  async logout() {
    await authApi.logout();
  },
  async changePassword(request) {
    await authApi.changePassword(request);
  },
  forgotPassword: authApi.forgotPassword,
  resetPassword: authApi.resetPassword,
};

const previewUnavailable = async (): Promise<never> => {
  throw new Error('This action requires a live session.');
};

const previewService: AuthService = {
  ...authMock,
  async me() { return null; },
  logout: previewUnavailable,
  changePassword: previewUnavailable,
  resetPassword: previewUnavailable,
};

export function createAuthService(mode = configuredMode()): AuthService {
  if (mode === 'api') return liveService;
  if (mode === 'mock') return previewService;
  const unavailable = async (): Promise<never> => {
    throw new Error('Unknown authentication mode. Set VITE_AUTH_MODE to api or mock.');
  };
  return {
    login: unavailable,
    me: unavailable,
    logout: unavailable,
    changePassword: unavailable,
    forgotPassword: unavailable,
    resetPassword: unavailable,
  };
}

export const authMode = configuredMode();
export const authService = createAuthService(authMode);
