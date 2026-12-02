import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

import { AnimationClip, AnimationController, AnimationPhase, AnimationSystem } from '#animation/index';
import type { Application } from '#core/Application';
import { Scene } from '#core/scene/Scene';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';

const rig = (clock: 'frame' | 'fixed' = 'fixed'): Skeleton => new Skeleton(new SkeletonData({ bones: [{ name: 'head' }] }), { clock });

const clip = (path: string, value: number): AnimationClip =>
  new AnimationClip({ duration: 1, tracks: { [path]: [[0, value]] }, events: [{ time: 0.01, name: 'hit' }] });

const advance = (system: AnimationSystem, clock: 'frame' | 'fixed'): void => {
  if (clock === 'fixed') {
    system.fixedUpdate(seconds(0.1));
  } else {
    system.preFrame(seconds(0.1));
  }
};

describe('animation pass completion', () => {
  test('scheduled updates honor controller update overrides', () => {
    const system = new AnimationSystem();
    let updates = 0;

    class CustomController extends AnimationController {
      public override update(delta: number): this {
        updates++;

        return super.update(delta);
      }
    }

    const controller = new CustomController({ target: { x: 0 }, states: { idle: clip('x', 1) } });

    system.add(controller);
    system.preFrame(seconds(0.1));
    expect(updates).toBe(1);
    system.destroy();
    controller.destroy();
  });

  test('a generic target keeps its registered finalizer update before the target hook and events', () => {
    const system = new AnimationSystem();
    const order: string[] = [];
    const target = {
      x: 0,
      destroyed: false,
      animationPhase: AnimationPhase.Finalize,
      update: () => order.push('update'),
      animationApplied: () => order.push('applied'),
    };
    const controller = new AnimationController({ target, states: { idle: clip('x', 1) } });

    controller.onEvent.add(() => order.push('event'));
    system
      .add(target)
      .add(controller)
      .add({ destroyed: false, update: () => order.push('evaluate') });
    system.preFrame(seconds(0.1));

    expect(order).toEqual(['evaluate', 'update', 'applied', 'event']);
    system.destroy();
    controller.destroy();
  });

  test.each([true, false])(
    'a controller-driven skeleton preserves both overrides and finalizes once (calls super.update: %s)',
    callsSuper => {
      const system = new AnimationSystem();
      let updates = 0;
      let applied = 0;
      let poses = 0;

      class CustomSkeleton extends Skeleton {
        public override update(delta: number): this {
          updates++;

          if (callsSuper) {
            super.update(delta);
          }

          this.bone('head').x = 30;

          return this;
        }

        public override animationApplied(): void {
          applied++;
          super.animationApplied();
        }
      }

      const skeleton = new CustomSkeleton(new SkeletonData({ bones: [{ name: 'head' }] }));
      const socket = skeleton.attach('head');
      const controller = skeleton.animate({ states: { turn: clip('head/rotation', 20) } });

      skeleton.onPose.add(() => poses++);
      system.add(skeleton).add(controller);
      system.preFrame(seconds(0.1));

      expect(updates).toBe(1);
      expect(applied).toBe(1);
      expect(poses).toBe(1);
      expect(socket.x).toBe(30);
      system.destroy();
      skeleton.destroy();
    },
  );

  test('manual evaluate inside a skeleton update override applies immediately before the final pose', () => {
    const system = new AnimationSystem();

    class CustomSkeleton extends Skeleton {
      public override update(delta: number): this {
        super.update(delta);
        duringUpdate();

        return this;
      }
    }

    const skeleton = new CustomSkeleton(new SkeletonData({ bones: [{ name: 'head' }] }));
    const socket = skeleton.attach('head');
    const controller = skeleton.animate({ states: { attack: clip('head/x', 10), idle: clip('head/x', 99) } });
    const poses: number[] = [];

    const duringUpdate = (): void => {
      controller.play('idle');
      controller.evaluate();
      expect(socket.x).toBe(99);
      skeleton.bone('head').x = 120;
    };

    skeleton.onPose.add(() => poses.push(skeleton.bone('head').x));
    system.add(skeleton).add(controller);
    system.preFrame(seconds(0.1));

    expect(poses).toEqual([99, 120]);
    expect(socket.x).toBe(120);
    system.destroy();
    skeleton.destroy();
  });

  test('destruction during a skeleton update override prevents its hook, pose and notifications', () => {
    const system = new AnimationSystem();
    let applied = 0;
    let poses = 0;
    let events = 0;

    class CustomSkeleton extends Skeleton {
      public override update(delta: number): this {
        super.update(delta);
        this.destroy();

        return this;
      }

      public override animationApplied(): void {
        applied++;
        super.animationApplied();
      }
    }

    const skeleton = new CustomSkeleton(new SkeletonData({ bones: [{ name: 'head' }] }));
    const controller = skeleton.animate({ states: { idle: clip('head/x', 10) } });

    skeleton.onPose.add(() => poses++);
    controller.onEvent.add(() => events++);
    system.add(skeleton).add(controller);
    system.preFrame(seconds(0.1));

    expect(applied).toBe(0);
    expect(poses).toBe(0);
    expect(events).toBe(0);
    system.destroy();
  });

  test('a throwing skeleton hook leaves the next pass able to finalize and notify once', () => {
    const system = new AnimationSystem();
    let applied = 0;
    let poses = 0;
    let events = 0;

    class CustomSkeleton extends Skeleton {
      public override animationApplied(): void {
        applied++;
        super.animationApplied();

        if (applied === 1) {
          throw new Error('hook failed');
        }
      }
    }

    const skeleton = new CustomSkeleton(new SkeletonData({ bones: [{ name: 'head' }] }));
    const controller = skeleton.animate({ states: { idle: clip('head/x', 10) } });

    skeleton.onPose.add(() => poses++);
    controller.onEvent.add(() => events++);
    system.add(skeleton).add(controller);
    expect(() => system.preFrame(seconds(0.1))).toThrow('hook failed');
    system.preFrame(seconds(0.1));

    expect(applied).toBe(2);
    expect(poses).toBe(2);
    expect(events).toBe(1);
    system.destroy();
    skeleton.destroy();
  });

  test.each(['frame', 'fixed'] as const)('finishes every %s evaluator before poses and notifications', clock => {
    const system = new AnimationSystem();
    const skeleton = rig(clock);
    const socket = skeleton.attach('head');
    const controller = skeleton.animate({ states: { turn: clip('head/rotation', 20) } });
    const order: string[] = [];

    skeleton.onPose.add(() => order.push('pose'));
    controller.onEvent.add(() => {
      order.push('event');
      expect(socket.x).toBe(30);
      expect(skeleton.bone('head').skeletonX).toBe(30);
    });
    system
      .add(skeleton)
      .add(controller)
      .add({
        destroyed: false,
        animationClock: clock,
        update: () => {
          order.push('evaluate');
          skeleton.bone('head').x = 30;
        },
      });
    advance(system, clock);

    expect(order).toEqual(['evaluate', 'pose', 'event']);
    expect(socket.x).toBe(30);
    system.destroy();
    skeleton.destroy();
  });

  test('controllers with disjoint channels finalize their shared target once', () => {
    const system = new AnimationSystem();
    const skeleton = rig();
    const turn = new AnimationController({ target: skeleton, states: { turn: clip('head/rotation', 20) } });
    const slide = new AnimationController({ target: skeleton, states: { slide: clip('head/x', 30) } });
    const poses: number[][] = [];

    skeleton.onPose.add(() => poses.push([skeleton.bone('head').rotation, skeleton.bone('head').x]));
    system.add(skeleton).add(turn).add(slide);
    system.fixedUpdate(seconds(0.1));

    expect(poses).toEqual([[20, 30]]);
    system.destroy();
    turn.destroy();
    slide.destroy();
    skeleton.destroy();
  });

  test('manual evaluate inside an event applies immediately without repeating the scheduled completion', () => {
    const system = new AnimationSystem();
    const skeleton = rig();
    const socket = skeleton.attach('head');
    const controller = skeleton.animate({ states: { attack: clip('head/x', 10), idle: clip('head/x', 99) } });
    const poses: number[] = [];
    const events: string[] = [];

    skeleton.onPose.add(() => poses.push(skeleton.bone('head').x));
    controller.onEvent.add((_event, state) => {
      events.push(state);

      if (state === 'attack') {
        controller.play('idle');
        controller.evaluate();
        expect(socket.x).toBe(99);
      }
    });
    system.add(skeleton).add(controller);
    system.fixedUpdate(seconds(0.1));

    expect(poses).toEqual([10, 99]);
    expect(events).toEqual(['attack']);
    system.fixedUpdate(seconds(0.1));
    expect(poses).toEqual([10, 99, 99]);
    expect(events).toEqual(['attack', 'idle']);
    system.destroy();
    skeleton.destroy();
  });

  test('manual evaluate before a later evaluator does not suppress the scheduled final pose', () => {
    const system = new AnimationSystem();
    const skeleton = rig();
    const controller = skeleton.animate({ states: { turn: clip('head/rotation', 20) } });
    const socket = skeleton.attach('head');
    const poses: number[] = [];

    skeleton.onPose.add(() => poses.push(skeleton.bone('head').x));
    system.add(skeleton).add({
      destroyed: false,
      animationClock: 'fixed',
      update: () => {
        controller.evaluate();
        skeleton.bone('head').x = 30;
      },
    });
    system.fixedUpdate(seconds(0.1));

    expect(poses).toEqual([0, 30]);
    expect(socket.x).toBe(30);
    system.destroy();
    skeleton.destroy();
  });

  test('a finalizer registered during evaluation waits until the next pass', () => {
    const system = new AnimationSystem();
    const order: string[] = [];
    const late = { destroyed: false, animationPhase: AnimationPhase.Finalize, update: () => order.push('finalize') };

    system.add({
      destroyed: false,
      update: () => {
        order.push('evaluate');
        system.add(late);
      },
    });
    system.preFrame(seconds(0.1));
    expect(order).toEqual(['evaluate']);
    system.preFrame(seconds(0.1));
    expect(order).toEqual(['evaluate', 'evaluate', 'finalize']);
    system.destroy();
  });

  test('removing and readding a participant cannot reuse its old snapshot entry', () => {
    const system = new AnimationSystem();
    const order: string[] = [];
    const later = { destroyed: false, update: () => order.push('later') };
    let removed = false;

    system
      .add({
        destroyed: false,
        update: () => {
          order.push('first');

          if (!removed) {
            removed = true;
            system.remove(later).add(later);
          }
        },
      })
      .add(later);
    system.preFrame(seconds(0.1));
    expect(order).toEqual(['first']);
    system.preFrame(seconds(0.1));
    expect(order).toEqual(['first', 'first', 'later']);
    system.destroy();
  });

  test('notification callbacks cancel removed participants and defer newly registered ones', () => {
    const system = new AnimationSystem();
    const targets = [{ x: 0 }, { x: 0 }, { x: 0 }];
    const first = new AnimationController({ target: targets[0], states: { first: clip('x', 1) } });
    const second = new AnimationController({ target: targets[1], states: { second: clip('x', 2) } });
    const third = new AnimationController({ target: targets[2], states: { third: clip('x', 3) } });
    const events: string[] = [];

    first.onEvent.add(() => {
      events.push('first');
      system.remove(second).add(third);
    });
    second.onEvent.add(() => events.push('second'));
    third.onEvent.add(() => events.push('third'));
    system.add(first).add(second);
    system.preFrame(seconds(0.1));

    expect(targets.map(target => target.x)).toEqual([1, 2, 0]);
    expect(events).toEqual(['first']);
    system.add(second);
    system.preFrame(seconds(0.1));
    expect(targets.map(target => target.x)).toEqual([1, 2, 3]);
    expect(events).toEqual(['first', 'third']);
    system.destroy();
    first.destroy();
    second.destroy();
    third.destroy();
  });

  test('a removed controller can immediately evaluate a new state without retaining its cancelled queue', () => {
    const system = new AnimationSystem();
    const controller = new AnimationController({ target: { x: 0 }, states: { attack: clip('x', 1), idle: clip('x', 2) } });
    const notifications: string[] = [];

    controller.onStateEnter.add(state => notifications.push(`enter ${state}`));
    controller.onEvent.add((_event, state) => {
      notifications.push(`hit ${state}`);
      system.remove(controller);
      controller.play('idle');
      controller.evaluate();
    });
    system.add(controller);
    system.preFrame(seconds(0.1));

    expect(notifications).toEqual(['enter attack', 'hit attack', 'enter idle']);
    system.destroy();
    controller.destroy();
  });

  test('manual evaluation of another queued controller delivers its notifications only once', () => {
    const system = new AnimationSystem();
    const first = new AnimationController({ target: { x: 0 }, states: { attack: clip('x', 1) } });
    const second = new AnimationController({ target: { x: 0 }, states: { attack: clip('x', 2) } });
    const events: string[] = [];

    first.onEvent.add(() => {
      events.push('first');
      second.evaluate();
    });
    second.onEvent.add(() => events.push('second'));
    system.add(first).add(second);
    system.preFrame(seconds(0.1));

    expect(events).toEqual(['first', 'second']);
    system.destroy();
    first.destroy();
    second.destroy();
  });

  test('nested clock passes restore the outer completion boundary', () => {
    const system = new AnimationSystem();
    const frameRig = rig('frame');
    const fixedRig = rig();
    const frameController = frameRig.animate({ states: { move: clip('head/x', 10) } });
    const fixedController = fixedRig.animate({ states: { move: clip('head/x', 20) } });
    const order: string[] = [];

    frameRig.onPose.add(() => order.push('frame pose'));
    fixedRig.onPose.add(() => order.push('fixed pose'));
    frameController.onEvent.add(() => order.push('frame event'));
    fixedController.onEvent.add(() => order.push('fixed event'));
    system
      .add(frameRig)
      .add(frameController)
      .add(fixedRig)
      .add(fixedController)
      .add({
        destroyed: false,
        update: () => {
          system.fixedUpdate(seconds(0.1));
          order.push('frame evaluator');
        },
      });
    system.preFrame(seconds(0.1));

    expect(order).toEqual(['fixed pose', 'fixed event', 'frame evaluator', 'frame pose', 'frame event']);
    system.destroy();
    frameRig.destroy();
    fixedRig.destroy();
  });

  test('a nested pass on the same clock leaves the outer snapshot intact', () => {
    const system = new AnimationSystem();
    const order: string[] = [];
    let nested = false;

    system.add({
      destroyed: false,
      update: () => {
        order.push(nested ? 'nested first' : 'outer first');

        if (!nested) {
          nested = true;
          system.preFrame(seconds(0.1));
          nested = false;
        }
      },
    });
    system.add({ destroyed: false, update: () => order.push(nested ? 'nested second' : 'outer second') });
    system.preFrame(seconds(0.1));

    expect(order).toEqual(['outer first', 'nested first', 'nested second', 'outer second']);
    system.destroy();
  });

  test.each(['evaluate', 'finalize'] as const)('a failed %s pass releases every participant from its retained snapshots', phase => {
    const system = new AnimationSystem();
    const skipped = { destroyed: false, update: vi.fn() };
    const failure = {
      destroyed: false,
      animationPhase: phase === 'evaluate' ? AnimationPhase.Evaluate : AnimationPhase.Finalize,
      update: () => {
        throw new Error('pass failed');
      },
    };

    system.add(failure).add(skipped);
    expect(() => system.preFrame(seconds(0.1))).toThrow('pass failed');
    system.remove(failure).remove(skipped);

    // The pass is retained for reuse; its scratch storage must not keep removed nodes alive.
    const pass = Reflect.get(system, '_pass') as Record<string, unknown>;

    expect(pass['current']).toBeNull();

    for (const value of Object.values(pass)) {
      if (Array.isArray(value)) {
        expect(value).not.toContain(failure);
        expect(value).not.toContain(skipped);
      }
    }

    const survivor = { destroyed: false, update: vi.fn() };

    system.add(survivor);
    system.preFrame(seconds(0.1));
    expect(survivor.update).toHaveBeenCalledOnce();

    for (const value of Object.values(pass)) {
      if (Array.isArray(value)) {
        expect(value).not.toContain(survivor);
      }
    }

    system.destroy();
  });

  test('destroying a controller during finalization cancels its pending notifications', () => {
    const system = new AnimationSystem();
    const skeleton = rig();
    const controller = skeleton.animate({ states: { turn: clip('head/rotation', 20) } });
    const events: string[] = [];

    controller.onEvent.add(() => events.push('hit'));
    skeleton.onPose.add(() => controller.destroy());
    system.add(skeleton).add(controller);
    system.fixedUpdate(seconds(0.1));

    expect(events).toEqual([]);
    system.destroy();
    skeleton.destroy();
  });

  test('a failed finalizer leaves the next pass able to deliver crossed events once', () => {
    const system = new AnimationSystem();
    let fail = true;
    const target = {
      x: 0,
      resolveAnimationChannel: () => undefined,
      animationApplied: () => {
        if (fail) {
          fail = false;

          throw new Error('pose failed');
        }
      },
    };
    const controller = new AnimationController({ target, states: { attack: clip('x', 1) } });
    const events: string[] = [];

    controller.onEvent.add(() => events.push('hit'));
    system.add(controller);
    expect(() => system.preFrame(seconds(0.1))).toThrow('pose failed');
    expect(events).toEqual([]);
    system.preFrame(seconds(0.1));
    expect(events).toEqual(['hit']);
    system.destroy();
    controller.destroy();
  });

  test('removing after a failed pass discards undelivered notifications', () => {
    const system = new AnimationSystem();
    let fail = true;
    const target = {
      x: 0,
      animationApplied: () => {
        if (fail) {
          fail = false;

          throw new Error('pose failed');
        }
      },
    };
    const controller = new AnimationController({ target, states: { attack: clip('x', 1) } });
    const events: string[] = [];

    controller.onEvent.add(() => events.push('hit'));
    system.add(controller);
    expect(() => system.preFrame(seconds(0.1))).toThrow('pose failed');
    system.remove(controller).add(controller);
    system.preFrame(seconds(0.1));

    expect(events).toEqual([]);
    system.destroy();
    controller.destroy();
  });

  test.each(['frame', 'fixed'] as const)('%s target completion retains scene policies and freezes standalone paused rigs', async clock => {
    const system = new AnimationSystem();
    const app = {
      animations: system,
      loader: { _releaseScope: vi.fn() },
      interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
      onError: new Signal<[Error]>(),
    } as unknown as Application;
    const scene = new Scene();
    const scope = new SceneScope<void>(app, scene);
    const skeletons = [rig(clock), rig(clock), rig(clock), rig(clock)];
    const policies = [SceneAvailability.Active, SceneAvailability.Paused, SceneAvailability.Always];
    const poses = [0, 0, 0, 0];

    skeletons.forEach((skeleton, index) => {
      if (index < policies.length) {
        skeleton.animate({ states: { move: clip('head/x', 10) }, when: policies[index] });
      }

      skeleton.onPose.add(() => {
        poses[index]!++;
      });
      scene.root.addChild(skeleton);
    });
    await scope.prepare(undefined);
    scope.activate();
    scope.pause();
    advance(system, clock);

    expect(poses).toEqual([0, 1, 1, 0]);
    expect(skeletons.map(skeleton => skeleton.bone('head').skeletonX)).toEqual([0, 10, 10, 0]);
    scope.resume();
    advance(system, clock);
    expect(poses).toEqual([1, 2, 2, 1]);
    system.destroy();
    skeletons.forEach(skeleton => skeleton.destroy());
  });
});
