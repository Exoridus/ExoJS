import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { type Coroutine, CoroutineSystem } from '#core/CoroutineSystem';
import { DestroyScope } from '#core/DestroyScope';
import type { FrameBudget } from '#core/FrameBudget';
import type { Destroyable } from '#core/types';
import { type Seconds, seconds } from '#core/units';

/**
 * A stand-in for the frame's remaining time. The system derives its slice from
 * this once per phase, independently of the time spent consuming its slice.
 */
const frameBudget = (remaining: number): FrameBudget => ({ timeRemaining: () => seconds(remaining) });

const delta = seconds(0.016);

/** A slice large enough that every runnable coroutine is stepped. */
const roomy = frameBudget(1);

/** One frame of the driver's phase. */
const frame = (system: CoroutineSystem, budget: FrameBudget = roomy): void => {
  system.postFrame(delta, budget);
};

/**
 * A system whose slice is zero: the first step of a frame still happens
 * (the progress guarantee), and nothing after it does.
 */
const zeroSliceSystem = (): CoroutineSystem => new CoroutineSystem({ budget: seconds(0), minSlice: seconds(0) });

const countTo = function* (limit: number, log?: number[]): Generator<void, number> {
  let i = 0;

  while (i < limit) {
    i++;
    log?.push(i);
    yield;
  }

  return i;
};

describe('Coroutine clear snapshots', () => {
  test.each(['clear', 'destroy'] as const)('%s cancels later work after a caller scope fails to release', action => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const failure = new Error('scope release failed');
    const closed: number[] = [];

    class FailingScope extends DestroyScope {
      public override untrack(item: Destroyable): boolean {
        super.untrack(item);

        throw failure;
      }
    }

    const first = system.queue(
      function* () {
        try {
          yield;
        } finally {
          closed.push(1);
        }
      },
      { scope: new FailingScope() },
    );
    const second = system.queue(function* () {
      try {
        yield;
      } finally {
        closed.push(2);
      }
    });

    frame(system);
    expect(() => system[action]()).toThrow(failure);
    expect(closed).toEqual([1, 2]);
    expect(first.status).toBe('cancelled');
    expect(second.status).toBe('cancelled');
    expect(system.pending).toBe(0);
    system.destroy();
  });

  test('throwing after self-cancellation preserves the cancellation error and closes once', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const cleanup = vi.fn(() => ({ done: true as const, value: undefined }));
    let cancellation: Error | undefined;
    const coroutine = system.queue({
      next: () => {
        coroutine.cancel();
        cancellation = coroutine.error;

        throw new Error('body failed after cancellation');
      },
      return: cleanup,
    });
    expect(() => frame(system)).not.toThrow();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(coroutine.status).toBe('cancelled');
    expect(coroutine.error).toBe(cancellation);
    expect(coroutine.result).toBeUndefined();
  });

  test.each([false, true])('custom iterator closes exactly once when cancelled inside step=%s', insideStep => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const cleanup = vi.fn(() => ({ done: true as const, value: undefined }));
    const coroutine = system.queue({
      next: () => {
        if (insideStep) {
          coroutine.cancel();
        }

        return { done: false as const, value: undefined };
      },
      return: cleanup,
    });
    frame(system);
    coroutine.cancel();
    system.destroy();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(coroutine.status).toBe('cancelled');
  });

  test('deferred cleanup failure preserves cancellation and cannot escape the frame', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const cleanup = vi.fn(() => {
      throw new Error('cleanup failed');
    });
    const coroutine = system.queue(function* () {
      try {
        system.clear();
        yield;
      } finally {
        cleanup();
      }
    });
    expect(() => frame(system)).not.toThrow();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(coroutine.status).toBe('cancelled');
  });

  test('clear inside a running generator closes its finally after yielding', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const cleanup = vi.fn();
    const coroutine = system.queue(function* () {
      try {
        system.clear();
        yield;
      } finally {
        cleanup();
      }
    });
    frame(system);
    expect(coroutine.status).toBe('cancelled');
    expect(cleanup).toHaveBeenCalledTimes(1);
    frame(system);
    system.destroy();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  test('a cancelled body factory releases the iterator it returns', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const cleanup = vi.fn(() => ({ done: true as const, value: undefined }));
    system.queue(() => {
      system.clear();

      return { next: () => ({ done: false as const, value: undefined }), return: cleanup };
    });
    frame(system);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  test('destroy rejects work queued by cancellation cleanup', () => {
    const system = new CoroutineSystem();
    const enqueue = vi.fn(() => system.queue(countTo(1)));
    system.queue(function* () {
      try {
        yield;
      } finally {
        enqueue();
      }
    });
    frame(system);
    system.destroy();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(system.pending).toBe(0);
    expect(system.destroyed).toBe(true);
  });

  test('work queued by cancelled cleanup survives until the next frame', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const steps = vi.fn();
    system.queue(function* () {
      try {
        yield;
      } finally {
        system.queue(function* () {
          steps();
          yield;
        });
      }
    });
    frame(system);
    system.clear();
    expect(system.pending).toBe(1);
    frame(system);
    expect(steps).toHaveBeenCalledTimes(1);
    system.destroy();
  });

  test('a cancelling body factory never advances its returned iterator', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const next = vi.fn(() => ({ done: false as const, value: undefined }));
    const coroutine = system.queue(() => {
      system.clear();

      return { next };
    });
    expect(() => frame(system)).not.toThrow();
    expect(coroutine.status).toBe('cancelled');
    expect(next).not.toHaveBeenCalled();
  });
});

