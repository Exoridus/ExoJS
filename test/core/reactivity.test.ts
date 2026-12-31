import { computed } from '#core/computed';
import { createState } from '#core/createState';
import { DestroyScope } from '#core/DestroyScope';
import { ReactiveEffect } from '#core/ReactiveEffect';
import { Observable, type ReadonlyObservable } from '#core/Observable';
import { observeSource, readObservable, untrack, withNativePreparation } from '#core/reactivity';
import { ObservableSize } from '#math/ObservableSize';
import { ObservableVector } from '#math/ObservableVector';

describe('tracked state and memoization', () => {
  test('switches dynamic dependencies and releases an unobserved chain', () => {
    const chooseLeft = new Observable(true);
    const left = new Observable(1);
    const right = new Observable(2);
    const selected = computed(() => (chooseLeft.value ? left.value : right.value));
    const outer = computed(() => selected.value * 2);
    const seen: number[] = [];
    const stop = outer.subscribe(value => seen.push(value));

    expect([left.subscriberCount, right.subscriberCount]).toEqual([1, 0]);
    chooseLeft.value = false;
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 1]);
    left.value = 9;
    right.value = 3;
    expect(seen).toEqual([4, 6]);
    stop();
    expect([chooseLeft.subscriberCount, left.subscriberCount, right.subscriberCount]).toEqual([0, 0, 0]);
    right.value = 7;
    expect(outer.value).toBe(14);
    expect(right.subscriberCount).toBe(0);
  });

  test('validates equal upstream results without rerunning downstream computations', () => {
    const count = new Observable(1);
    const parity = vi.fn(() => count.value % 2);
    const left = computed(parity);
    const double = vi.fn(() => left.value * 2);
    const right = computed(double);
    const seen: number[] = [];
    const stop = right.subscribe(value => seen.push(value));

    count.value = 3;
    expect(right.value).toBe(2);
    expect(parity).toHaveBeenCalledTimes(2);
    expect(double).toHaveBeenCalledOnce();
    expect(seen).toEqual([]);
    count.value = 4;
    expect(seen).toEqual([0]);
    stop();
  });

  test('settles a diamond and invalidates before public batch notifications', () => {
    const value = new Observable(1);
    const left = computed(() => value.value * 2);
    const right = computed(() => value.value * 3);
    const join = vi.fn(() => left.value + right.value);
    const total = computed(join);
    const invalidated = vi.fn();
    const stop = observeSource(total, invalidated);
    const seen: number[] = [];
    const stopPublic = total.subscribe(result => seen.push(result));

    Observable.batch(() => {
      value.value = 2;
      expect(invalidated).toHaveBeenCalledOnce();
      expect(total.value).toBe(10);
      value.value = 3;
      expect(total.value).toBe(15);
      value.value = 4;
      value.value = 5;
      expect(seen).toEqual([]);
    });

    expect(seen).toEqual([25]);
    expect(join).toHaveBeenCalledTimes(4);
    stopPublic();
    stop();
  });

  test('preserves explicit mutable revisions without forcing unchanged immutable results', () => {
    const item = { count: 1 };
    const source = new Observable(item);
    const same = computed(() => source.value);
    const seen: object[] = [];
    const stop = same.subscribe(value => seen.push(value));

    source.value = item;
    expect(seen).toEqual([]);
    source.mutate(value => {
      value.count++;
    });
    expect(seen).toEqual([item]);
    source.markChanged();
    expect(seen).toEqual([item, item]);
    stop();
  });

  test('tracks vector and size components with fresh reads after suspension', () => {
    const vector = new ObservableVector(null, 0, 2, 3);
    const size = new ObservableSize(() => undefined, 4, 5);
    const result = computed(() => vector.x + size.height);
    const seen: number[] = [];
    const stop = result.subscribe(value => seen.push(value));

    Observable.batch(() => {
      vector.x = 7;
      size.height = 9;
      expect(result.value).toBe(16);
    });

    expect(seen).toEqual([16]);
    stop();
    vector.x = 10;
    expect(result.value).toBe(19);
  });

  test('retries failures and detects computed cycles without corrupting tracking', () => {
    const value = new Observable(1);
    let fail = true;
    const result = computed(() => {
      const current = value.value;

      if (fail) {
        throw new Error('retry');
      }

      return current;
    });

    expect(() => result.value).toThrow('retry');
    fail = false;
    expect(result.value).toBe(1);
    const cycle: ReadonlyObservable<number> = computed(() => cycle.value);
    expect(() => cycle.value).toThrow(/cycle/i);
    expect(() => cycle.value).toThrow(/cycle/i);
    expect(computed(() => value.value + 1).value).toBe(2);
  });

  test('untrack nests, restores after exceptions and lets inner memos track themselves', () => {
    const source = new Observable(1);
    const other = new Observable(10);
    const inner = computed(() => other.value * 2);
    const reads = vi.fn(() => {
      const result = source.value;

      expect(() =>
        untrack(() =>
          untrack(() => {
            throw new Error('nested');
          }),
        ),
      ).toThrow('nested');

      return result + untrack(() => inner.value);
    });
    const result = computed(reads);
    const stop = result.subscribe(() => undefined);

    other.value = 20;
    expect(result.value).toBe(21);
    expect(inner.value).toBe(40);
    expect(reads).toHaveBeenCalledOnce();
    source.value = 2;
    expect(result.value).toBe(42);
    stop();
  });

  test('adapts explicit foreign handles conservatively without pretending their getter tracks', () => {
    let value = 1;
    const listeners = new Set<(value: number) => void>();
    const foreign: ReadonlyObservable<number> = {
      get value() {
        return value;
      },
      subscribe(listener) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      map: project => computed(() => readObservable(foreign)).map(project),
    };
    const result = computed(() => readObservable(foreign));
    const seen: number[] = [];
    const stop = result.subscribe(next => seen.push(next));

    value = 2;
    expect(result.value).toBe(2);
    value = 3;
    listeners.forEach(listener => listener(value));
    expect(seen).toEqual([3]);
    stop();
    expect(listeners.size).toBe(0);
  });

  test('rejects model writes and promises in pure calculations, including untrack', () => {
    const state = new Observable(1);
    expect(
      () =>
        computed(() => {
          state.value = 2;

          return 0;
        }).value,
    ).toThrow(TypeError);
    expect(
      () =>
        computed(() =>
          untrack(() => {
            state.markChanged();

            return 0;
          }),
        ).value,
    ).toThrow(TypeError);
    expect(() => computed((() => Promise.resolve(1)) as never).value).toThrow(/Promise/);
    expect(state.value).toBe(1);
    const geometry = new ObservableVector(null);
    expect(() =>
      withNativePreparation(() => {
        geometry.x = 10;
      }),
    ).not.toThrow();
    expect(() =>
      withNativePreparation(() => {
        state.value = 3;
      }),
    ).toThrow(TypeError);
    expect(() =>
      withNativePreparation(
        () =>
          computed(() => {
            geometry.x = 11;

            return 0;
          }).value,
      ),
    ).toThrow(TypeError);
  });
});

