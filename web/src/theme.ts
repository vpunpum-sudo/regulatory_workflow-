// Light or dark screens, remembered on this device only.
export type Theme = 'light' | 'dark';
const KEY = 'wf-theme';

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(KEY, theme); } catch { /* private mode: still switches for this visit */ }
}

export function applySavedTheme() {
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* ignore */ }
  document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
}
