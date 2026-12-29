import type { Application } from '#core/Application';
import { notifyCoroutineSettlement, observeCoroutineSettlement } from '#core/coroutineSettlement';
import { type Coroutine, CoroutineSystem } from '#core/CoroutineSystem';
import { DestroyScope } from '#core/DestroyScope';
import type { FrameBudget } from '#core/FrameBudget';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { SceneCoroutines } from '#core/scene/SceneCoroutines';
import { SceneState } from '#core/scene/SceneState';
import type { Destroyable } from '#core/types';
import { seconds } from '#core/units';

/**
 * The facade is a view onto the application-wide system, so a spec needs the
 * real driver behind it - what it asserts is which coroutines that driver is
 * allowed to step. Scope transitions are driven by hand: flip the state or
 * pause flag, then `_sync()`, exactly as SceneScope does.
 */
const createHarness = (
  initial: SceneState = SceneState.Active,
): {
  app: Application;
  system: CoroutineSystem;
  coroutines: SceneCoroutines;
  frame: () => void;
  set: (next: { state?: SceneState; paused?: boolean }) => void;
} => {
  const system = new CoroutineSystem({ budget: seconds(1) });
  const app = { coroutines: system } as unknown as Application;
  const budget: FrameBudget = { timeRemaining: () => seconds(1) };
  let state = initial;
  let paused = false;
  const coroutines = new SceneCoroutines(
    app,
    () => state,
    () => paused,
  );

  return {
    app,
    system,
    coroutines,
    frame: (): void => {
      system.postFrame(seconds(0.016), budget);
    },
    set: next => {
      state = next.state ?? state;
      paused = next.paused ?? paused;
      coroutines._sync();
    },
  };
};

const countTo = function* (limit: number, log: number[]): Generator<void, number> {
  let i = 0;

  while (i < limit) {
    i++;
    log.push(i);
    yield;
  }

  return i;
};

