import { ChevronDown, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { allocationMethods } from './allocation-presentation.js';

export const validAllocationMonth = month => /^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/u.test(month);

function SubscriptionPicker({ subscriptions, searchable = subscriptions, selectedId, onSubscriptionChange, optionLabel, label, fieldRef }) {
    const id = useId();
    const listId = id + '-options';
    const localRef = useRef(null);
    const input = fieldRef ?? localRef;
    const activeOption = useRef(null);
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [activeIndex, setActiveIndex] = useState(-1);
    const term = search.trim().toLocaleLowerCase();
    const options = searchable.filter(item => optionLabel(item).toLocaleLowerCase().includes(term));
    const selected = subscriptions.find(item => String(item.id) === String(selectedId));
    const active = open ? options[activeIndex] : undefined;

    useEffect(() => {
        if (active) activeOption.current?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    function close() {
        setOpen(false);
        setSearch('');
        setActiveIndex(-1);
    }

    function choose(option) {
        onSubscriptionChange(String(option.id));
        close();
    }

    function handleKeys(event) {
        if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
            if (options.length) {
                setActiveIndex(index => event.key === 'ArrowDown'
                    ? Math.min(index + 1, options.length - 1)
                    : index < 0 ? options.length - 1 : Math.max(index - 1, 0));
            }
        } else if (event.key === 'Enter' && open) {
            event.preventDefault();
            if (active) choose(active);
        }
    }

    return <div className="allocation-subscription-picker">
        <label htmlFor={id}>{label}</label>
        <div className="allocation-combobox">
            <Search size={16} className="allocation-picker-search" aria-hidden="true"/>
            <input id={id} ref={input} role="combobox" aria-autocomplete="list" aria-expanded={open}
                aria-controls={open ? listId : undefined} aria-activedescendant={active ? listId + '-' + active.id : undefined}
                autoComplete="off" maxLength={100} placeholder="Search subscriptions"
                value={open ? search : selected ? optionLabel(selected) : ''}
                onFocus={event => event.currentTarget.select()} onClick={() => setOpen(true)} onBlur={close} onKeyDown={handleKeys}
                onChange={event => {
                    setOpen(true);
                    setSearch(event.target.value);
                    setActiveIndex(0);
                }}/>
            <button type="button" className="allocation-picker-toggle" tabIndex={-1}
                aria-label={open ? 'Hide subscriptions' : 'Show subscriptions'} onMouseDown={event => event.preventDefault()}
                onClick={() => {
                    input.current?.focus();
                    if (open) close();
                    else setOpen(true);
                }}>
                <ChevronDown size={16} aria-hidden="true"/>
            </button>
            {open && <div className="allocation-picker-menu">
                <ul id={listId} role="listbox" aria-label={label}>
                    {options.map((option, index) => <li key={option.id} id={listId + '-' + option.id}
                        ref={index === activeIndex ? activeOption : undefined} role="option"
                        aria-selected={index === activeIndex || (activeIndex < 0 && option === selected)}
                        onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>
                        {optionLabel(option)}
                    </li>)}
                </ul>
                {!options.length && <p role="status">No subscriptions match your search.</p>}
            </div>}
        </div>
    </div>;
}

export const ruleStatuses = { active: 'Active', scheduled: 'Scheduled', ended: 'Ended' };
export const emptyAllocationFilters = Object.freeze({ vendorId: '', buhId: '', divisionId: '', departmentId: '', method: '', status: '' });

function FilterSelect({ label, value, onChange, options, any }) {
    return <label>{label}
        <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
            <option value="">{any}</option>
            {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
    </label>;
}

export function AllocationFilters({ subscriptions, searchableSubscriptions, selectedId, onSubscriptionChange, optionLabel,
    fieldRef, month, onMonthChange, onSubmit, busy, canPreview, filters = emptyAllocationFilters, onFiltersChange,
    filterOptions }) {
    const set = (key, value) => {
        const next = { ...filters, [key]: value };
        // Keep BUH → Division → Department consistent with the saved organization structure.
        if (key === 'buhId') { next.divisionId = ''; next.departmentId = ''; }
        if (key === 'divisionId') next.departmentId = '';
        onFiltersChange?.(next);
    };
    const { vendors = [], buhs = [], divisions = [], departments = [] } = filterOptions ?? {};
    const activeCount = Object.values(filters).filter(Boolean).length;
    return <form className="allocation-filters subscription-form" onSubmit={onSubmit} aria-label="Cost allocation filters">
        <SubscriptionPicker subscriptions={subscriptions} searchable={searchableSubscriptions} selectedId={selectedId} optionLabel={optionLabel}
            onSubscriptionChange={onSubscriptionChange} label="Subscription" fieldRef={fieldRef}/>
        <label>Allocation month
            <input type="month" min="1000-01" max="9999-12" value={month} required
                onChange={event => onMonthChange(event.target.value)}/>
        </label>
        <div className="allocation-filter-actions">
            <button type="submit" className="admin-records-button admin-records-primary" disabled={!canPreview || busy}>
                {busy ? 'Calculating…' : 'Preview Calculation'}
            </button>
        </div>
        {onFiltersChange && <details className="allocation-advanced">
            <summary>Advanced Filters{activeCount > 0 && <span> ({activeCount} applied)</span>}</summary>
            <div className="allocation-advanced-fields">
                <FilterSelect label="Vendor" any="All vendors" value={filters.vendorId}
                    onChange={value => set('vendorId', value)} options={vendors}/>
                <FilterSelect label="BUH" any="All BUHs" value={filters.buhId}
                    onChange={value => set('buhId', value)} options={buhs}/>
                <FilterSelect label="Division" any="All divisions" value={filters.divisionId}
                    onChange={value => set('divisionId', value)}
                    options={divisions.filter(([, , buhId]) => !filters.buhId || String(buhId) === filters.buhId)}/>
                <FilterSelect label="Department" any="All departments" value={filters.departmentId}
                    onChange={value => set('departmentId', value)}
                    options={departments.filter(([, , divisionId, buhId]) => (!filters.divisionId || String(divisionId) === filters.divisionId)
                        && (!filters.buhId || String(buhId) === filters.buhId))}/>
                <FilterSelect label="Method" any="All methods" value={filters.method}
                    onChange={value => set('method', value)} options={Object.entries(allocationMethods)}/>
                <FilterSelect label="Rule status" any="All statuses" value={filters.status}
                    onChange={value => set('status', value)} options={Object.entries(ruleStatuses)}/>
                {activeCount > 0 && <button type="button" className="admin-records-button"
                    onClick={() => onFiltersChange(emptyAllocationFilters)}>Clear filters</button>}
            </div>
        </details>}
    </form>;
}
