export type Role = 'admin' | 'it_manager' | 'business_user';
export interface LoginRequest { email: string; password: string }
export interface ForgotPasswordRequest { email: string }
export interface ChangePasswordRequest { newPassword: string }
export interface ResetPasswordRequest { token: string; password: string }
export interface AuthUser { id: string; email: string; displayName: string; role: Role }
export interface CsrfResponse { csrfToken: string }
export interface MeResponse { user: AuthUser; passwordChangeRequired: boolean }
export type LoginResponse = MeResponse;
export interface MessageResponse { message: string }
export interface LoginPreviewResponse extends MessageResponse { kind: 'preview' }
export interface ResetPreviewResponse extends MessageResponse { kind: 'preview' }

export interface AuthPreviewService {
  login(request: LoginRequest): Promise<LoginPreviewResponse>;
  forgotPassword(request: ForgotPasswordRequest): Promise<ResetPreviewResponse>;
}

export interface AuthService {
  login(request: LoginRequest): Promise<LoginResponse | LoginPreviewResponse>;
  me(signal?: AbortSignal): Promise<MeResponse | null>;
  logout(): Promise<void>;
  changePassword(request: ChangePasswordRequest): Promise<void>;
  forgotPassword(request: ForgotPasswordRequest): Promise<MessageResponse | ResetPreviewResponse>;
  resetPassword(request: ResetPasswordRequest): Promise<MessageResponse>;
}
