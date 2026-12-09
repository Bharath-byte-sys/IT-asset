import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import './searchable-select.css';

const defaultLabel = option => option.name ?? String(option.id);

// One field to search and choose from a server list: type to filter, then pick an option.
// `load(signal, { q, page })` returns `{ items }` and may include `pagination: { hasNext }`.
// Optional `createOption: { label(text), onCreate(text) }` offers a last option to add what was typed when nothing matches it exactly.
export function SearchableSelect({
    label, placeholder = 'Select an option', load, selected, onChange, optionLabel = defaultLabel,
    isOptionDisabled, handleSessionError, disabled = false, required = false, maxSearchLength = 100,
    emptyMessage = 'No matching choices.', clearOptionLabel = placeholder, createOption, error,
}) {
    const id = useId();
    const listId = id + '-options';
    const errorId = id + '-error';
    const input = useRef(null);
    const activeOption = useRef(null);
    const [search, setSearch] = useState(null);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [request, setRequest] = useState({ q: '', page: 1 });
    const [result, setResult] = useState(null);
    const open = search !== null && !disabled && Boolean(load);
    // Keep the loaded pages for the same search visible while the next page loads.
    const sameSearch = result?.load === load && result.q === request.q ? result : null;
    const current = sameSearch?.page === request.page ? sameSearch : null;
    const loadingMore = Boolean(sameSearch && !current);
    const loadedItems = sameSearch?.items ?? [];
    // Optional fields offer a choice to clear the current selection.
    const typed = open ? search.trim() : '';
    const exactMatch = loadedItems.some(item => optionLabel(item).trim().toLowerCase() === typed.toLowerCase()
        || String(item.name ?? '').trim().toLowerCase() === typed.toLowerCase());
    const creating = Boolean(createOption && typed && current && !current.error && !exactMatch);
    const createChoice = creating ? { id: '__create', create: true } : null;
    const options = [...(!required && selected ? [null] : []), ...loadedItems, ...(createChoice ? [createChoice] : [])];
    const active = open ? options[activeIndex] : undefined;
    const text = option => option?.create ? createOption.label(typed) : option ? optionLabel(option) : clearOptionLabel;
    const lowerLabel = label.toLowerCase();

    useEffect(() => {
        input.current?.setCustomValidity(required && !selected && !disabled ? 'Select a ' + lowerLabel + '.' : '');
    }, [required, selected, disabled, lowerLabel]);

    useEffect(() => {
        activeOption.current?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    useEffect(() => {
        if (!open) return undefined;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void load(controller.signal, request).then(response => {
                if (controller.signal.aborted) return;
                setResult(previous => {
                    const append = request.page > 1 && previous?.load === load && previous.q === request.q
                        && previous.page === request.page - 1 && !previous.error;
                    const seen = new Set(append ? previous.items.map(item => String(item.id)) : []);
                    const fresh = response.items.filter(item => !seen.has(String(item.id)) && seen.add(String(item.id)));
                    return { load, q: request.q, page: request.page, hasNext: response.pagination?.hasNext === true,
                        items: append ? [...previous.items, ...fresh] : fresh };
                });
            }).catch(error => {
                if (!controller.signal.aborted && !handleSessionError?.(error)) {
                    setResult(previous => ({ load, q: request.q, page: request.page, hasNext: false, error: error.message || 'Could not load choices.',
                        items: previous?.load === load && previous.q === request.q && request.page > 1 ? previous.items : [] }));
                }
            });
        }, request.q && request.page === 1 ? 180 : 0);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [open, load, request, handleSessionError]);

    function show(value = '') {
        setSearch(value);
        setActiveIndex(-1);
        if (request.q !== value.trim() || request.page !== 1) setRequest({ q: value.trim(), page: 1 });
    }

    function loadMore() {
        if (current?.hasNext && !current.error) setRequest({ q: request.q, page: current.page + 1 });
    }

    function close() {
        setSearch(null);
        setActiveIndex(-1);
    }

    function choose(option) {
        if (option?.create) {
            close();
            createOption.onCreate(typed);
            return;
        }
        if (option && isOptionDisabled?.(option)) return;
        onChange(option);
        close();
    }

    function handleKeys(event) {
        if (open && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) show();
            else if (options.length) {
                setActiveIndex(index => event.key === 'ArrowDown'
                    ? Math.min(index + 1, options.length - 1)
                    : index < 0 ? options.length - 1 : Math.max(index - 1, 0));
            }
        } else if (open && event.key === 'Enter') {
            event.preventDefault();
            if (active !== undefined) choose(active);
        }
    }

    return <div className="searchable-select">
        <label htmlFor={id}>{label}</label>
        <div className="searchable-select-control" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) close();
        }}>
            <input id={id} ref={input} role="combobox" aria-autocomplete="list" autoComplete="off" required={required}
                aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
                aria-expanded={open} aria-controls={open ? listId : undefined}
                aria-activedescendant={active !== undefined ? listId + '-' + activeIndex : undefined}
                placeholder={placeholder} maxLength={maxSearchLength} disabled={disabled}
                value={open ? search : selected ? optionLabel(selected) : ''}
                onFocus={event => event.currentTarget.select()} onKeyDown={handleKeys}
                onClick={() => { if (!open) show(); }}
                onChange={event => show(event.target.value)}/>
            <button type="button" tabIndex={-1} disabled={disabled} aria-label={(open ? 'Hide ' : 'Show ') + lowerLabel + ' choices'}
                onMouseDown={event => event.preventDefault()} onClick={() => {
                    input.current?.focus();
                    if (open) close();
                    else show();
                }}><ChevronDown size={16} aria-hidden="true"/></button>
            {open && <div className="searchable-select-menu" onMouseDown={event => event.preventDefault()}>
                <ul id={listId} role="listbox" aria-label={label} onScroll={event => {
                    const list = event.currentTarget;
                    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 24) loadMore();
                }}>
                    {options.map((option, index) => <li key={option ? option.id : ''} id={listId + '-' + index} role="option"
                        className={option?.create ? 'searchable-select-create' : undefined}
                        aria-selected={option && !option.create ? selected != null && String(selected.id) === String(option.id) : false}
                        aria-disabled={option && !option.create && isOptionDisabled?.(option) ? true : undefined}
                        data-active={index === activeIndex || undefined} ref={index === activeIndex ? activeOption : undefined}
                        onClick={() => choose(option)}>{text(option)}</li>)}
                </ul>
                {!current && <p role="status">{loadingMore ? 'Loading more choices...' : 'Loading choices...'}</p>}
                {current?.error && <p role="alert">{current.error}
                    <button type="button" className="admin-records-button" onClick={() => {
                        input.current?.focus();
                        setRequest({ ...request });
                    }}>
                        Retry {lowerLabel}
                    </button></p>}
                {current && !current.error && !loadedItems.length && !creating && <p role="status">{emptyMessage}</p>}
                {current?.hasNext && !current.error && <button type="button" className="admin-records-button searchable-select-more"
                    onClick={loadMore}>Show more choices</button>}
            </div>}
        </div>
        {error && <p className="subscription-form-error" role="alert" id={errorId}>{error}</p>}
    </div>;
}
