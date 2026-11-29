import { describe, expect, it } from 'vitest';

import { Tween } from '#animation/Tween';
import { TweenSystem } from '#animation/TweenSystem';
import { TweenState } from '#animation/types';
import { SequenceCancelledError } from '#core/sequence/SequenceCancelledError';
import { Sequencer } from '#core/sequence/Sequencer';
import { seconds } from '#core/units';

describe('native Tween completion', () => {
  it('settles each run once and keeps an earlier run from cancelling a restart', async () => {
    const target = { x: 0 };
    const tween = new Tween(target).to({ x: 10 }, 1);
    const first = tween.start();
    const firstDone = first.done;
    const second = tween.start();

    expect(first).not.toBe(second);
    expect(first.outcome).toEqual({ status: 'cancelled' });
    expect(await firstDone).toBe(first.outcome);
    first.cancel();
    expect(tween.state).toBe(TweenState.Active);
    expect(second.outcome).toBeUndefined();

    tween.update(1);
    expect(target.x).toBe(10);
    expect(second.outcome).toEqual({ status: 'completed', value: undefined });
    expect(await second.done).toBe(second.outcome);
  });

  it('leaves a run restarted inside onUpdate untouched by the old final tick', () => {
    const target = { x: 0 };
    const tween = new Tween(target).to({ x: 10 }, 1);
    const first = tween.start();
    let next: ReturnType<typeof tween.start> | undefined;
    tween.onUpdate(() => {
      next ??= tween.to({ x: 20 }, 2).start();
    });

    tween.update(1);
    expect(first.outcome).toEqual({ status: 'cancelled' });
    expect(next?.outcome).toBeUndefined();
    expect(target.x).toBe(10);
    tween.update(1);
    expect(target.x).toBe(15);
  });

  it('records a failing execution and allows a new one', async () => {
    const error = new Error('easing failed');
    const tween = new Tween({ x: 0 }).to({ x: 10 }, 1).easing(() => {
      throw error;
    });
    const run = tween.start();

    expect(() => tween.update(1)).toThrow(error);
    expect(await run.done).toEqual({ status: 'failed', error });
    expect(tween.state).toBe(TweenState.Stopped);
    tween.easing(value => value);
    const retry = tween.start();
    tween.update(1);
    expect(retry.outcome?.status).toBe('completed');
  });

  it('does not stop a replacement started from the target destroyed getter', () => {
    let next: ReturnType<Tween['start']> | undefined;
    const target = {
      x: 0,
      get destroyed(): boolean {
        if (next !== undefined) {
          return false;
        }

        next = tween.start();

        return true;
      },
    };
    const tween = new Tween(target).to({ x: 10 }, 1);
    const first = tween.start();

    tween.update(0.5);
    expect(first.outcome?.status).toBe('cancelled');
    expect(next?.outcome).toBeUndefined();
    tween.update(1);
    expect(next?.outcome?.status).toBe('completed');
  });

  it('completes a zero-duration run on its first update and cancels on system destruction', () => {
    const system = new TweenSystem();
    const target = { x: 0 };
    const tween = system.create(target).to({ x: 10 }, 0);
    const run = tween.start();

    expect(run.outcome).toBeUndefined();
    system.preFrame(seconds(0));
    expect(run.outcome?.status).toBe('completed');
    expect(target.x).toBe(10);

    const second = tween.start();
    system.destroy();
    expect(second.outcome?.status).toBe('cancelled');
    expect(tween.start().outcome?.status).toBe('cancelled');
  });

  it('cancels a run started by a ticker while its system is shutting down', () => {
    const system = new TweenSystem();
    const tween = system.create({ x: 0 }).to({ x: 10 }, 1);
    let replacement: ReturnType<typeof tween.start> | undefined;
    system.addTicker({
      update() {},
      stop() {
        replacement = tween.start();
      },
    });

    system.destroy();
    expect(replacement?.outcome?.status).toBe('cancelled');
    expect(tween.state).toBe(TweenState.Stopped);
  });
});

describe('Sequencer native completion waits', () => {
  it('releases owned work if reading its outcome throws', () => {
    const sequencer = new Sequencer();
    const error = new Error('outcome failed');
    let stopped = false;
    const work = {
      get outcome(): undefined {
        throw error;
      },
      cancel() {
        stopped = true;
      },
    };
    const observer = sequencer.play(function* (context) {
      try {
        yield* context.waitFor(work, { cancelOnExit: true });
      } catch (caught) {
        return caught;
      }

      return;
    });

    sequencer.update(seconds(0.1));
    expect(stopped).toBe(false);
    sequencer.update(seconds(0.1));
    expect(stopped).toBe(true);
    expect(observer.result).toBe(error);
  });

  it('keeps observed work running and cancels owned work when waiting ends', () => {
    const sequencer = new Sequencer();
    const observed = new Tween({ x: 0 }).to({ x: 10 }, 1);
    const owned = new Tween({ x: 0 }).to({ x: 10 }, 1);
    const observer = sequencer.play(function* (context) {
      yield* context.waitFor(observed.start());
    });
    const owner = sequencer.play(function* (context) {
      yield* context.waitFor(owned.start(), { cancelOnExit: true });
    });
    sequencer.update(seconds(0.1));

    observer.cancel();
    owner.cancel();
    expect(observed.state).toBe(TweenState.Active);
    expect(owned.state).toBe(TweenState.Stopped);
  });

  it('reports cancellation of the original run when a tween is restarted before polling', () => {
    const sequencer = new Sequencer();
    const tween = new Tween({ x: 0 }).to({ x: 10 }, 1);
    const original = tween.start();
    const observer = sequencer.play(function* (context) {
      try {
        yield* context.waitFor(original);
      } catch (error) {
        return error instanceof SequenceCancelledError;
      }

      return false;
    });
    sequencer.update(seconds(0.1));
    const next = tween.start();
    tween.update(1);
    sequencer.update(seconds(0.1));

    expect(next.outcome?.status).toBe('completed');
    expect(observer.result).toBe(true);
  });
});
