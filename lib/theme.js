// Shared theme resolution for the options page and the side panel.
//
// NOTE: theme-boot.js deliberately duplicates `resolveTheme` instead of
// importing it — it must be a classic (non-module) script so that it runs
// during parsing, before the first paint. Keep the two in sync.

/** localStorage key holding the last known theme preference ('auto' | 'light' | 'dark'). */
export const THEME_BOOT_KEY = 'contexthelper.theme';

/**
 * Resolve a stored theme preference to the theme that should actually render.
 * Anything other than 'light' or 'dark' is treated as 'auto'.
 */
export function resolveTheme(preference, prefersDark) {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

// Mirror the saved preference into localStorage so theme-boot.js can apply it
// synchronously on the next open. Only ever called with a persisted value —
// mirroring an unsaved toggle would make the next open flash the wrong theme.
export function persistThemeBootValue(preference) {
  try {
    localStorage.setItem(THEME_BOOT_KEY, preference);
  } catch {
    // storage unavailable (e.g. blocked) — boot falls back to the media query
  }
}
