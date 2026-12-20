/** Preferenza di tema: `system` segue il sistema operativo. */
export type ThemePreference = 'system' | 'light' | 'dark';

/** Chiave in localStorage; la legge anche lo script in `index.html` prima del primo render. */
export const THEME_STORAGE_KEY = 'mapping-lab:theme';

const isPreference = (value: unknown): value is ThemePreference =>
  value === 'system' || value === 'light' || value === 'dark';

export function readThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return isPreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function saveThemePreference(theme: ThemePreference): void {
  try {
    if (theme === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // localStorage non disponibile: la scelta vale solo per questa visita.
  }
}

/** Applica il tema a `<html>`: senza `data-theme` decide il sistema (CSS `color-scheme`). */
export function applyThemePreference(theme: ThemePreference): void {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}
