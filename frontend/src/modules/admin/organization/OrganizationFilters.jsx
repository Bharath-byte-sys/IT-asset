import { Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

export const matches = (selection, id) => !selection || String(id) === selection;

export function FilterSelect({ label, value, options, labelFor, onChange }) {
    return (
        <label className="organization-field organization-filter">
            {label}
            <select value={value} onChange={event => onChange(event.target.value)} disabled={!options.length}>
                <option value="">All</option>
                {options.map(option => <option value={option.id} key={option.id}>{labelFor(option)}</option>)}
            </select>
        </label>
    );
}

export function DirectorySearch({ label, query, onSearch }) {
    const searchId = useId();
    const [input, setInput] = useState(query);
    useEffect(() => setInput(query), [query]);

    return (
        <form className="admin-records-search" role="search" onSubmit={event => {
            event.preventDefault();
            onSearch(input.trim());
        }}>
            <label htmlFor={searchId}>{label}</label>
            <div className="admin-records-search-fields">
                <input id={searchId} type="search" value={input} maxLength={200} onChange={event => setInput(event.target.value)}/>
                <button className="admin-records-button" type="submit"><Search size={16} aria-hidden="true"/> Search</button>
            </div>
        </form>
    );
}
