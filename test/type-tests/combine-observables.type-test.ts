import { combineObservables, Observable, type ReadonlyObservable } from '@codexo/exojs';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(): T => true as T;

const health = new Observable(100);
const name = new Observable('Hero');
const available = new Observable(true);

// Inline arrays infer tuples without an annotation, cast or explicit generic.
const title = combineObservables([health, name, available], (hp, playerName, ready) => {
  assertType<Equal<typeof hp, number>>();
  assertType<Equal<typeof playerName, string>>();
  assertType<Equal<typeof ready, boolean>>();

  return `${playerName}: ${hp.toFixed()}${ready ? ' ready' : ''}`;
});
assertType<Equal<typeof title, ReadonlyObservable<string>>>();

const sources = [health, available] as const;
const status = combineObservables(sources, (hp, ready) => (hp > 0 && ready ? 'ready' : 'blocked'));
assertType<Equal<typeof status, ReadonlyObservable<'ready' | 'blocked'>>>();

const numbers: ReadonlyArray<ReadonlyObservable<number>> = [health, new Observable(50)];
const total = combineObservables(numbers, (...values) => {
  assertType<Equal<typeof values, number[]>>();

  return values.reduce((sum, value) => sum + value, 0);
});
assertType<Equal<typeof total, ReadonlyObservable<number>>>();

const constant = combineObservables([], () => 42);
assertType<Equal<typeof constant, ReadonlyObservable<number>>>();
export const mapped: ReadonlyObservable<number> = title.map(text => text.length);

// @ts-expect-error a derived value cannot be assigned
title.value = 'Changed';
// @ts-expect-error every source must implement the observable contract
combineObservables([health, 100], () => 0);
// @ts-expect-error a projection parameter must match its source's value
combineObservables([health, name], (hp: string, playerName: string) => hp + playerName);

combineObservables([health, name], (hp, playerName) => {
  // @ts-expect-error the numeric input does not widen to any
  hp.toUpperCase();
  // @ts-expect-error the string input does not widen to any
  playerName.toFixed();

  return hp;
});
