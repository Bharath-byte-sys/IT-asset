import { ChevronDown, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

export const validAllocationMonth = month => /^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/u.test(month);

function SubscriptionPicker({ subscriptions, selectedId, onSubscriptionChange, optionLabel, label, fieldRef, disabled }) {
    const id = useId();
    const listId = id + '-options';
    const localRef = useRef(null);
    const input = fieldRef ?? localRef;
    const activeOption = useRef(null);
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [activeIndex, setActiveIndex] = useState(-1);
    const term = search.trim().toLocaleLowerCase();
    const options = subscriptions.filter(item => optionLabel(item).toLocaleLowerCase().includes(term));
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
                autoComplete="off" maxLength={100} disabled={disabled} placeholder="Search subscriptions"
                value={open ? search : selected ? optionLabel(selected) : ''}
                onFocus={event => event.currentTarget.select()} onClick={() => setOpen(true)} onBlur={close} onKeyDown={handleKeys}
                onChange={event => {
                    setOpen(true);
                    setSearch(event.target.value);
                    setActiveIndex(0);
                }}/>
            <button type="button" className="allocation-picker-toggle" tabIndex={-1} disabled={disabled}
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

export function AllocationFilters({ subscriptions, selectedId, onSubscriptionChange, optionLabel, subscriptionLabel,
    fieldRef, month, onMonthChange, onSubmit, busy, disabled, canPreview }) {
    return <form className="allocation-filters subscription-form" onSubmit={onSubmit}>
        <SubscriptionPicker subscriptions={subscriptions} selectedId={selectedId} optionLabel={optionLabel}
            onSubscriptionChange={onSubscriptionChange} label={subscriptionLabel ?? 'Subscription'}
            fieldRef={fieldRef} disabled={disabled}/>
        <label>Allocation month
            <input type="month" min="1000-01" max="9999-12" value={month} required disabled={disabled}
                onChange={event => onMonthChange(event.target.value)}/>
        </label>
        <button type="submit" className="admin-records-button admin-records-primary" disabled={!canPreview || busy}>
            {busy ? 'Calculating\u2026' : 'Preview Calculation'}
        </button>
    </form>;
}
