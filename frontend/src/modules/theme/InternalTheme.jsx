import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import './internal-theme.css';

export const INTERNAL_THEME_STORAGE_KEY = 'it_asset_internal_theme';
const colorPreference = '(prefers-color-scheme: dark)';
const ThemeContext = createContext(null);

function readThemePreference() {
    try {
        const saved = window.localStorage.getItem(INTERNAL_THEME_STORAGE_KEY);
        return saved === 'light' || saved === 'dark' ? saved : null;
    } catch {
        return null;
    }
}

function readSystemTheme() {
    return window.matchMedia?.(colorPreference).matches ? 'dark' : 'light';
}

export function InternalThemeProvider({ children }) {
    const [preference, setPreference] = useState(readThemePreference);
    const [systemTheme, setSystemTheme] = useState(readSystemTheme);
    const theme = preference ?? systemTheme;

    useEffect(() => {
        if (preference) return;
        const media = window.matchMedia?.(colorPreference);
        if (!media) return;
        const update = () => setSystemTheme(media.matches ? 'dark' : 'light');
        update();
        media.addEventListener?.('change', update);
        return () => media.removeEventListener?.('change', update);
    }, [preference]);

    useLayoutEffect(() => {
        document.documentElement.dataset.theme = theme;
    }, [theme]);

    const toggleTheme = useCallback(() => {
        const next = theme === 'dark' ? 'light' : 'dark';
        setPreference(next);
        try {
            window.localStorage.setItem(INTERNAL_THEME_STORAGE_KEY, next);
        } catch {
            // The selection stays in memory if browser storage is unavailable.
        }
    }, [theme]);
    const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme]);
    return (<ThemeContext.Provider value={value}>
      <div className="internal-theme" data-theme={theme}>{children}</div>
    </ThemeContext.Provider>);
}

export function useInternalTheme() {
    const value = useContext(ThemeContext);
    if (!value)
        throw new Error('Theme controls require the application theme provider.');
    return value;
}
