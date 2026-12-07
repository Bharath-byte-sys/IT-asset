import { authApi } from "../api/auth.api.js";
import { ApiError } from "../api/client.js";
import { authMock } from "../mocks/auth.mock.js";
function configuredMode() {
    return import.meta.env.VITE_AUTH_MODE || 'api';
}
const liveService = {
    login: authApi.login,
    async me(signal) {
        try {
            return await authApi.me(signal);
        }
        catch (error) {
            if (error instanceof ApiError && error.status === 401)
                return null;
            throw error;
        }
    },
    async logout() {
        await authApi.logout();
    },
    async changePassword(request) {
        await authApi.changePassword(request);
    },
    changePasswordWithCredentials: authApi.changePasswordWithCredentials,
    resetPassword: authApi.resetPassword,
};
const previewUnavailable = async () => {
    throw new Error('This action requires a live session.');
};
const previewService = {
    ...authMock,
    async me() { return null; },
    logout: previewUnavailable,
    changePassword: previewUnavailable,
    changePasswordWithCredentials: previewUnavailable,
    resetPassword: previewUnavailable,
};
export function createAuthService(mode = configuredMode()) {
    if (mode === 'api')
        return liveService;
    if (mode === 'mock')
        return previewService;
    const unavailable = async () => {
        throw new Error('Unknown authentication mode. Set VITE_AUTH_MODE to api or mock.');
    };
    return {
        login: unavailable,
        me: unavailable,
        logout: unavailable,
        changePassword: unavailable,
        changePasswordWithCredentials: unavailable,
        resetPassword: unavailable,
    };
}
export const authMode = configuredMode();
export const authService = createAuthService(authMode);
