import { useEffect, useState } from 'react';

export function useDepreciationRead(read, id, revision = 0) {
    const [result, setResult] = useState({});
    useEffect(() => {
        const controller = new AbortController();
        const request = id == null ? read(controller.signal) : read(id, controller.signal);
        request.then(
            data => { if (!controller.signal.aborted) setResult({ read, id, revision, data }); },
            error => { if (!controller.signal.aborted) setResult({ read, id, revision, error: error.message }); },
        );
        return () => controller.abort();
    }, [read, id, revision]);
    return result.read === read && result.id === id && result.revision === revision ? result : { loading: true };
}

export function useDepreciationAction() {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    async function run(operation, success) {
        if (pending) return;
        setError('');
        setPending(true);
        try {
            success(await operation());
        } catch (failure) {
            setError(failure.message || 'The depreciation request could not be completed.');
        } finally {
            setPending(false);
        }
    }
    return { pending, error, run, clearError: () => setError('') };
}
