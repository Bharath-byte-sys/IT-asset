import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError } from "../../api/client.js";
import { authMode, authService } from "../../services/auth.service.js";
const AuthContext = createContext(null);
export function AuthProvider({ children }) {
    const [state, setState] = useState({
        status: authMode === 'mock' ? 'ready' : 'checking',
        session: null,
    });
    const [attempt, setAttempt] = useState(0);
    const sessionCheck = useRef(null);
    useEffect(() => {
        if (authMode === 'mock')
            return;
        const controller = new AbortController();
        sessionCheck.current = controller;
        void authService.me(controller.signal).then((session) => {
            if (!controller.signal.aborted)
                setState({ status: 'ready', session });
        }, (error) => {
            if (controller.signal.aborted)
                return;
            const message = error instanceof Error ? error.message : 'The session could not be checked.';
            const accessDenied = error instanceof ApiError && error.status === 403;
            setState({ status: 'error', session: null, message, accessDenied });
        });
        return () => controller.abort();
    }, [attempt]);
    const checkSession = useCallback(() => {
        setState({ status: 'checking', session: null });
        setAttempt((current) => current + 1);
    }, []);
    const clearSession = useCallback((reason) => {
        sessionCheck.current?.abort();
        setState({ status: 'ready', session: null, sessionExpired: reason === 'expired' });
    }, []);
    async function login(request) {
        const result = await authService.login(request);
        if (!('kind' in result))
            setState({ status: 'ready', session: result });
        return result;
    }
    async function logout() {
        await authService.logout();
        clearSession();
    }
    async function changePassword(request) {
        try {
            await authService.changePassword(request);
            setState({ status: 'ready', session: null, passwordChanged: true });
        }
        catch (error) {
            if (error instanceof ApiError && error.status === 401)
                clearSession('expired');
            throw error;
        }
    }
    async function resetPassword(request) {
        await authService.resetPassword(request);
        clearSession();
    }
    return (<AuthContext.Provider value={{ ...state, login, logout, changePassword, resetPassword, clearSession, checkSession }}>
      {children}
    </AuthContext.Provider>);
}
export function useAuth() {
    const auth = useContext(AuthContext);
    if (!auth)
        throw new Error('useAuth must be used within AuthProvider.');
    return auth;
}
