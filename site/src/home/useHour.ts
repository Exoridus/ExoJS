import { useSyncExternalStore } from 'react';

import { chooseTheme, useTheme } from '../lib/theme';
import { DAWN, DUSK, MIDNIGHT, TWILIGHT } from './runtime/daylight';

const STORAGE_KEY = 'exo-home-hour';
const MORNING = 9.6;

let chosen: number | null | undefined;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

const read = (): number | null => {
  if (chosen === undefined) {
    try {
      const hour = Number(localStorage.getItem(STORAGE_KEY));
      chosen = hour >= DAWN && hour <= MIDNIGHT ? hour : null;
    } catch {
      chosen = null;
    }
  }

  return chosen;
};

const choose = (hour: number): void => {
  chosen = hour;

  try {
    localStorage.setItem(STORAGE_KEY, String(hour));
  } catch {
    // Storage can be unavailable. The hour then lasts until the page is left.
  }

  chooseTheme(hour >= DUSK ? 'dark' : 'light');

  for (const listener of listeners) {
    listener();
  }
};

/**
 * The hour of the scene. It decides the theme of the page, and a theme picked in the header decides
 * the hour: the one the visitor chose last if it belongs to that theme, otherwise a typical one.
 */
export const useHour = (): readonly [hour: number, choose: (hour: number) => void] => {
  const dark = useTheme() === 'dark';
  const last = useSyncExternalStore(subscribe, read, () => null);
  const typical = dark ? TWILIGHT : MORNING;

  return [last !== null && last >= DUSK === dark ? last : typical, choose];
};
