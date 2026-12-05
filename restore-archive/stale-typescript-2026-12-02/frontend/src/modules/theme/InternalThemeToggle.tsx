import { Moon, Sun } from 'lucide-react';
import { useInternalTheme } from './InternalTheme';

export function InternalThemeToggle() {
  const { theme, toggleTheme } = useInternalTheme();
  const dark = theme === 'dark';
  const Icon = dark ? Sun : Moon;

  return (
    <button
      className="internal-theme-toggle"
      type="button"
      aria-label="Dark mode"
      aria-pressed={dark}
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={toggleTheme}
    >
      <Icon size={20} strokeWidth={1.9} aria-hidden="true" />
    </button>
  );
}
