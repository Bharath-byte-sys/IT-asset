import { LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import './action-icon-button.css';

export const ACTION_ICON_SIZE = 18;

/**
 * Compact, square, icon-only row action.
 *
 * - `label` is the short action name shown in the hover/focus tooltip ("Edit").
 * - `aria-label` is the accessible name; it defaults to `label`. Pass the existing,
 *   record-specific name ("Edit Design center") so screen readers and tests keep it.
 * - `tone="danger"` styles destructive actions; confirmation stays with the caller's dialog.
 * - `loading` disables the button, marks it busy and swaps the icon for a spinner.
 * - `to` renders a router Link instead of a button, for navigation-only row actions.
 *
 * The tooltip is portaled to <body> with fixed positioning, so table scroll
 * containers cannot clip it. It closes on Escape, blur, pointer leave and click.
 */
export function ActionIconButton({ icon: Icon, label, 'aria-label': ariaLabel, tone = 'default', loading = false,
    disabled = false, to, className = '', onClick, ...rest }) {
    const tooltipId = useId();
    const wrapRef = useRef(null);
    const [tip, setTip] = useState(null);

    const show = useCallback(() => {
        const anchor = wrapRef.current?.getBoundingClientRect();
        if (!anchor) return;
        const below = anchor.top < 40;
        setTip({ left: anchor.left + anchor.width / 2, top: below ? anchor.bottom + 6 : anchor.top - 6, below });
    }, []);
    const hide = useCallback(() => setTip(null), []);

    useEffect(() => {
        if (!tip) return undefined;
        const onKey = event => { if (event.key === 'Escape') hide(); };
        window.addEventListener('keydown', onKey);
        window.addEventListener('scroll', hide, true);
        window.addEventListener('resize', hide);
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('scroll', hide, true);
            window.removeEventListener('resize', hide);
        };
    }, [tip, hide]);

    const inactive = disabled || loading;
    const classes = ['admin-records-button', 'action-icon-button', tone === 'danger' && 'action-icon-button--danger', className]
        .filter(Boolean).join(' ');
    const content = loading
        ? <LoaderCircle className="action-icon-button__spinner" size={ACTION_ICON_SIZE} aria-hidden="true"/>
        : <Icon size={ACTION_ICON_SIZE} aria-hidden="true"/>;
    const shared = {
        ...rest,
        className: classes,
        'aria-label': ariaLabel ?? label,
        onFocus: event => { show(); rest.onFocus?.(event); },
        onBlur: event => { hide(); rest.onBlur?.(event); },
    };
    const handleClick = event => {
        hide();
        onClick?.(event);
    };

    return <span ref={wrapRef} className="action-icon-button-wrap" onPointerEnter={show} onPointerLeave={hide}>
        {to && !inactive
            ? <Link {...shared} to={to} onClick={handleClick}>{content}</Link>
            : <button {...shared} type="button" disabled={inactive} aria-busy={loading || undefined}
                onClick={handleClick}>{content}</button>}
        {tip && typeof document !== 'undefined' && createPortal(
            <span id={tooltipId} role="tooltip" className={'action-icon-tooltip' + (tip.below ? ' action-icon-tooltip--below' : '')}
                style={{ left: tip.left, top: tip.top }}>{loading ? label + '…' : label}</span>,
            document.body)}
    </span>;
}
