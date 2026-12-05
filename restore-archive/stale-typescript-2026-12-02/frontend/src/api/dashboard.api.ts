import { apiClient } from './client';
import type { AuthUser, Role } from '../types/auth';

export const dashboardSlugs: Record<Role, string> = {
  admin: 'admin',
  it_manager: 'it-manager',
  business_user: 'business-user',
};

export interface DashboardResponse {
  user: AuthUser;
  role: Role;
  capabilities: string[];
}

export async function getDashboard(role: Role, signal: AbortSignal): Promise<DashboardResponse> {
  return (await apiClient.get<DashboardResponse>('/dashboards/' + dashboardSlugs[role], { signal })).data;
}