describe('CoroutineSystem cancellation reentry', () => {
  test('clear from a running body cancels the pass without resettlement', async () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const later = vi.fn();
    const first = system.queue(function* () {
      yield* [];
      system.clear();

      return 42;
    });
    const second = system.queue(function* () {
      later();
      yield;
    });
    const ended = Promise.allSettled([first.done, second.done]);

    expect(() => frame(system)).not.toThrow();
    expect(() => frame(system)).not.toThrow();
    expect(first.status).toBe('cancelled');
    expect(second.status).toBe('cancelled');
    expect(later).not.toHaveBeenCalled();
    expect(system.pending).toBe(0);
    expect((await ended).map(result => result.status)).toEqual(['rejected', 'rejected']);
  });
});

describe('CoroutineSystem', () => {
  test('runs a coroutine to completion across frames and exposes the return value', () => {
    const system = zeroSliceSystem();
    const coroutine = system.queue(countTo(3));

    expect(coroutine.status).toBe('queued');
    expect(system.pending).toBe(1);

    frame(system);
    expect(coroutine.status).toBe('running');

    frame(system);
    frame(system);
    frame(system);

    expect(coroutine.status).toBe('done');
    expect(coroutine.result).toBe(3);
    expect(system.pending).toBe(0);
  });

  test('steps each coroutine at most once per frame, so a body that ignores the budget sequences', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const log: number[] = [];

    system.queue(countTo(5, log));

    frame(system);
    expect(log).toEqual([1]);

    frame(system);
    expect(log).toEqual([1, 2]);
  });

  test('takes the first step of a frame whatever the slice says', () => {
    const system = zeroSliceSystem();
    const log: number[] = [];

    system.queue(countTo(5, log));
    frame(system, frameBudget(0));

    expect(log).toEqual([1]);
  });

  test('stops once the slice is spent, leaving the rest for the next frame', () => {
    const system = zeroSliceSystem();
    const order: string[] = [];

    const tagged = function* (tag: string): Generator<void, void> {
      for (let i = 0; i < 4; i++) {
        order.push(tag);
        yield;
      }
    };

    system.queue(tagged('a'));
    system.queue(tagged('b'));
    system.queue(tagged('c'));

    frame(system);

    expect(order).toEqual(['a']);
  });

  test('rotates the lead across frames, so the budget is shared over time', () => {
    const system = zeroSliceSystem();
    const order: string[] = [];

    const tagged = function* (tag: string): Generator<void, void> {
      for (let i = 0; i < 4; i++) {
        order.push(tag);
        yield;
      }
    };

    system.queue(tagged('a'));
    system.queue(tagged('b'));
    system.queue(tagged('c'));

    frame(system);
    frame(system);
    frame(system);

    expect(order).toEqual(['a', 'b', 'c']);
  });

  test('descends through the priorities within a frame when budget is left', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const order: string[] = [];

    const tagged = function* (tag: string): Generator<void, void> {
      for (let i = 0; i < 4; i++) {
        order.push(tag);
        yield;
      }
    };

    system.queue(tagged('low'), { priority: -1 });
    system.queue(tagged('mid:a'));
    system.queue(tagged('mid:b'));
    system.queue(tagged('high'), { priority: 5 });

    frame(system);

    expect(order).toEqual(['high', 'mid:a', 'mid:b', 'low']);
  });

  test('a spent slice stops the pass before the lower priorities are reached', () => {
    const system = zeroSliceSystem();
    const order: string[] = [];

    const tagged = function* (tag: string): Generator<void, void> {
      for (let i = 0; i < 4; i++) {
        order.push(tag);
        yield;
      }
    };

    system.queue(tagged('low'), { priority: -1 });
    system.queue(tagged('high'), { priority: 5 });

    frame(system);

    expect(order).toEqual(['high']);
  });

  test('a promoted coroutine leads the next frame', () => {
    const system = zeroSliceSystem();
    const order: string[] = [];

    const tagged = function* (tag: string): Generator<void, void> {
      for (let i = 0; i < 4; i++) {
        order.push(tag);
        yield;
      }
    };

    system.queue(tagged('a'));
    const late = system.queue(tagged('late'));

    frame(system);
    expect(order).toEqual(['a']);

    late.priority = 10;
    frame(system);

    expect(order).toEqual(['a', 'late']);
  });

  describe('the budget a body receives', () => {
    beforeEach(() => {
      // Runner scheduling must not consume the slice while checking its grant.
      vi.spyOn(performance, 'now').mockReturnValue(1000);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    test('is positive at the first step, because minSlice is a real grant', () => {
      const system = new CoroutineSystem({ budget: seconds(0), minSlice: seconds(0.001) });
      const seen: number[] = [];

      system.queue(function* (budget): Generator<void, void> {
        seen.push(budget.timeRemaining());
        yield;
      });

      frame(system, frameBudget(0));

      expect(seen).toHaveLength(1);
      expect(seen[0]).toBeGreaterThan(0);
    });

    test('reports the system slice rather than the frame remainder', () => {
      const system = new CoroutineSystem({ budget: { share: 0.25, max: seconds(1) }, minSlice: seconds(0) });
      const seen: number[] = [];

      system.queue(function* (budget): Generator<void, void> {
        seen.push(budget.timeRemaining());
        yield;
      });

      frame(system, frameBudget(0.008));

      expect(seen).toHaveLength(1);
      expect(seen[0]).toBeGreaterThan(0);
      expect(seen[0]).toBeLessThanOrEqual(0.002);
      expect(seen[0]).toBe(0.002);
    });

    test('deducts elapsed time and clamps an exhausted slice to zero', () => {
      const system = new CoroutineSystem({ budget: { share: 0.25, max: seconds(1) }, minSlice: seconds(0) });
      const seen: number[] = [];

      system.queue(function* (budget): Generator<void, void> {
        vi.mocked(performance.now).mockReturnValue(1000.5);
        seen.push(budget.timeRemaining());
        vi.mocked(performance.now).mockReturnValue(1003);
        seen.push(budget.timeRemaining());
        yield;
      });

      frame(system, frameBudget(0.008));

      expect(seen).toEqual([0.0015, 0]);
    });

    test('caps the share at `max`', () => {
      const system = new CoroutineSystem({ budget: { share: 0.5, max: seconds(0.001) }, minSlice: seconds(0) });
      const seen: number[] = [];

      system.queue(function* (budget): Generator<void, void> {
        seen.push(budget.timeRemaining());
        yield;
      });

      frame(system, frameBudget(1));

      expect(seen[0]).toBeLessThanOrEqual(0.001);
    });

    test('is zero for a body that declines the grant', () => {
      const system = zeroSliceSystem();
      const seen: number[] = [];

      system.queue(function* (budget): Generator<void, void> {
        seen.push(budget.timeRemaining());
        yield;
      });

      frame(system, frameBudget(0));

      expect(seen).toEqual([0]);
    });
  });

  test('accepts a ready-made iterator as well as a body function', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const fromIterator = system.queue(countTo(1));
    const fromBody = system.queue(() => countTo(1));

    frame(system);
    frame(system);

    expect(fromIterator.status).toBe('done');
    expect(fromBody.status).toBe('done');
  });

  test('publishes each yielded value as progress', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const coroutine = system.queue(function* (): Generator<number, string> {
      yield 0.5;
      yield 1;

      return 'built';
    });

    expect(coroutine.progress).toBeUndefined();

    frame(system);
    expect(coroutine.progress).toBe(0.5);

    frame(system);
    expect(coroutine.progress).toBe(1);

    frame(system);
    expect(coroutine.result).toBe('built');
  });

  test('done resolves with the result after settlement', async () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const coroutine = system.queue(countTo(2));
    const done = coroutine.done;

    frame(system);
    frame(system);
    frame(system);

    await expect(done).resolves.toBe(2);
    await expect(coroutine.done).resolves.toBe(2);
  });

  test('a throwing coroutine fails, rejects done, and leaves the others running', async () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const failing = system.queue(function* (): Generator<void, void> {
      yield;

      throw new Error('boom');
    });
    const other = system.queue(countTo(3));

    for (let i = 0; i < 4; i++) {
      frame(system);
    }

    expect(failing.status).toBe('failed');
    expect(failing.error).toBeInstanceOf(Error);
    expect(other.status).toBe('done');
    await expect(failing.done).rejects.toThrow('boom');
  });

  test('a body that throws before its first yield fails rather than escaping the phase', async () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const coroutine = system.queue((): Iterator<void, void> => {
      throw new Error('never started');
    });

    expect(() => frame(system)).not.toThrow();
    expect(coroutine.status).toBe('failed');
    await expect(coroutine.done).rejects.toThrow('never started');
  });

  test('cancel stops the body at its yield, runs finally, and rejects with AbortError', async () => {
    const system = zeroSliceSystem();
    const cleanup = vi.fn();
    const coroutine = system.queue(function* (): Generator<void, void> {
      try {
        yield;
        yield;
      } finally {
        cleanup();
      }
    });

    frame(system);
    coroutine.cancel();

    expect(coroutine.status).toBe('cancelled');
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(system.pending).toBe(1);

    frame(system);
    expect(system.pending).toBe(0);

    await expect(coroutine.done).rejects.toMatchObject({ name: 'AbortError' });
  });

  describe('signal', () => {
    test('aborting cancels the coroutine', async () => {
      const system = zeroSliceSystem();
      const controller = new AbortController();
      const coroutine = system.queue(countTo(100), { signal: controller.signal });

      frame(system);
      expect(coroutine.status).toBe('running');

      controller.abort();

      expect(coroutine.status).toBe('cancelled');
      await expect(coroutine.done).rejects.toMatchObject({ name: 'AbortError' });
    });

    test('an already-aborted signal settles the coroutine without queueing it', () => {
      const system = zeroSliceSystem();
      const controller = new AbortController();

      controller.abort();

      const coroutine = system.queue(countTo(100), { signal: controller.signal });

      expect(coroutine.status).toBe('cancelled');
      expect(system.pending).toBe(0);
    });

    test('a settled coroutine stops listening to its signal', () => {
      const system = new CoroutineSystem({ budget: seconds(1) });
      const controller = new AbortController();
      const removeListener = vi.spyOn(controller.signal, 'removeEventListener');

      system.queue(countTo(1), { signal: controller.signal });

      frame(system);
      frame(system);

      expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    });
  });

  test('a scope owns the coroutine while it runs and releases it on settlement', () => {
    const system = zeroSliceSystem();
    const scope = new DestroyScope();
    const finished = system.queue(countTo(1), { scope });
    const unfinished = system.queue(countTo(100), { scope });

    expect(scope.size).toBe(2);

    // One step per frame each, rotating: finished, unfinished, finished (done).
    frame(system);
    frame(system);
    frame(system);

    expect(finished.status).toBe('done');
    expect(unfinished.status).toBe('running');
    expect(scope.size).toBe(1);

    scope.destroy();

    expect(unfinished.status).toBe('cancelled');
    expect(scope.size).toBe(0);
  });

  test('cancelling from inside a step does not disturb the pass', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const log: string[] = [];
    let victim: Coroutine<void, void> | null = null;

    system.queue(function* (): Generator<void, void> {
      log.push('killer');
      victim!.cancel();
      yield;
      log.push('killer');
    });
    victim = system.queue(function* (): Generator<void, void> {
      log.push('victim');
      yield;
    });
    system.queue(function* (): Generator<void, void> {
      log.push('third');
      yield;
      log.push('third');
    });

    frame(system);
    frame(system);

    // The second frame opens on `third`: the lead rotates once a pass has
    // stepped everything, and the cancelled coroutine is simply gone.
    expect(log).toEqual(['killer', 'third', 'third', 'killer']);
    expect(system.pending).toBe(0);
  });

  test('a suspended coroutine is stepped past and resumes where it left off', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });
    const log: number[] = [];
    const coroutine = system.queue(countTo(4, log));

    frame(system);
    expect(log).toEqual([1]);

    coroutine._suspended = true;
    frame(system);
    frame(system);
    expect(log).toEqual([1]);

    coroutine._suspended = false;
    frame(system);
    expect(log).toEqual([1, 2]);
  });

  test('reports what the last frame cost', () => {
    const system = new CoroutineSystem({ budget: seconds(1) });

    expect(system.lastFrameMs).toBe(0);

    system.queue(countTo(2));
    frame(system);

    expect(system.lastFrameMs).toBeGreaterThanOrEqual(0);
  });

  test('clear cancels everything and destroy refuses new work', () => {
    const system = new CoroutineSystem();
    const a = system.queue(countTo(5));
    const b = system.queue(countTo(5));

    system.clear();

    expect(a.status).toBe('cancelled');
    expect(b.status).toBe('cancelled');
    expect(system.pending).toBe(0);

    system.destroy();

    expect(system.destroyed).toBe(true);
    expect(() => system.queue(countTo(1))).toThrow(/destroyed/u);
  });

  test('defaults minSlice to a 64th of the bound frame target', () => {
    // The slice is ~130 us of wall clock; a stalled runner would spend it
    // before the coroutine reads it, so the clock is frozen.
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const system = new CoroutineSystem({ budget: seconds(0) });
    const seen: number[] = [];

    system._bindFrameTarget((): Seconds => seconds(1 / 120));
    system.queue(function* (budget): Generator<void, void> {
      seen.push(budget.timeRemaining());
      yield;
    });

    frame(system, frameBudget(0));
    now.mockRestore();

    expect(seen[0]).toBeCloseTo(1 / 120 / 64, 12);
  });
});

