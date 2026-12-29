import {
  type Completion,
  type CompletionOutcome,
  SequenceCancelledError,
  type SequenceContext,
  type SequenceGenerator,
  Sequencer,
  SystemRegistry,
  Time,
} from '@codexo/exojs';
import { AnimationClip, AnimationController, Tween } from '@codexo/exojs/animation';
import { CameraController, CameraRig, View } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.restoreAllMocks());

describe('Sequence operation branches', () => {
  it('joins native camera, animation and tween runs with sequences, handles and promise waits without reading done', async () => {
    const sequencer = new Sequencer();
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    camera.setRig(new CameraRig({ state: { x: 10 } }));
    const pan = camera.setRig(new CameraRig({ state: { x: 110 } }), { duration: 1 });
    const opacity = { value: 0 };
    const tween = new Tween(opacity).to({ value: 1 }, 0.5);
    const fade = tween.start();
    const character = { x: 0 };
    const animation = new AnimationController({
      target: character,
      states: {
        attack: new AnimationClip({
          duration: 0.75,
          loop: false,
          tracks: {
            x: [
              [0, 0],
              [0.75, 12],
            ],
          },
        }),
      },
    });
    animation.update(0);
    const attack = animation.play('attack', { restart: true });
    const done = [vi.spyOn(pan, 'done', 'get'), vi.spyOn(attack, 'done', 'get'), vi.spyOn(fade, 'done', 'get')];
    const background = sequencer.play(function* (context) {
      yield* context.wait(0.25);

      return 42;
    });
    const ready = Promise.resolve('ready');
    const run = sequencer.play(function* (context) {
      return yield* context.all([
        pan,
        attack,
        fade,
        background,
        branch => branch.waitFor(ready),
        function* (branch) {
          yield* branch.wait(0.125);

          return true;
        },
      ]);
    });

    try {
      sequencer.update(Time.seconds(0));
      await Promise.resolve();
      tween.update(0.5);
      animation.update(0.75);
      camera.update(0.5);
      sequencer.update(Time.seconds(0.5));

      expect(run.status).toBe('running');
      expect(view.center.x).toBe(60);
      expect(opacity.value).toBe(1);
      expect(character.x).toBe(12);

      camera.update(0.5);
      sequencer.update(Time.seconds(0.5));

      expect(run.status).toBe('completed');
      expect(run.result).toEqual([undefined, undefined, undefined, 42, 'ready', true]);
      expect(view.center.x).toBe(110);

      for (const getter of done) {
        expect(getter).not.toHaveBeenCalled();
      }
    } finally {
      sequencer.cancelAll();
      animation.destroy();
      tween.stop();
      camera.destroy();
      view.destroy();
    }
  });

  it.each(['all', 'race'] as const)('preserves the explicit waitFor wrapper result and clock trace in %s', mode => {
    const trace = (direct: boolean) => {
      const sequencer = new Sequencer();
      const target = { x: 0 };
      const tween = new Tween(target).to({ x: 10 }, 0.25);
      const execution = tween.start();
      let joinedAt: number | undefined;

      const timer = function* (context: SequenceContext): SequenceGenerator<string> {
        yield* context.wait(0.15);

        return 'timer';
      };

      const run = sequencer.play(function* (context) {
        const branches = direct
          ? ([execution, timer] as const)
          : ([(branch: SequenceContext) => branch.waitFor(execution), timer] as const);
        const value = mode === 'all' ? yield* context.all(branches) : yield* context.race(branches);
        joinedAt = context.time;

        return value;
      });
      const ticks: Array<[string, number]> = [];

      try {
        for (let i = 0; i < 3; i++) {
          tween.update(0.1);
          sequencer.update(Time.seconds(0.1));
          ticks.push([run.status, target.x]);
        }

        return { ticks, result: run.result, joinedAt };
      } finally {
        sequencer.cancelAll();
        tween.stop();
      }
    };

    const direct = trace(true);

    expect(direct).toEqual(trace(false));
    expect(direct.ticks).toEqual([
      ['running', 4],
      ['running', 8],
      ['completed', 10],
    ]);
    expect(direct.result).toEqual(mode === 'all' ? [undefined, 'timer'] : 'timer');
    expect(direct.joinedAt).toBeCloseTo(mode === 'all' ? 0.2 : 0.15, 9);
  });

  it.each(['all', 'race'] as const)('keeps borrowed native operations running when a parent cancels %s', mode => {
    const sequencer = new Sequencer();
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    camera.setRig(new CameraRig({ state: { x: 0 } }));
    const pan = camera.setRig(new CameraRig({ state: { x: 100 } }), { duration: 1 });
    const target = { x: 0 };
    const tween = new Tween(target).to({ x: 10 }, 1);
    const fade = tween.start();
    const cleanup: string[] = [];

    const slow = function* (context: SequenceContext): SequenceGenerator {
      try {
        yield* context.wait(10);
      } finally {
        cleanup.push('branch');
      }
    };

    const run = sequencer.play(function* (context) {
      try {
        if (mode === 'all') {
          yield* context.all([pan, fade, slow]);
        } else {
          yield* context.race([pan, fade, slow]);
        }
      } finally {
        cleanup.push('parent');
      }
    });

    try {
      sequencer.update(Time.seconds(0));
      camera.update(0.25);
      tween.update(0.25);
      run.cancel();

      expect(run.status).toBe('cancelled');
      expect(cleanup).toEqual(['branch', 'parent']);
      expect(pan.outcome).toBeUndefined();
      expect(fade.outcome).toBeUndefined();

      camera.update(0.75);
      tween.update(0.75);
      sequencer.update(Time.seconds(1));

      expect(pan.outcome?.status).toBe('completed');
      expect(fade.outcome?.status).toBe('completed');
      expect(view.center.x).toBe(100);
      expect(target.x).toBe(10);
      expect(cleanup).toEqual(['branch', 'parent']);
    } finally {
      sequencer.cancelAll();
      tween.stop();
      camera.destroy();
      view.destroy();
    }
  });

  it('cancels owned race losers and runs their cleanup while borrowed operations and handles continue', () => {
    const sequencer = new Sequencer();
    const borrowed = new Tween({ x: 0 }).to({ x: 10 }, 1);
    const owned = new Tween({ x: 0 }).to({ x: 10 }, 1);
    const borrowedRun = borrowed.start();
    const ownedRun = owned.start();
    const cleanup: string[] = [];
    const background = sequencer.play(function* (context) {
      yield* context.wait(0.5);

      return 'background';
    });
    const run = sequencer.play(function* (context) {
      return yield* context.race([
        borrowedRun,
        background,
        branch => branch.waitFor(ownedRun, { cancelOnExit: true }),
        function* (branch) {
          try {
            yield* branch.wait(10);
          } finally {
            cleanup.push('loser');
          }
        },
        function* (branch) {
          yield* branch.wait(0.1);

          return 'winner';
        },
      ]);
    });

    try {
      sequencer.update(Time.seconds(0));
      sequencer.update(Time.seconds(0.25));

      expect(run.result).toBe('winner');
      expect(cleanup).toEqual(['loser']);
      expect(ownedRun.outcome?.status).toBe('cancelled');
      expect(borrowedRun.outcome).toBeUndefined();
      expect(background.status).toBe('running');

      borrowed.update(1);
      sequencer.update(Time.seconds(0.25));
      expect(borrowedRun.outcome?.status).toBe('completed');
      expect(background.result).toBe('background');
    } finally {
      sequencer.cancelAll();
      borrowed.stop();
      owned.stop();
    }
  });

  it.each([
    ['all', 'failed'],
    ['all', 'cancelled'],
    ['race', 'failed'],
    ['race', 'cancelled'],
  ] as const)('throws a %s operation outcome of %s into the caller and closes owned branches', (mode, status) => {
    const sequencer = new Sequencer();
    const failure = new Error('operation failed');
    let outcome: CompletionOutcome<number> | undefined;
    const operation: Completion<number> = {
      get outcome() {
        return outcome;
      },
    };
    const cleanup: string[] = [];
    let caught: unknown;

    const slow = function* (context: SequenceContext): SequenceGenerator {
      try {
        yield* context.wait(10);
      } finally {
        cleanup.push('branch');
      }
    };

    const run = sequencer.play(function* (context) {
      try {
        if (mode === 'all') {
          yield* context.all([operation, slow]);
        } else {
          yield* context.race([operation, slow]);
        }
      } catch (error) {
        caught = error;
      } finally {
        cleanup.push('parent');
      }
    });

    try {
      sequencer.update(Time.seconds(0));
      outcome = status === 'failed' ? { status, error: failure } : { status };
      sequencer.update(Time.seconds(0.1));

      expect(run.status).toBe('completed');
      expect(cleanup).toEqual(['branch', 'parent']);

      if (status === 'failed') {
        expect(caught).toBe(failure);
      } else {
        expect(caught).toBeInstanceOf(SequenceCancelledError);
      }
    } finally {
      sequencer.cancelAll();
    }
  });

  it.each(['all', 'race'] as const)('first polls an already-completed %s branch on the next tick', mode => {
    const sequencer = new Sequencer();
    const outcome = { status: 'completed', value: 42 } as const;
    const poll = vi.fn(() => outcome);
    const operation: Completion<number> = {
      get outcome() {
        return poll();
      },
    };
    const run = sequencer.play(function* (context) {
      return mode === 'all' ? yield* context.all([operation]) : yield* context.race([operation]);
    });

    try {
      sequencer.update(Time.seconds(0));
      expect(run.status).toBe('running');
      expect(poll).not.toHaveBeenCalled();

      sequencer.update(Time.seconds(0));
      expect(run.result).toEqual(mode === 'all' ? [42] : 42);
      expect(poll).toHaveBeenCalledTimes(1);
    } finally {
      sequencer.cancelAll();
    }
  });

  it('keeps explicit promise waits on the sequencer tick and ignores settlement after a join is cancelled', async () => {
    const sequencer = new Sequencer();
    let resolve: (value: string) => void = () => {};
    const promise = new Promise<string>(settle => {
      resolve = settle;
    });
    const trace: string[] = [];
    const run = sequencer.play(function* (context) {
      const values = yield* context.all([branch => branch.waitFor(promise)]);
      trace.push('delivered');

      return values;
    });
    const cancelled = sequencer.play(function* (context) {
      try {
        yield* context.race([branch => branch.waitFor(promise)]);
        trace.push('unreachable');
      } finally {
        trace.push('cancelled');
      }
    });

    try {
      sequencer.update(Time.seconds(0));
      cancelled.cancel();
      resolve('ready');
      await Promise.resolve();

      expect(run.status).toBe('running');
      expect(trace).toEqual(['cancelled']);

      sequencer.update(Time.seconds(0.25));
      expect(run.result).toEqual(['ready']);
      expect(cancelled.status).toBe('cancelled');
      expect(trace).toEqual(['cancelled', 'delivered']);
    } finally {
      sequencer.cancelAll();
    }
  });

  it('preserves rejection identity when an explicit promise wait wins a race', async () => {
    const sequencer = new Sequencer();
    const failure = new Error('request failed');
    const promise = Promise.reject(failure);
    const observedFailure = promise.catch((error: unknown) => error);
    const run = sequencer.play(function* (context) {
      try {
        yield* context.race([branch => branch.waitFor(promise), branch => branch.wait(1)]);
      } catch (error) {
        return error;
      }

      return;
    });

    try {
      sequencer.update(Time.seconds(0));
      expect(await observedFailure).toBe(failure);
      expect(run.status).toBe('running');

      sequencer.update(Time.seconds(0.1));
      expect(run.result).toBe(failure);
    } finally {
      sequencer.cancelAll();
    }
  });

  it('keeps function branches ahead of completion-shaped properties and preserves same-clock handle joins', () => {
    const sequencer = new Sequencer();
    const callable = Object.assign(
      function* (context: SequenceContext): SequenceGenerator<string> {
        yield* context.wait(0.025);

        return 'sequence';
      },
      { outcome: { status: 'completed', value: 999 } as const },
    );
    const handle = sequencer.play(function* (context) {
      yield* context.wait(0.05);

      return 'handle';
    });
    const run = sequencer.play(function* (context) {
      const values = yield* context.all([callable, handle]);

      return { values, time: context.time };
    });

    try {
      sequencer.update(Time.seconds(0));
      sequencer.update(Time.seconds(0.1));

      expect(run.result?.values).toEqual(['sequence', 'handle']);
      expect(run.result?.time).toBeCloseTo(0.05, 9);
    } finally {
      sequencer.cancelAll();
    }
  });
});

