import { combineObservables } from '#core/combineObservables';
import { computed } from '#core/computed';
import { ReactiveEffect } from '#core/ReactiveEffect';
import { Observable, type ReadonlyObservable } from '#core/Observable';
import { observeSource, readObservable } from '#core/reactivity';
import { ObservableVector } from '#math/ObservableVector';

const diamond = (source: ReadonlyObservable<number>, levels: number): ReadonlyObservable<number> => {
  let result = source;

  for (let level = 0; level < levels; level++) {
    const previous = result;
    const left = computed(() => previous.value);
    const right = computed(() => previous.value);
    result = computed(() => left.value + right.value);
  }

  return result;
};

describe('shared memo validation', () => {
  test.each([false, true])('validates each shared diamond once per demand (observed: %s)', observed => {
    let versionReads = 0;
    class CountedObservable extends Observable<number> {
      public override _version(): number {
        versionReads++;

        return super._version();
      }
    }
    const source = new CountedObservable(1);
    const total = diamond(source, 12);
    const stop = observed ? observeSource(total, () => undefined) : () => undefined;

    try {
      expect(total.value).toBe(4096);
      versionReads = 0;
      expect(total.value).toBe(4096);
      // Two distinct leaves read the source; the 4096 graph paths do not
      // repeatedly validate the same shared memo.
      expect(versionReads).toBe(2);

      Observable.batch(() => {
        source.value = 2;
        expect(total.value).toBe(8192);
        source.value = 3;
        expect(total.value).toBe(12288);
      });
      versionReads = 0;
      expect(total.value).toBe(12288);
      expect(versionReads).toBe(2);
    } finally {
      stop();
    }

    expect(source.subscriberCount).toBe(0);
    source.value = 4;
    expect(total.value).toBe(16384);
  });

  test.each([false, true])('polls an unversioned foreign source once per fresh demand (observed: %s)', observed => {
    let current = 1;
    let reads = 0;
    const listeners = new Set<(value: number) => void>();
    const foreign: ReadonlyObservable<number> = {
      get value() {
        reads++;

        return current;
      },
      subscribe(listener) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      map: project => combineObservables([foreign], project),
    };
    const total = diamond(
      computed(() => readObservable(foreign)),
      12,
    );
    const stop = observed ? observeSource(total, () => undefined) : () => undefined;

    try {
      expect(total.value).toBe(4096);
      reads = 0;
      current = 2;
      expect(total.value).toBe(8192);
      expect(reads).toBe(1);
      reads = 0;
      expect(total.value).toBe(8192);
      expect(reads).toBe(1);
      current = 3;

      for (const listener of listeners) {
        listener(current);
      }

      expect(total.value).toBe(12288);
    } finally {
      stop();
    }

    expect(listeners.size).toBe(0);
    current = 4;
    expect(total.value).toBe(16384);
  });

  test.each(['cell', 'vector'] as const)('ends memo reuse when an allowed source getter writes an unobserved %s', kind => {
    const cell = new Observable(1);
    const vector = new ObservableVector(null, 0, 1, 0);
    const memo = computed(() => (kind === 'cell' ? cell.value : vector.x));
    const foreign: ReadonlyObservable<readonly number[]> = {
      get value() {
        const before = memo.value;

        if (kind === 'cell') {
          cell.value = before + 1;
        } else {
          vector.x = before + 1;
        }

        return [before, memo.value];
      },
      subscribe: () => () => undefined,
      map: project => combineObservables([foreign], project),
    };
    const sampled = combineObservables([foreign], value => value);

    expect(sampled.value).toEqual([1, 2]);
    expect(sampled.value).toEqual([2, 3]);
    expect(cell.subscriberCount).toBe(0);
  });

  test('plain computed and effect callbacks receive no automatic receiver', () => {
    const memo = computed(function (this: unknown) {
      expect(this).toBeUndefined();

      return 1;
    });

    expect(memo.value).toBe(1);

    const effect = new ReactiveEffect(function (this: unknown) {
      expect(this).toBeUndefined();
    });

    effect.destroy();
  });
});
