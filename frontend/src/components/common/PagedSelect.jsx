import { useEffect, useId, useState } from 'react';

const defaultLabel = option => option.name ?? String(option.id);

export function PagedSelect({
    label, searchLabel, placeholder = 'Select an option', load, selected, onChange, optionLabel = defaultLabel,
    isOptionDisabled, handleSessionError, disabled = false, required = false, name, maxSearchLength = 100, fieldClassName,
    searchPlaceholder, loadingMessage = 'Loading choices...', emptyMessage = 'No matching choices.',
}) {
    const choicesId = useId();
    const [request, setRequest] = useState({ q: '', page: 1 });
    const [result, setResult] = useState(null);
    const current = result?.request === request && result?.load === load ? result : null;
    const items = current?.response?.items ?? [];
    const [input, setInput] = useState('');
    const options = selected && !items.some(item => String(item.id) === String(selected.id)) ? [selected, ...items] : items;
    const page = current?.response?.pagination;

    useEffect(() => {
        if (disabled || !load) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void load(controller.signal, request).then(response => {
                if (!controller.signal.aborted) setResult({ request, load, response });
            }).catch(error => {
                if (!controller.signal.aborted && !handleSessionError?.(error)) {
                    setResult({ request, load, error: error.message || 'Could not load choices.' });
                }
            });
        }, request.q && request.page === 1 ? 180 : 0);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [disabled, handleSessionError, load, request]);

    function search(value) {
        setInput(value);
        const q = value.trim();
        if (q !== request.q) setRequest({ q, page: 1 });
    }

    return <div className="paged-select">
        <label className={fieldClassName}>{searchLabel ?? 'Search ' + label.toLowerCase()}
            <input type="search" value={input} maxLength={maxSearchLength} autoComplete="off" disabled={disabled}
                placeholder={searchPlaceholder} aria-controls={choicesId} onChange={event => search(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}/>
        </label>
        <label className={fieldClassName}>{label}
            <select id={choicesId} name={name} required={required} value={selected ? String(selected.id) : ''} disabled={disabled}
                onChange={event => onChange(options.find(item => String(item.id) === event.target.value) ?? null)}>
                <option value="">{placeholder}</option>
                {options.map(item => <option key={item.id} value={String(item.id)} disabled={Boolean(isOptionDisabled?.(item))}>
                    {optionLabel(item)}
                </option>)}
            </select>
        </label>
        {!disabled && load && !current && <p role="status">{loadingMessage}</p>}
        {!disabled && current?.error && <div>
            <p role="alert">{current.error}</p>
            <button type="button" className="admin-records-button" onClick={() => setRequest({ ...request })}>Retry {label.toLowerCase()}</button>
        </div>}
        {!disabled && page && !items.length && <p role="status">{emptyMessage}</p>}
        {!disabled && page && (page.page > 1 || page.hasNext) && <div className="admin-records-actions">
            <button type="button" className="admin-records-button" aria-label={'Previous ' + label.toLowerCase() + ' choices'}
                disabled={page.page <= 1} onClick={() => setRequest({ ...request, page: page.page - 1 })}>Previous</button>
            <button type="button" className="admin-records-button" aria-label={'Next ' + label.toLowerCase() + ' choices'}
                disabled={!page.hasNext} onClick={() => setRequest({ ...request, page: page.page + 1 })}>Next</button>
        </div>}
    </div>;
}
