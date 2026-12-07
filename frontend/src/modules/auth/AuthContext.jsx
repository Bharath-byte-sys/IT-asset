import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError } from "../../api/client.js";
import { authMode, authService } from "../../services/auth.service.js";
const AuthContext = createContext(null);
const sessionChangeKey = 'assetcentral.session-changed';

function notifySessionChange() {
    if (authMode !== 'api') return;
    try {
        // This value only invalidates other tabs. Each tab reads its own server session.
        window.localStorage.setItem(sessionChangeKey, window.crypto.randomUUID());
    } catch {
        // When storage is unavailable, foreground and history restoration still recheck the session.
    }
}

export function AuthProvider({ children }) {
    const [state, setState] = useState({
        status: authMode === 'mock' ? 'ready' : 'checking',
        session: null,
    });
    const sessionCheck = useRef(null);
    const cancelSessionCheck = useCallback(() => {
        sessionCheck.current?.abort();
        sessionCheck.current = null;
    }, []);

    const readSession = useCallback((blocking = false) => {
        cancelSessionCheck();
        if (blocking) setState({ status: 'checking', session: null });
        const controller = new AbortController();
        sessionCheck.current = controller;
        void authService.me(controller.signal).then(session => {
            if (controller.signal.aborted) return;
            setState(previous => !blocking && !session && previous.status === 'ready' && !previous.session
                ? previous : { status: 'ready', session });
        }, error => {
            if (controller.signal.aborted) return;
            const accessDenied = error instanceof ApiError && error.status === 403;
            if (!blocking && !accessDenied) return;
            const message = error instanceof Error ? error.message : 'The session could not be checked.';
            setState({ status: 'error', session: null, message, accessDenied });
        }).finally(() => {
            if (sessionCheck.current === controller) sessionCheck.current = null;
        });
    }, [cancelSessionCheck]);

    const checkSession = useCallback(() => readSession(true), [readSession]);
    useEffect(() => {
        if (authMode === 'mock') return;
        checkSession();
        function foreground() {
            if (!document.hidden && !sessionCheck.current) readSession();
        }
        function restore(event) {
            if (event.persisted) checkSession();
        }
        function syncSession(event) {
            if (event.key === sessionChangeKey) checkSession();
        }
        document.addEventListener('visibilitychange', foreground);
        window.addEventListener('focus', foreground);
        window.addEventListener('pageshow', restore);
        window.addEventListener('storage', syncSession);
        return () => {
            cancelSessionCheck();
            document.removeEventListener('visibilitychange', foreground);
            window.removeEventListener('focus', foreground);
            window.removeEventListener('pageshow', restore);
            window.removeEventListener('storage', syncSession);
        };
    }, [cancelSessionCheck, checkSession, readSession]);

    const clearSession = useCallback((reason) => {
        cancelSessionCheck();
        setState({ status: 'ready', session: null, sessionExpired: reason === 'expired' });
    }, [cancelSessionCheck]);

    async function login(request) {
        const result = await authService.login(request);
        if (!('kind' in result)) {
            cancelSessionCheck();
            setState({ status: 'ready', session: result });
            notifySessionChange();
        }
        return result;
    }
    async function logout() {
        await authService.logout();
        clearSession();
        notifySessionChange();
    }
    async function changePassword(request) {
        try {
            await authService.changePassword(request);
            cancelSessionCheck();
            setState({ status: 'ready', session: null, passwordChanged: true });
            notifySessionChange();
        }
        catch (error) {
            if (error instanceof ApiError && error.status === 401)
                clearSession('expired');
            throw error;
        }
    }
    async function changePasswordWithCredentials(request) {
        const response = await authService.changePasswordWithCredentials(request);
        clearSession();
        notifySessionChange();
        return response;
    }
    async function resetPassword(request) {
        await authService.resetPassword(request);
        clearSession();
        notifySessionChange();
    }
    return (<AuthContext.Provider value={{ ...state, login, logout, changePassword, changePasswordWithCredentials, resetPassword, clearSession, checkSession }}>
      {children}
    </AuthContext.Provider>);
}
export function useAuth() {
    const auth = useContext(AuthContext);
    if (!auth)
        throw new Error('useAuth must be used within AuthProvider.');
    return auth;
}