describe('state tuples and decorators', () => {
  test('allocates stable functions, stores functions and runs updaters once untracked', () => {
    const initial = (): number => 1;
    const next = (): number => 2;
    const [callback, setCallback] = createState(initial);
    expect(callback()).toBe(initial);
    setCallback(() => next);
    expect(callback()).toBe(next);
    const state = createState(1);
    const [read, write] = state;
    const updater = vi.fn((previous: number) => previous + 1);
    write(updater);
    expect(updater).toHaveBeenCalledExactlyOnceWith(1);
    expect(state[0]).toBe(read);
    expect(state[1]).toBe(write);
    expect(read()).toBe(2);
    expect(() =>
      write(() => {
        throw new Error('unchanged');
      }),
    ).toThrow('unchanged');
    expect(read()).toBe(2);
    const cause = new Observable(0);
    const effect = new ReactiveEffect(() => {
      void cause.value;
      write(previous => previous + 1);
    });
    expect(read()).toBe(3);
    write(10);
    expect(read()).toBe(10);
    cause.value++;
    expect(read()).toBe(11);
    effect.destroy();
  });

  test('struct values are shallow accessor data; spread snapshots and explicit handles keep identity', () => {
    const shared = new Observable(3);
    const state = Observable.struct({ count: 1, list: [1], shared });
    const copy = { ...state };
    const result = computed(() => state.count + state.list.length + state.shared.value);
    const seen: number[] = [];
    const stop = result.subscribe(value => seen.push(value));
    state.list.push(2);
    expect(result.value).toBe(5);
    state.list = [...state.list];
    expect(result.value).toBe(6);
    state.count++;
    expect(copy.count).toBe(1);
    expect(copy.shared).toBe(shared);
    expect(() => Object.assign(state, { extra: 1 })).toThrow(TypeError);
    expect(JSON.parse(JSON.stringify(Observable.struct({ count: 2 })))).toEqual({ count: 2 });
    expect(seen).toEqual([6, 7]);
    stop();
  });
});

