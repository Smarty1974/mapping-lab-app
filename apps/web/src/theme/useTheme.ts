import { useCallback, useEffect, useState } from 'react';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import {
  THEME_STORAGE_KEY,
  applyThemePreference,
  readThemePreference,
  saveThemePreference,
  type ThemePreference,
} from './theme';

/**
 * Tema dell'app: preferenza salvata nel browser e sincronizzata tra le schede aperte.
 * `resolvedTheme` è il tema effettivo (la preferenza, o quello del sistema).
 */
export function useTheme() {
  const [theme, setThemeState] = useState<ThemePreference>(readThemePreference);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    saveThemePreference(next);
    applyThemePreference(next);
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      const next = readThemePreference();
      setThemeState(next);
      applyThemePreference(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const resolvedTheme: 'light' | 'dark' = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  return { theme, resolvedTheme, setTheme };
}
