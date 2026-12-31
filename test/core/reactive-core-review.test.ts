import { combineObservables } from '#core/combineObservables';
import { computed } from '#core/computed';
import { Observable, type ReadonlyObservable } from '#core/Observable';
import { ReactiveEffect } from '#core/ReactiveEffect';

describe('reactive core independent review', () => {
  test.each(['map', 'combine'] as const)('rejects observable writes from an explicit %s projection', kind => {
    const source = new Observable(1);
    const destination = new Observable(0);

    const project = (value: number): number => {
      destination.value = value;

      return value;
    };

    const result = kind === 'map' ? source.map(project) : combineObservables([source], project);

    expect(() => result.value).toThrow(TypeError);
    expect(destination.value).toBe(0);
  });

  test('an ordinary source replacement preserves equal mapped object results', () => {
    const source = new Observable(1);
    const unchanged = { label: 'stable' };
    const project = vi.fn(() => unchanged);
    const mapped = source.map(project);
    const observed = vi.fn();
    const stop = mapped.subscribe(observed);
    const effectBody = vi.fn(() => {
      void mapped.value;
    });
    const effect = new ReactiveEffect(effectBody);

    try {
      source.value = 2;

      expect(project).toHaveBeenCalledTimes(2);
      expect(observed).not.toHaveBeenCalled();
      expect(effectBody).toHaveBeenCalledOnce();
    } finally {
      effect.destroy();
      stop();
    }

    expect(source.subscriberCount).toBe(0);
  });

  test('rejects a callable thenable returned by a computed reader', () => {
    const thenable = Object.assign(() => 1, {
      then: (resolve: (value: number) => void): void => resolve(1),
    });

    expect(() => computed((() => thenable) as never).value).toThrow(/Promise/);
  });

  test('a failed newly selected computed keeps a recovery path to its source', () => {
    const enabled = new Observable(false);
    const source = new Observable(0);
    const conditional = computed(() => {
      const current = source.value;

      if (current === 0) {
        throw new Error('temporarily unavailable');
      }

      return current;
    });
    const selected = computed(() => (enabled.value ? conditional.value : -1));
    const seen: number[] = [];
    const effect = new ReactiveEffect(() => {
      seen.push(selected.value);
    });

    try {
      expect(() => {
        enabled.value = true;
      }).toThrow('temporarily unavailable');
      source.value = 2;

      expect(seen).toEqual([-1, 2]);
    } finally {
      effect.destroy();
    }

    expect([enabled.subscriberCount, source.subscriberCount]).toEqual([0, 0]);
  });

  test('a changed branch does not validate an obsolete failing dependency', () => {
    const enabled = new Observable(true);
    const source = new Observable(1);
    const conditional = computed(() => {
      const current = source.value;

      if (current === 0) {
        throw new Error('obsolete dependency');
      }

      return current;
    });
    const selected = computed(() => (enabled.value ? conditional.value : -1));
    const seen: number[] = [];
    const stop = selected.subscribe(value => seen.push(value));

    try {
      Observable.batch(() => {
        source.value = 0;
        enabled.value = false;
      });

      expect(selected.value).toBe(-1);
      expect(seen).toEqual([-1]);
      expect(source.subscriberCount).toBe(0);
    } finally {
      stop();
    }
  });

  test('a failed effect retries when a newly tracked memo recovers its previous equal value', () => {
    const enabled = new Observable(false);
    const source = new Observable(1);
    const conditional = computed(() => {
      const current = source.value;

      if (current === 0) {
        throw new Error('temporarily unavailable');
      }

      return current % 2;
    });
    expect(conditional.value).toBe(1);
    const seen: number[] = [];
    const effect = new ReactiveEffect(() => {
      seen.push(enabled.value ? conditional.value : -1);
    });

    try {
      source.value = 0;
      expect(() => {
        enabled.value = true;
      }).toThrow('temporarily unavailable');
      source.value = 3;

      expect(seen).toEqual([-1, 1]);
    } finally {
      effect.destroy();
    }

    expect([enabled.subscriberCount, source.subscriberCount]).toEqual([0, 0]);
  });

  test('an explicit foreign handle can synchronously publish while subscribing', () => {
    let value = 1;
    const listeners = new Set<(next: number) => void>();
    const foreign: ReadonlyObservable<number> = {
      get value() {
        return value;
      },
      subscribe(listener) {
        listeners.add(listener);
        listener(value);

        return () => {
          listeners.delete(listener);
        };
      },
      map: project => combineObservables([foreign], project),
    };
    const result = combineObservables([foreign], current => current * 2);
    const seen: number[] = [];
    const stop = result.subscribe(next => seen.push(next));

    try {
      expect(result.value).toBe(2);
      value = 3;

      for (const listener of listeners) {
        listener(value);
      }

      expect(result.value).toBe(6);
      expect(seen.at(-1)).toBe(6);
    } finally {
      stop();
    }

    expect(listeners.size).toBe(0);
  });
});