describe('Borrowed completion joins during sequencer teardown', () => {
  it.each([
    ['all', 'cancelAll'],
    ['race', 'cancelAll'],
    ['all', 'registry removal'],
    ['race', 'registry removal'],
  ] as const)('closes %s observers during %s without cancelling their borrowed run', (mode, teardown) => {
    const registry = new SystemRegistry();
    const sequencer = registry.add(new Sequencer());
    const target = { x: 0 };
    const tween = new Tween(target).to({ x: 10 }, 1);
    const borrowed = tween.start();
    const cancel = vi.spyOn(borrowed, 'cancel');
    const done = vi.spyOn(borrowed, 'done', 'get');
    const cleanup: string[] = [];
    let continued = false;

    const slow = function* (context: SequenceContext): SequenceGenerator {
      try {
        yield* context.wait(10);
      } finally {
        cleanup.push('child');
      }
    };

    const run = sequencer.play(function* (context) {
      try {
        if (mode === 'all') {
          yield* context.all([borrowed, slow]);
        } else {
          yield* context.race([borrowed, slow]);
        }

        continued = true;
      } finally {
        cleanup.push('parent');
      }
    });

    try {
      sequencer.update(Time.seconds(0));
      tween.update(0.25);

      if (teardown === 'registry removal') {
        expect(registry.remove(sequencer)).toBe(true);
      } else {
        sequencer.cancelAll();
      }

      expect(run.status).toBe('cancelled');
      expect(cleanup).toEqual(['child', 'parent']);
      expect(cancel).not.toHaveBeenCalled();
      expect(done).not.toHaveBeenCalled();
      expect(borrowed.outcome).toBeUndefined();

      tween.update(0.75);
      sequencer.update(Time.seconds(1));

      expect(borrowed.outcome?.status).toBe('completed');
      expect(target.x).toBe(10);
      expect(continued).toBe(false);
      expect(cleanup).toEqual(['child', 'parent']);
      expect(cancel).not.toHaveBeenCalled();
      expect(done).not.toHaveBeenCalled();
    } finally {
      registry.destroy();
      sequencer.cancelAll();
      tween.stop();
    }
  });
});
