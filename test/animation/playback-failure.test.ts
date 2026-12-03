import { AnimationClip, type AnimationSource } from '#animation/AnimationClip';
import { AnimationController, type AnimationPlayback } from '#animation/AnimationController';
import { AnimationPhase, AnimationSystem } from '#animation/AnimationSystem';
import { seconds } from '#core/units';

const owned: Array<{ destroy(): void }> = [];

const own = <T extends { destroy(): void }>(value: T): T => {
  owned.push(value);

  return value;
};

const source = (sample: (time: number) => void = () => undefined): AnimationSource => ({
  duration: 1,
  loop: false,
  events: [{ name: 'marker', time: 0.1 }],
  bind(pose) {
    const channel = pose.channel('x');

    return {
      sample(time, weight) {
        sample(time);
        pose.add(channel, time, weight);
      },
    };
  },
});

afterEach(() => {
  for (const resource of owned.reverse()) {
    resource.destroy();
  }

  owned.length = 0;
});

describe('native playback execution outcomes', () => {
  test('settles a requested run when binding fails and retains the original error', async () => {
    const error = new Error('binding failed');
    const clip: AnimationSource = {
      duration: 1,
      loop: false,
      events: [],
      bind: () => {
        throw error;
      },
    };
    const controller = own(new AnimationController({ target: {}, states: { action: clip } }));
    const playback = controller.play('action');

    expect(() => controller.update(0.1)).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
    expect(await playback.done).toBe(playback.outcome);
    playback.cancel();
    controller.destroy();
    expect(playback.outcome).toEqual({ status: 'failed', error });
  });

  test.each([0.2, 1])('sampling failure at %s seconds cannot leave a pending or successful run', async delta => {
    const error = new Error('sample failed');
    const controller = own(
      new AnimationController({
        target: { x: 0 },
        states: {
          action: source(() => {
            throw error;
          }),
        },
      }),
    );
    const playback = controller.play('action');
    const event = vi.fn();
    controller.onEvent.add(event);

    expect(() => controller.update(delta)).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
    expect(await playback.done).toBe(playback.outcome);
    expect(event).not.toHaveBeenCalled();
  });

  test('channel write failure settles the run without pretending to roll back target writes', () => {
    const error = new Error('write failed');
    const target = {
      x: 0,
      get y(): number {
        return 0;
      },
      set y(_value: number) {
        throw error;
      },
    };
    const clip = new AnimationClip({ duration: 1, tracks: { x: [[0, 9]], y: [[0, 4]] } });
    const controller = own(new AnimationController({ target, states: { action: clip } }));
    const playback = controller.play('action');

    expect(() => controller.update(1)).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
    expect(target.x).toBe(9);
  });

  test.each(['update', 'evaluate'] as const)('manual %s records finalizer failure', method => {
    const error = new Error('finalization failed');
    const target = {
      x: 0,
      animationApplied: () => {
        throw error;
      },
      resolveAnimationChannel: () => undefined,
    };
    const controller = own(new AnimationController({ target, states: { action: source() } }));
    const playback = controller.play('action');

    expect(() => (method === 'update' ? controller.update(1) : controller.evaluate())).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
  });

  test('commits success after the final sample and pose, before timeline listeners', () => {
    const order: string[] = [];
    const target = {
      x: 0,
      resolveAnimationChannel: () => undefined,
      animationApplied: () => {
        expect(playback.outcome).toBeUndefined();
        order.push('pose');
      },
    };
    const controller = own(
      new AnimationController({
        target,
        states: {
          action: source(() => {
            expect(playback.outcome).toBeUndefined();
            order.push('sample');
          }),
        },
      }),
    );
    const playback = controller.play('action');
    controller.onEvent.add(() => {
      expect(playback.outcome?.status).toBe('completed');
      order.push('event');
    });
    controller.onStateComplete.add(() => {
      expect(playback.outcome?.status).toBe('completed');
      order.push('complete');
    });

    controller.update(1);

    expect(order).toEqual(['sample', 'pose', 'event', 'complete']);
  });

  test('a failing successor sample fails a predecessor awaiting finalization', () => {
    const error = new Error('successor failed');
    let successor: AnimationPlayback | undefined;
    const next = source(() => {
      successor = controller.play('next');

      throw error;
    });
    const controller = own(
      new AnimationController({
        target: { x: 0 },
        states: {
          first: { clip: source(), next: 'next' },
          next,
        },
      }),
    );
    const first = controller.play('first');

    expect(() => controller.update(1.2)).toThrow(error);
    expect(first.outcome).toEqual({ status: 'failed', error });
    expect(successor?.outcome).toEqual({ status: 'failed', error });
  });

  test('every pending layer run fails when their shared pose cannot be applied', () => {
    const error = new Error('layer pose failed');
    const target = {
      x: 0,
      resolveAnimationChannel: () => undefined,
      animationApplied: () => {
        throw error;
      },
    };
    const controller = own(
      new AnimationController({
        target,
        states: { base: source() },
        layers: { upper: { states: { overlay: source() } } },
      }),
    );
    const base = controller.play('base');
    const upper = controller.play('overlay');

    expect(() => controller.update(1)).toThrow(error);
    expect(base.outcome).toEqual({ status: 'failed', error });
    expect(upper.outcome).toEqual({ status: 'failed', error });
  });

  test.each(['frame', 'fixed'] as const)('shared target finalizer failure reaches every contributing %s playback', async clock => {
    const error = new Error('shared target failed');
    const target = {
      x: 0,
      animationApplied: () => {
        throw error;
      },
      resolveAnimationChannel: () => undefined,
    };
    const system = own(new AnimationSystem());
    const first = own(new AnimationController({ target, clock, states: { action: source() } }));
    const second = own(new AnimationController({ target, clock, states: { action: source() } }));
    const playbacks = [first.play('action'), second.play('action')];
    system.add(first).add(second);

    expect(() => (clock === 'frame' ? system.preFrame(seconds(1)) : system.fixedUpdate(seconds(1)))).toThrow(error);

    for (const playback of playbacks) {
      expect(playback.outcome).toEqual({ status: 'failed', error });
      expect(await playback.done).toBe(playback.outcome);
    }
  });

  test('a registered finalizer update failure reaches its contributing controller', () => {
    const error = new Error('finalizer update failed');
    const target = {
      x: 0,
      destroyed: false,
      animationPhase: AnimationPhase.Finalize,
      update: () => {
        throw error;
      },
      animationApplied: () => undefined,
    };
    const system = own(new AnimationSystem());
    const controller = own(new AnimationController({ target, states: { action: source() } }));
    const playback = controller.play('action');
    system.add(target).add(controller);

    expect(() => system.preFrame(seconds(1))).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
  });

  test('preserves native retry and queued event delivery while a failed outcome stays terminal', () => {
    const error = new Error('transient pose failure');
    let fail = true;
    const target = {
      x: 0,
      animationApplied: () => {
        if (fail) {
          fail = false;

          throw error;
        }
      },
    };
    const system = own(new AnimationSystem());
    const controller = own(new AnimationController({ target, states: { action: source() } }));
    const playback = controller.play('action');
    const events: string[] = [];
    controller.onEvent.add(event => events.push(event.name));
    system.add(controller);

    expect(() => system.preFrame(seconds(0.2))).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
    expect(events).toEqual([]);
    system.preFrame(seconds(0.8));
    expect(events).toEqual(['marker']);
    expect(playback.outcome).toEqual({ status: 'failed', error });

    const restarted = controller.play('action', { restart: true });
    system.preFrame(seconds(1));
    expect(restarted.outcome?.status).toBe('completed');
    expect(playback.outcome).toEqual({ status: 'failed', error });
  });

  test('timeline listener errors do not fail execution and keep the existing drain behavior', () => {
    const error = new Error('listener failed');
    const controller = own(new AnimationController({ target: { x: 0 }, states: { action: source() } }));
    const playback = controller.play('action');
    const complete = vi.fn();
    controller.onEvent.add(() => {
      throw error;
    });
    controller.onStateComplete.add(complete);

    expect(() => controller.update(1)).toThrow(error);
    expect(playback.outcome?.status).toBe('completed');
    expect(complete).not.toHaveBeenCalled();
    controller.update(0);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(playback.outcome?.status).toBe('completed');
  });

  test('destruction during finalization cancels prospective completion', () => {
    const target = {
      x: 0,
      resolveAnimationChannel: () => undefined,
      animationApplied: (): void => controller.destroy(),
    };
    const controller = own(new AnimationController({ target, states: { action: source() } }));
    const playback = controller.play('action');

    controller.update(1);

    expect(playback.outcome?.status).toBe('cancelled');
  });

  test('a listener failure cannot strand another successfully finalized controller run', () => {
    const error = new Error('first listener failed');
    const system = own(new AnimationSystem());
    const first = own(new AnimationController({ target: { x: 0 }, states: { action: source() } }));
    const second = own(new AnimationController({ target: { x: 0 }, states: { action: source() } }));
    const firstRun = first.play('action');
    const secondRun = second.play('action');
    first.onEvent.add(() => {
      throw error;
    });
    system.add(first).add(second);

    expect(() => system.preFrame(seconds(1))).toThrow(error);
    expect(firstRun.outcome?.status).toBe('completed');
    expect(secondRun.outcome?.status).toBe('completed');
    second.destroy();
    expect(secondRun.outcome?.status).toBe('completed');
  });

  test('a stopped overlay reaching its endpoint during fade still cancels', () => {
    const controller = own(
      new AnimationController({
        target: { x: 0 },
        states: { base: source() },
        layers: { upper: { states: { overlay: source() } } },
      }),
    );
    const playback = controller.play('overlay');
    controller.update(0.75);
    controller.stop('upper', 0.25);
    controller.update(0.25);

    expect(playback.outcome?.status).toBe('cancelled');
    controller.destroy();
    expect(playback.outcome?.status).toBe('cancelled');
  });

  test.each([0.2, 1])(
    'an exception escaping a user finalizer fails its runs after %s seconds even when it manually dispatches events',
    delta => {
      const error = new Error('nested listener escaped finalizer');
      const target = {
        x: 0,
        destroyed: false,
        animationPhase: AnimationPhase.Finalize,
        update: (): void => {
          controller.evaluate();
        },
        animationApplied: (): void => undefined,
      };
      const system = own(new AnimationSystem());
      const controller = own(new AnimationController({ target, states: { action: source() } }));
      const playback = controller.play('action');
      controller.onEvent.add(() => {
        throw error;
      });
      system.add(target).add(controller);

      expect(() => system.preFrame(seconds(delta))).toThrow(error);
      expect(playback.outcome).toEqual({ status: 'failed', error });
    },
  );

  test('a manual nested evaluation cannot complete its enclosing failed pose', () => {
    const error = new Error('outer manual pose failed');
    let nested = false;
    const target = {
      x: 0,
      animationApplied: (): void => {
        if (!nested) {
          nested = true;
          controller.evaluate();

          throw error;
        }
      },
    };
    const controller = own(new AnimationController({ target, states: { action: source() } }));
    const playback = controller.play('action');

    expect(() => controller.update(1)).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
  });

  test('a failed finalizer retains automatic predecessors after nested evaluation drains their notifications', () => {
    const error = new Error('finalizer failed after notification drain');
    const target = {
      x: 0,
      destroyed: false,
      animationPhase: AnimationPhase.Finalize,
      update: (): void => {
        controller.evaluate();

        throw error;
      },
      animationApplied: (): void => undefined,
    };
    const system = own(new AnimationSystem());
    const controller = own(new AnimationController({ target, states: { first: { clip: source(), next: 'next' }, next: source() } }));
    const playback = controller.play('first');
    const completedStates: string[] = [];
    controller.onStateComplete.add(state => completedStates.push(state));
    system.add(target).add(controller);

    expect(() => system.preFrame(seconds(1.2))).toThrow(error);
    expect(completedStates).toEqual(['first']);
    expect(playback.outcome).toEqual({ status: 'failed', error });
  });

  test('successful nested evaluation leaves completion pending until the enclosing finalizer returns', () => {
    const observations: unknown[] = [];
    const target = {
      x: 0,
      destroyed: false,
      animationPhase: AnimationPhase.Finalize,
      update: (): void => {
        controller.evaluate();
        observations.push(playback.outcome);
      },
      animationApplied: (): void => undefined,
    };
    const system = own(new AnimationSystem());
    const controller = own(new AnimationController({ target, states: { action: source() } }));
    const playback = controller.play('action');
    system.add(target).add(controller);

    system.preFrame(seconds(1));

    expect(observations).toEqual([undefined]);
    expect(playback.outcome?.status).toBe('completed');
  });

  test.each([false, true])('a nested system pass cannot complete a failing outer finalizer (separate system=%s)', separate => {
    const error = new Error('outer system finalizer failed');
    const system = own(new AnimationSystem());
    const inner = separate ? own(new AnimationSystem()) : system;
    let nested = false;
    const target = {
      x: 0,
      destroyed: false,
      animationPhase: AnimationPhase.Finalize,
      update: (): void => {
        if (!nested) {
          nested = true;
          inner.preFrame(seconds(0));

          throw error;
        }
      },
      animationApplied: (): void => undefined,
    };
    const controller = own(new AnimationController({ target, states: { action: source() } }));
    const playback = controller.play('action');
    system.add(target).add(controller);
    inner.add(target).add(controller);

    expect(() => system.preFrame(seconds(1))).toThrow(error);
    expect(playback.outcome).toEqual({ status: 'failed', error });
  });

  test('an aborted unrelated participant does not leave a completion held after the pass exits', () => {
    const error = new Error('unrelated evaluator failed');
    const system = own(new AnimationSystem());
    const controller = own(new AnimationController({ target: { x: 0 }, states: { action: source() } }));
    const playback = controller.play('action');
    system.add(controller).add({
      destroyed: false,
      update: () => {
        throw error;
      },
    });

    expect(() => system.preFrame(seconds(1))).toThrow(error);
    expect(playback.outcome).toBeUndefined();
    controller.evaluate();
    expect(playback.outcome?.status).toBe('completed');
  });
});
