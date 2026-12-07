import { apiClient } from "./client.js";
async function mutate(path, request) {
    const { data: { csrfToken } } = await apiClient.get('/auth/csrf');
    const { data } = await apiClient.post(path, request, { headers: { 'X-CSRF-Token': csrfToken } });
    return data;
}
export const authApi = {
    login(request) {
        return mutate('/auth/login', request);
    },
    async me(signal) {
        return (await apiClient.get('/auth/me', { signal })).data;
    },
    logout() {
        return mutate('/auth/logout', {});
    },
    changePassword(request) {
        return mutate('/auth/change-password', request);
    },
    changePasswordWithCredentials(request) {
        return mutate('/auth/change-password-with-credentials', request);
    },
    resetPassword(request) {
        return mutate('/auth/reset-password', request);
    },
};
