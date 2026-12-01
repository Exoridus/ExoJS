import { combineObservables, Observable, type ReadonlyObservable } from '@codexo/exojs';

describe('combineObservables', () => {
  test('projects every source in order and suppresses unchanged primitive results', () => {
    const health = new Observable(80);
    const maximum = new Observable(100);
    const ratio = combineObservables([health, maximum], (current, total) => current / total);
    const seen: number[] = [];
    const unsubscribe = ratio.subscribe(value => seen.push(value));

    expect(ratio.value).toBe(0.8);
    health.value = 40;
    maximum.value = 80;
    Observable.batch(() => {
      health.value = 20;
      maximum.value = 40;
    });

    expect(seen).toEqual([0.4, 0.5]);
    expect(ratio.value).toBe(0.5);
    unsubscribe();
  });

  test('notifies same-identity object results when a source is marked changed', () => {
    const player = new Observable({ health: 80 });
    const visible = new Observable(true);
    const selected = combineObservables([player, visible], (value, shown) => (shown ? value : null));
    const seen: Array<{ health: number } | null> = [];
    const unsubscribe = selected.subscribe(value => seen.push(value));
    const object = player.value;

    expect(selected.value).toBe(object);
    object.health = 60;
    player.markChanged();
    expect(selected.value).toBe(object);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(object);
    expect(seen[0]?.health).toBe(60);

    player.markChanged();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(object);
    unsubscribe();
    expect([player.subscriberCount, visible.subscriberCount]).toEqual([0, 0]);
  });

  test('computes lazily and reuses an unobserved result until a source changes', () => {
    const left = new Observable(2);
    const right = new Observable(3);
    let projections = 0;
    const total = combineObservables([left, right], (a, b) => {
      projections++;

      return a + b;
    });

    expect(projections).toBe(0);
    expect(total.value).toBe(5);
    expect(total.value).toBe(5);
    expect(projections).toBe(1);
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);

    left.value = 4;
    expect(projections).toBe(1);
    expect(total.value).toBe(7);
    expect(projections).toBe(2);
  });

  test('disconnects after the last listener and reconnects with current values', () => {
    const left = new Observable(1);
    const right = new Observable(10);
    const total = combineObservables([left, right], (a, b) => a + b);
    const seen: number[] = [];
    const unsubscribe = total.subscribe(value => seen.push(value));
    const other = total.subscribe(() => undefined);

    expect([left.subscriberCount, right.subscriberCount]).toEqual([1, 1]);
    unsubscribe();
    unsubscribe();
    expect([left.subscriberCount, right.subscriberCount]).toEqual([1, 1]);
    other();
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);

    left.value = 5;
    const reconnect = total.subscribe(value => seen.push(value));
    expect(total.value).toBe(15);
    right.value = 20;
    expect(seen).toEqual([25]);
    reconnect();
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);
  });

  test('subscribes once to repeated sources while retaining every argument position', () => {
    const value = new Observable(2);
    const separator = new Observable(' / ');
    const subscribe = vi.spyOn(value, 'subscribe');
    const text = combineObservables([value, separator, value], (first, middle, last) => `${first}${middle}${last}`);
    const seen: string[] = [];
    const unsubscribe = text.subscribe(next => seen.push(next));

    expect(text.value).toBe('2 / 2');
    expect(subscribe).toHaveBeenCalledOnce();
    value.value = 3;
    expect(seen).toEqual(['3 / 3']);
    unsubscribe();
    expect([value.subscriberCount, separator.subscriberCount]).toEqual([0, 0]);
    subscribe.mockRestore();
  });

  test('retains the original source list when its caller replaces or appends entries', () => {
    const left = new Observable(1);
    const right = new Observable(2);
    const replacement = new Observable(100);
    const sources = [left, right];
    const total = combineObservables(sources, (...values) => values.reduce((sum, value) => sum + value, 0));

    sources[0] = replacement;
    sources.push(replacement);
    const seen: number[] = [];
    const unsubscribe = total.subscribe(value => seen.push(value));

    expect(total.value).toBe(3);
    expect(replacement.subscriberCount).toBe(0);
    left.value = 4;
    replacement.value = 200;
    expect(seen).toEqual([6]);
    unsubscribe();
  });

  test('batches shared dependencies into one projection with their final values', () => {
    const value = new Observable(1);
    const doubled = value.map(next => next * 2);
    let projections = 0;
    const text = combineObservables([value, doubled], (current, twice) => {
      projections++;

      return `${current}:${twice}`;
    });
    const seen: string[] = [];
    const unsubscribe = text.subscribe(next => seen.push(next));

    Observable.batch(() => {
      value.value = 2;
      Observable.batch(() => {
        value.value = 3;
      });
    });

    expect(seen).toEqual(['3:6']);
    expect(projections).toBe(2);
    value.value = 4;
    expect(seen).toEqual(['3:6', '4:8']);
    expect(projections).toBe(3);
    unsubscribe();
    expect(value.subscriberCount).toBe(0);
  });

  test('retries a failed initial projection without retaining unreachable subscriptions', () => {
    const left = new Observable(1);
    const right = new Observable(2);
    let fail = true;
    const total = combineObservables([left, right], (a, b) => {
      if (fail) {
        throw new Error('projection failed');
      }

      return a + b;
    });
    const seen: number[] = [];

    expect(() => total.subscribe(value => seen.push(value))).toThrow('projection failed');
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);
    fail = false;
    const unsubscribe = total.subscribe(value => seen.push(value));
    right.value = 3;
    expect(seen).toEqual([4]);
    unsubscribe();
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);
  });

  test('releases earlier sources if a later source cannot subscribe', () => {
    const left = new Observable(1);
    const right = new Observable(2);
    let fail = true;
    const external: ReadonlyObservable<number> = {
      get value() {
        return right.value;
      },
      subscribe(listener) {
        if (fail) {
          throw new Error('source unavailable');
        }

        return right.subscribe(listener);
      },
      map: project => right.map(project),
    };
    const total = combineObservables([left, external], (a, b) => a + b);

    expect(() => total.subscribe(() => undefined)).toThrow('source unavailable');
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);
    fail = false;
    const seen: number[] = [];
    const unsubscribe = total.subscribe(value => seen.push(value));
    right.value = 3;
    expect(seen).toEqual([4]);
    unsubscribe();
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);
  });

  test('retries a projection that failed during a notification', () => {
    const left = new Observable(1);
    const right = new Observable(1);
    let fail = false;
    const total = combineObservables([left, right], (a, b) => {
      if (fail) {
        throw new Error('projection failed');
      }

      return a + b;
    });
    const seen: number[] = [];
    const unsubscribe = total.subscribe(value => seen.push(value));

    fail = true;
    expect(() => (left.value = 2)).toThrow('projection failed');
    expect(seen).toEqual([]);
    fail = false;
    expect(total.value).toBe(3);
    right.value = 2;
    expect(seen).toEqual([4]);
    unsubscribe();
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);
  });

  test('delivers a reentrant source change after the current notification round', () => {
    const left = new Observable(1);
    const right = new Observable(10);
    const total = combineObservables([left, right], (a, b) => a + b);
    const seen: string[] = [];
    const first = total.subscribe(value => {
      seen.push(`first:${value}`);

      if (value === 12) {
        right.value = 20;
      }
    });
    const second = total.subscribe(value => seen.push(`second:${value}`));

    left.value = 2;
    expect(seen).toEqual(['first:12', 'second:12', 'first:22', 'second:22']);
    first();
    second();
    expect([left.subscriberCount, right.subscriberCount]).toEqual([0, 0]);
  });

  test('evaluates an empty source list lazily as a constant', () => {
    let projections = 0;
    const constant = combineObservables([], () => ++projections);

    expect(projections).toBe(0);
    expect(constant.value).toBe(1);
    const unsubscribe = constant.subscribe(() => undefined);
    expect(constant.value).toBe(1);
    unsubscribe();
    expect(projections).toBe(1);
  });
});

test('retains outer projection arguments when a source getter synchronizes another source', () => {
  const left = new Observable(1);
  const backing = new Observable(10);
  let synchronize = false;
  const external: ReadonlyObservable<number> = {
    get value() {
      if (synchronize) {
        synchronize = false;
        left.value = 2;
      }

      return backing.value;
    },
    subscribe: listener => backing.subscribe(listener),
    map: project => backing.map(project),
  };
  const total = combineObservables([left, external], (a, b) => a + b);
  const seen: number[] = [];
  const unsubscribe = total.subscribe(value => seen.push(value));

  try {
    expect(total.value).toBe(11);
    synchronize = true;
    backing.value = 11;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Number.isFinite)).toBe(true);
    expect(total.value).toBe(13);
  } finally {
    unsubscribe();
    expect([left.subscriberCount, backing.subscriberCount]).toEqual([0, 0]);
  }
});
