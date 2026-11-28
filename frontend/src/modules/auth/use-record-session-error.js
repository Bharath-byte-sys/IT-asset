import { useCallback } from 'react';
import { ApiError } from '../../api/client.js';
import { useAuth } from './AuthContext.jsx';

export function useRecordSessionError() {
    const { clearSession, checkSession } = useAuth();
    return useCallback(error => {
        if (!(error instanceof ApiError)) return false;
        if (error.status === 401) {
            clearSession('expired');
            return true;
        }
        if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
            checkSession();
            return true;
        }
        return false;
    }, [clearSession, checkSession]);
}
