import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'exo-theme';

export type Theme = 'dark' | 'light';

const subscribe = (onChange: () => void): (() => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  return () => observer.disconnect();
};

const read = (): Theme => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');

/**
 * The theme on the page. The attribute on the root element is the source of truth: the inline script
 * of AppShell sets it before hydration, so the server snapshot is the attribute of the server render.
 */
export const useTheme = (): Theme => useSyncExternalStore(subscribe, read, () => 'dark');

/** Shows a theme and remembers it as the choice of the visitor. The page stops following the system. */
export const chooseTheme = (theme: Theme): void => {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.dataset.themeChoice = theme;

  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable. The choice then lasts until the page is left.
  }
};