describe('SceneCoroutines', () => {
  test('queue() delegates to the application-wide system and tracks the handle', () => {
    const log: number[] = [];
    const { system, coroutines, frame } = createHarness();

    const coroutine = coroutines.queue(countTo(3, log));

    expect(system.pending).toBe(1);
    expect(coroutines.pending).toBe(1);

    frame();

    expect(log).toEqual([1]);
    expect(coroutine.status).toBe('running');
  });

  test('a coroutine queued while the scope is dormant waits for activation', () => {
    const log: number[] = [];
    const { coroutines, frame, set } = createHarness(SceneState.Ready);

    coroutines.queue(countTo(3, log));

    frame();
    frame();

    expect(log).toEqual([]);

    set({ state: SceneState.Active });
    frame();

    expect(log).toEqual([1]);
  });

  test('suspension holds the body and restore resumes it where it left off', () => {
    const log: number[] = [];
    const { coroutines, frame, set } = createHarness();

    coroutines.queue(countTo(4, log));

    frame();
    expect(log).toEqual([1]);

    set({ state: SceneState.Suspended });
    frame();
    frame();
    expect(log).toEqual([1]);

    set({ state: SceneState.Active });
    frame();
    expect(log).toEqual([1, 2]);
  });

  test('a coroutine cancelled while held stays cancelled and is dropped by the next sync', () => {
    const log: number[] = [];
    const { coroutines, frame, set } = createHarness();

    const cancelled = coroutines.queue(countTo(4, log));

    frame();
    set({ state: SceneState.Suspended });
    cancelled.cancel();
    set({ state: SceneState.Active });

    expect(cancelled.status).toBe('cancelled');
    expect(coroutines.pending).toBe(0);

    frame();
    expect(log).toEqual([1]);
  });

  describe('pause policy', () => {
    test("'always' keeps advancing across a pause", () => {
      const log: number[] = [];
      const { coroutines, frame, set } = createHarness();

      coroutines.queue(countTo(4, log));

      set({ paused: true });
      frame();

      expect(log).toEqual([1]);
    });

    test("'active' freezes on pause and resumes on resume", () => {
      const log: number[] = [];
      const { coroutines, frame, set } = createHarness();

      coroutines.queue(countTo(4, log), { when: SceneAvailability.Active });

      frame();
      expect(log).toEqual([1]);

      set({ paused: true });
      frame();
      expect(log).toEqual([1]);

      set({ paused: false });
      frame();
      expect(log).toEqual([1, 2]);
    });

    test("'paused' runs only while the scene is paused, from the moment it is queued", () => {
      const log: number[] = [];
      const { coroutines, frame, set } = createHarness();

      coroutines.queue(countTo(4, log), { when: SceneAvailability.Paused });

      frame();
      expect(log).toEqual([]);

      set({ paused: true });
      frame();
      expect(log).toEqual([1]);

      set({ paused: false });
      frame();
      expect(log).toEqual([1]);
    });

    test("'active' queued while the scene is already paused waits for resume", () => {
      const log: number[] = [];
      const { coroutines, frame, set } = createHarness();

      set({ paused: true });
      coroutines.queue(countTo(4, log), { when: SceneAvailability.Active });
      frame();

      expect(log).toEqual([]);

      set({ paused: false });
      frame();

      expect(log).toEqual([1]);
    });
  });

  test('destroy() cancels everything the scene owns', async () => {
    const log: number[] = [];
    const { system, coroutines, frame } = createHarness();

    const coroutine = coroutines.queue(countTo(4, log));

    frame();
    coroutines.destroy();

    expect(coroutine.status).toBe('cancelled');
    expect(coroutines.pending).toBe(0);
    await expect(coroutine.done).rejects.toMatchObject({ name: 'AbortError' });

    frame();
    expect(system.pending).toBe(0);
  });

  test('add() takes over a coroutine queued on the application-wide system', () => {
    const log: number[] = [];
    const { app, coroutines, frame, set } = createHarness();

    const coroutine = app.coroutines.queue(countTo(4, log));

    coroutines.add(coroutine);

    expect(coroutines.pending).toBe(1);

    frame();
    set({ state: SceneState.Suspended });
    frame();

    expect(log).toEqual([1]);
  });

  test.each(['done', 'failed', 'cancelled'] as const)('settlement releases %s handles without another scene operation', status => {
    const { coroutines, system, frame } = createHarness();
    const settled = coroutines.queue(function* () {
      yield;

      if (status === 'failed') {
        throw new Error('work failed');
      }

      return { chunks: [1, 2, 3] };
    });

    frame();

    if (status === 'cancelled') {
      settled.cancel();
    }

    frame();
    expect(settled.status).toBe(status);
    expect(system.pending).toBe(0);

    const retained = (coroutines as unknown as { _coroutines: ReadonlyMap<unknown, unknown> })._coroutines;

    expect(retained.has(settled)).toBe(false);

    const current = coroutines.queue(countTo(1, []));

    expect(retained.has(current)).toBe(true);
    expect(coroutines.pending).toBe(1);
    coroutines.add(settled);
    expect(retained.has(settled)).toBe(false);
    coroutines.destroy();
    system.destroy();
  });

  test('settlement releases a handle from every facade that tracks it', () => {
    const { app, coroutines, system, frame } = createHarness();
    const second = new SceneCoroutines(app, () => SceneState.Active);
    const coroutine = coroutines.queue(countTo(1, []));

    second.add(coroutine);
    second.add(coroutine);
    frame();
    frame();

    for (const facade of [coroutines, second]) {
      const retained = (facade as unknown as { _coroutines: ReadonlyMap<unknown, unknown> })._coroutines;

      expect(retained.has(coroutine)).toBe(false);
      facade.destroy();
    }

    system.destroy();
  });

  test('repeated active-scene batches release the final results without allocating promises', () => {
    const { coroutines, system, frame } = createHarness();
    const retained = (coroutines as unknown as { _coroutines: ReadonlyMap<unknown, unknown> })._coroutines;

    for (let batch = 0; batch < 4; batch++) {
      const handles = Array.from({ length: 64 }, () =>
        coroutines.queue(function* () {
          yield;

          return new Uint8Array(1024);
        }),
      );

      expect(retained.size).toBe(64);
      frame();
      frame();
      expect(handles.every(handle => handle.status === 'done')).toBe(true);
      expect(retained.size).toBe(0);
      expect(system.pending).toBe(0);

      for (const handle of handles) {
        expect((handle as unknown as { _promise: unknown })._promise).toBeNull();
      }
    }

    coroutines.destroy();
    system.destroy();
  });

  test.each([new Error('scope release failed'), undefined])(
    'teardown completes after a caller scope throws %s',
    async (failure: unknown) => {
      const { coroutines, system, frame } = createHarness();
      const closed: string[] = [];

      class FailingScope extends DestroyScope {
        public override untrack(item: Destroyable): boolean {
          super.untrack(item);

          throw failure;
        }
      }

      const scope = new FailingScope();

      const cleanup = (): void => {
        closed.push('first');

        throw new Error('generator cleanup failed');
      };

      const first = coroutines.queue(
        function* () {
          try {
            yield;
          } finally {
            cleanup();
          }
        },
        { scope },
      );
      const second = coroutines.queue(function* () {
        try {
          yield;
        } finally {
          closed.push('second');
        }
      });
      const outcome = first.done.catch(error => error as unknown);

      observeCoroutineSettlement(first as unknown as Coroutine<unknown, unknown>, () => {
        throw new Error('later observer failed');
      });

      frame();

      const failures: unknown[] = [];

      try {
        coroutines.destroy();
      } catch (error) {
        failures.push(error);
      }

      expect(failures).toEqual([failure]);
      expect(closed).toEqual(['first', 'second']);
      expect(first.status).toBe('cancelled');
      expect(second.status).toBe('cancelled');
      expect(scope.has(first)).toBe(false);
      expect(coroutines.pending).toBe(0);
      expect(await outcome).toBe(first.error);
      expect(first.error?.name).toBe('AbortError');
      expect(() => coroutines.destroy()).not.toThrow();
      system.destroy();
    },
  );

  test.each([new Error('observer failed'), undefined])(
    'settlement observers finish after a reentrant callback throws %s',
    (failure: unknown) => {
      const { app, coroutines, system } = createHarness();
      const coroutine = app.coroutines.queue(countTo(1, [])) as unknown as Coroutine<unknown, unknown>;
      const order: string[] = [];

      observeCoroutineSettlement(coroutine, settled => {
        order.push('first');
        notifyCoroutineSettlement(settled);
        observeCoroutineSettlement(settled, () => order.push('late'));
        coroutines.add(settled);

        throw failure;
      });

      coroutines.add(coroutine);

      const last = (): void => {
        order.push('last');

        throw new Error('later observer failed');
      };

      observeCoroutineSettlement(coroutine, last);
      observeCoroutineSettlement(coroutine, last);

      const failures: unknown[] = [];

      try {
        coroutine.cancel();
      } catch (error) {
        failures.push(error);
      }

      const retained = (coroutines as unknown as { _coroutines: ReadonlyMap<unknown, unknown> })._coroutines;

      expect(failures).toEqual([failure]);
      expect(order).toEqual(['first', 'late', 'last']);
      expect(retained.has(coroutine)).toBe(false);
      expect(coroutine.status).toBe('cancelled');
      notifyCoroutineSettlement(coroutine);
      coroutine.cancel();
      observeCoroutineSettlement(coroutine, () => order.push('after'));
      notifyCoroutineSettlement(coroutine);
      expect(order).toEqual(['first', 'late', 'last', 'after']);
      coroutines.destroy();
      system.destroy();
    },
  );

  describe.each(['scope', 'observer'] as const)('in-step %s release failures', source => {
    test.each(
      (['done', 'failed', 'self-cancel'] as const).flatMap(mode => [
        { mode, label: 'Error', thrown: new Error('release failed') },
        { mode, label: 'undefined', thrown: undefined },
        { mode, label: 'NaN', thrown: Number.NaN },
      ]),
    )('preserves step error routing after $mode ($label)', async ({ mode, thrown }) => {
      const { coroutines, system, frame } = createHarness();
      const failure: unknown = thrown;
      const bodyFailure = new Error('body failed');
      let finalized = 0;

      class FailingScope extends DestroyScope {
        public override untrack(item: Destroyable): boolean {
          super.untrack(item);

          throw failure;
        }
      }

      const scope = new FailingScope();
      const coroutine: Coroutine<number> = coroutines.queue(
        function* () {
          try {
            yield;

            if (mode === 'failed') {
              throw bodyFailure;
            }

            if (mode === 'self-cancel') {
              coroutine.cancel();
            }

            return 42;
          } finally {
            finalized++;
          }
        },
        source === 'scope' ? { scope } : {},
      );

      if (source === 'observer') {
        observeCoroutineSettlement(coroutine as unknown as Coroutine<unknown, unknown>, () => {
          throw failure;
        });
      }

      const done = coroutine.done.then(
        value => ({ value }),
        error => ({ error: error as unknown }),
      );
      const failures: unknown[] = [];

      frame();

      try {
        frame();
      } catch (error) {
        failures.push(error);
      }

      if (mode === 'failed') {
        expect(failures).toHaveLength(1);
        expect(failures[0]).toBe(failure);
      } else {
        expect(failures).toEqual([]);
      }

      expect(coroutine.status).toBe(mode === 'self-cancel' ? 'cancelled' : mode);
      expect(finalized).toBe(1);

      const outcome = await done;

      if (mode === 'done') {
        expect(outcome).toEqual({ value: 42 });
        expect(coroutine.result).toBe(42);
      } else {
        expect('error' in outcome).toBe(true);

        if ('error' in outcome) {
          expect(outcome.error).toBe(coroutine.error);
        }

        if (mode === 'failed') {
          expect(coroutine.error).toBe(bodyFailure);
        } else {
          expect(coroutine.error?.name).toBe('AbortError');
        }
      }

      const retained = (coroutines as unknown as { _coroutines: ReadonlyMap<unknown, unknown> })._coroutines;

      expect(retained.has(coroutine)).toBe(false);
      expect(scope.has(coroutine)).toBe(false);
      expect(() => frame()).not.toThrow();
      expect(system.pending).toBe(0);
      expect(finalized).toBe(1);
      coroutines.destroy();
      system.destroy();
    });

    test.each(['return', 'throw', 'rethrow'] as const)('a body may catch the release failure and then %s', continuation => {
      const { coroutines, system, frame } = createHarness();
      const failure: unknown = undefined;
      const caught: unknown[] = [];

      class FailingScope extends DestroyScope {
        public override untrack(item: Destroyable): boolean {
          super.untrack(item);

          throw failure;
        }
      }

      const coroutine: Coroutine<void> = coroutines.queue(
        function* () {
          yield;

          try {
            coroutine.cancel();
          } catch (error) {
            caught.push(error);
          }

          if (continuation === 'throw') {
            throw new Error('body failed after cancellation');
          }

          if (continuation === 'rethrow') {
            throw failure;
          }
        },
        source === 'scope' ? { scope: new FailingScope() } : {},
      );

      if (source === 'observer') {
        observeCoroutineSettlement(coroutine as unknown as Coroutine<unknown, unknown>, () => {
          throw failure;
        });
      }

      frame();

      const failures: unknown[] = [];

      try {
        frame();
      } catch (error) {
        failures.push(error);
      }

      expect(failures).toEqual([]);
      expect(caught).toHaveLength(1);
      expect(caught[0]).toBe(failure);
      expect(coroutine.status).toBe('cancelled');
      expect(coroutine.error?.name).toBe('AbortError');
      expect(coroutines.pending).toBe(0);
      expect(() => frame()).not.toThrow();
      expect(system.pending).toBe(0);
      coroutines.destroy();
      system.destroy();
    });
  });
});

test('a destroyed facade cannot enqueue or suspend application work', () => {
  const { coroutines, system, frame } = createHarness(SceneState.Destroyed);
  coroutines.destroy();
  expect(() => coroutines.queue(countTo(1, []))).toThrow(/destroyed/);
  expect(system.pending).toBe(0);
  const external = system.queue(countTo(1, []));
  coroutines.add(external);
  frame();
  frame();
  expect(external.settled).toBe(true);
  expect(coroutines.pending).toBe(0);
});

test('scene disposal during scope registration cancels the just-created job', () => {
  const { coroutines, system, frame } = createHarness();
  class Reentrant extends DestroyScope {
    public override track<T extends Destroyable>(item: T): T {
      coroutines.destroy();

      return super.track(item);
    }
  }
  const scope = new Reentrant();
  const job = coroutines.queue(countTo(1, []), { scope });
  expect(job.status).toBe('cancelled');
  frame();
  expect([system.pending, coroutines.pending, scope.size]).toEqual([0, 0, 0]);
});