describe('owned synchronous effects', () => {
  test('runs initially, coalesces batches, cleans before rerun and releases its scope', () => {
    const source = new Observable(0);
    const events: string[] = [];
    const scope = new DestroyScope();
    scope.track(
      new ReactiveEffect(() => {
        const value = source.value;
        events.push(`run ${value}`);

        return () => {
          events.push(`clean ${value}`);
        };
      }),
    );

    Observable.batch(() => {
      source.value = 1;
      source.value = 2;
    });
    expect(events).toEqual(['run 0', 'clean 0', 'run 2']);
    scope.destroy();
    expect(events).toEqual(['run 0', 'clean 0', 'run 2', 'clean 2']);
    expect(source.subscriberCount).toBe(0);
    source.value = 3;
    expect(events).toHaveLength(4);
  });

  test('skips unchanged computed output and removes destroyed pending work', () => {
    const source = new Observable(1);
    const parity = computed(() => source.value % 2);
    const run = vi.fn(() => {
      void parity.value;
    });
    const effect = new ReactiveEffect(run);
    source.value = 3;
    expect(run).toHaveBeenCalledOnce();
    Observable.batch(() => {
      source.value = 4;
      effect.destroy();
    });
    expect(run).toHaveBeenCalledOnce();
    expect(source.subscriberCount).toBe(0);
  });

  test('continues independent queued work after a cleanup throws and stays usable', () => {
    const source = new Observable(0);
    const seen: number[] = [];
    let cleanupThrows = true;
    const effect = new ReactiveEffect(() => {
      seen.push(source.value);

      return () => {
        if (cleanupThrows) {
          throw new Error('cleanup');
        }
      };
    });
    const other = new ReactiveEffect(() => {
      void source.value;
    });
    expect(() => {
      source.value = 1;
    }).toThrow('cleanup');
    expect(seen).toEqual([0, 1]);
    cleanupThrows = false;
    source.value = 2;
    expect(seen).toEqual([0, 1, 2]);
    effect.destroy();
    other.destroy();
    expect(source.subscriberCount).toBe(0);
  });

  test('retries an effect after its upstream computed failed in a previous delivery', () => {
    const source = new Observable(0);
    const derived = computed(() => {
      const value = source.value;

      if (value === 1) {
        throw new Error('temporary');
      }

      return value;
    });
    const seen: number[] = [];
    const effect = new ReactiveEffect(() => {
      seen.push(derived.value);
    });
    expect(() => {
      source.value = 1;
    }).toThrow('temporary');
    source.value = 2;
    expect(seen).toEqual([0, 2]);
    effect.destroy();
    expect(source.subscriberCount).toBe(0);
  });

  test('destroy inside a rerun releases a newly returned cleanup immediately', () => {
    const source = new Observable(0);
    const cleaned: number[] = [];
    const effect = new ReactiveEffect(() => {
      const value = source.value;

      if (value === 1) {
        effect.destroy();
      }

      return () => {
        cleaned.push(value);
      };
    });
    source.value = 1;
    expect(cleaned).toEqual([0, 1]);
    expect(source.subscriberCount).toBe(0);
    source.value = 2;
    expect(cleaned).toEqual([0, 1]);
  });

  test('bounds self-writing reactions and cleans a failed initial construction', () => {
    const source = new Observable(0);
    expect(
      () =>
        new ReactiveEffect(() => {
          source.value++;
        }),
    ).toThrow(RangeError);
    expect(source.subscriberCount).toBe(0);
    const calls = vi.fn();
    const effect = new ReactiveEffect(() => {
      void source.value;
      calls();
    });
    source.value++;
    expect(calls).toHaveBeenCalledTimes(2);
    effect.destroy();
  });
});
