import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import './internal-theme.css';

type Theme = 'light' | 'dark';
export const INTERNAL_THEME_STORAGE_KEY = 'it_asset_internal_theme';

function readTheme(): Theme {
  try {
    return window.localStorage.getItem(INTERNAL_THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

const ThemeContext = createContext<{ theme: Theme; toggleTheme: () => void } | null>(null);

export function InternalThemeProvider({ children }: { children: ReactNode }) {
  // Select the palette before the first internal page or loading panel can paint.
  const [theme, setTheme] = useState(readTheme);
  const toggleTheme = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try {
      window.localStorage.setItem(INTERNAL_THEME_STORAGE_KEY, next);
    } catch {
      // The current workspace remains usable when the browser denies storage.
    }
  }, [theme]);
  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme]);

  return (
    <ThemeContext.Provider value={value}>
      <div className="internal-theme" data-theme={theme}>{children}</div>
    </ThemeContext.Provider>
  );
}

export function useInternalTheme() {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('Internal theme controls require an authenticated workspace.');
  return value;
}
