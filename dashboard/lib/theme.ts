/**
 * The dashboard's light or dark look, kept in this browser only. The sidebar button and Settings › General share it,
 * so a change in one shows in the other at once. index.html reads the same key before the page draws.
 */
import {useSyncExternalStore} from 'react';

export type Theme = 'system' | 'light' | 'dark';

export const themeNames: Record<Theme, string> = {system: 'Match device', light: 'Light', dark: 'Dark'};

const key = 'nocheh.theme.v1';
const listeners = new Set<() => void>();

function read(): Theme {
  try {
    const saved = localStorage.getItem(key);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';
  }
}

let current: Theme = read();
const media = matchMedia('(prefers-color-scheme: dark)');
const apply = () =>
  document.documentElement.classList.toggle('dark', current === 'dark' || (current === 'system' && media.matches));
media.addEventListener('change', apply);
apply();

export function setTheme(theme: Theme) {
  current = theme;
  try {
    localStorage.setItem(key, theme);
  } catch {}
  apply();
  listeners.forEach(listener => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useTheme = (): Theme => useSyncExternalStore(subscribe, () => current);
