import { apiClient } from './client';
import type {
  ChangePasswordRequest, CsrfResponse, ForgotPasswordRequest, LoginRequest, LoginResponse,
  MeResponse, MessageResponse, ResetPasswordRequest,
} from '../types/auth';

async function mutate<T>(path: string, request: object): Promise<T> {
  const { data: { csrfToken } } = await apiClient.get<CsrfResponse>('/auth/csrf');
  const { data } = await apiClient.post<T>(path, request, { headers: { 'X-CSRF-Token': csrfToken } });
  return data;
}

export const authApi = {
  login(request: LoginRequest): Promise<LoginResponse> {
    return mutate('/auth/login', request);
  },
  async me(signal?: AbortSignal): Promise<MeResponse> {
    return (await apiClient.get<MeResponse>('/auth/me', { signal })).data;
  },
  logout(): Promise<MessageResponse> {
    return mutate('/auth/logout', {});
  },
  changePassword(request: ChangePasswordRequest): Promise<MessageResponse> {
    return mutate('/auth/change-password', request);
  },
  forgotPassword(request: ForgotPasswordRequest): Promise<MessageResponse> {
    return mutate('/auth/forgot-password', request);
  },
  resetPassword(request: ResetPasswordRequest): Promise<MessageResponse> {
    return mutate('/auth/reset-password', request);
  },
};
