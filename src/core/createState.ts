import { Observable } from './Observable';
import { untrack } from './reactivity';

/** Stable tracked reader returned by {@link createState}. */
export type StateReader<T> = () => T;

/** Functions passed to a state setter are always updaters; wrap a new function value in an updater. */
export type StateSetter<T> = (value: Exclude<T, (...args: never[]) => unknown> | ((previous: T) => T)) => void;

/**
 * Create one cell, two stable closures and one tuple, independent of lifecycle
 * or invocation order. The initial argument is stored verbatim, including a
 * function. Setter functions run exactly once and untracked; if one throws,
 * this cell is unchanged. Set a function value with `setCallback(() => next)`.
 */
export const createState = <T>(initial: T): readonly [StateReader<T>, StateSetter<T>] => {
  const cell = new Observable(initial);
  const read = (): T => cell.value;

  const write: StateSetter<T> = value => {
    const next = typeof value === 'function' ? untrack(() => (value as (previous: T) => T)(cell.value)) : value;
    cell.value = next;
  };

  return [read, write];
};