test('a destroyed scope or system cannot admit work during registration', () => {
  const system = new CoroutineSystem();
  const dead = new DestroyScope();
  dead.destroy();
  expect(system.queue(countTo(1), { scope: dead }).status).toBe('cancelled');
  class Reentrant extends DestroyScope {
    public override track<T extends Destroyable>(item: T): T {
      system.destroy();

      return super.track(item);
    }
  }
  const scope = new Reentrant();
  expect(system.queue(countTo(1), { scope }).status).toBe('cancelled');
  expect([scope.size, system.pending]).toEqual([0, 0]);
});

test('a throwing scope rolls back registration and removes the abort listener', () => {
  class Rejecting extends DestroyScope {
    public override track<T extends Destroyable>(item: T): T {
      super.track(item);

      throw new Error('registration failed');
    }
  }
  const system = new CoroutineSystem();
  const scope = new Rejecting();
  const { signal } = new AbortController();
  const remove = vi.spyOn(signal, 'removeEventListener');
  expect(() => system.queue(countTo(1), { scope, signal })).toThrow('registration failed');
  expect([scope.size, system.pending]).toEqual([0, 0]);
  expect(remove).toHaveBeenCalledOnce();
});

test('aborting before a scope inserts the handle cannot leave a cancelled item behind', () => {
  const abort = new AbortController();
  class Reentrant extends DestroyScope {
    public override track<T extends Destroyable>(item: T): T {
      abort.abort();

      return super.track(item);
    }
  }
  const system = new CoroutineSystem();
  const scope = new Reentrant();
  const job = system.queue(countTo(1), { scope, signal: abort.signal });
  expect(job.status).toBe('cancelled');
  expect([scope.size, system.pending]).toEqual([0, 0]);
});
