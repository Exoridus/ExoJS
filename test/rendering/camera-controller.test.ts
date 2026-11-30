import { describe, expect, it } from 'vitest';

import { Ease, type EasingFunction } from '#animation/Ease';
import { Sequencer } from '#core/sequence/Sequencer';
import { SystemOrder } from '#core/SystemOrder';
import { SystemRegistry } from '#core/SystemRegistry';
import { seconds } from '#core/units';
import { Spline2D } from '#math/Spline2D';
import type { CameraBehaviorApply } from '#rendering/camera/CameraBehavior';
import { CameraBounds } from '#rendering/camera/CameraBounds';
import { CameraController } from '#rendering/camera/CameraController';
import { CameraRig } from '#rendering/camera/CameraRig';
import { CameraTargets } from '#rendering/camera/CameraTargets';
import { View } from '#rendering/View';

describe('CameraController transitions', () => {
  it('applies an immediate cut and exposes a stable outcome without becoming thenable', async () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const rig = new CameraRig({ state: { x: 40, y: 12, zoom: 2 } });
    const cut = camera.setRig(rig);

    expect([view.center.x, view.center.y, view.zoomLevel]).toEqual([40, 12, 2]);
    expect(cut.outcome).toEqual({ status: 'completed', value: undefined });
    expect(await cut.done).toBe(cut.outcome);
    expect(await Promise.resolve(cut)).toBe(cut);
    expect(camera.rig).toBe(rig);
    view.destroy();
  });

  it('interrupts from the current base pose and keeps following the moving destination', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    camera.setRig(new CameraRig({ state: { rotation: 350 } }));
    const first = camera.setRig(new CameraRig({ state: { x: 100, rotation: 10, zoom: 3 } }), { duration: 2 });
    camera.update(1);
    expect([camera.baseState.x, view.rotation, view.zoomLevel]).toEqual([50, 0, 2]);

    const target = { x: 250, y: 0 };
    const next = camera.setRig(new CameraRig({ target }), { duration: 2, easing: Ease.linear });
    expect(first.outcome?.status).toBe('cancelled');
    first.cancel();
    expect(camera.baseState.x).toBe(50);
    target.x = 350;
    camera.update(1);
    expect(camera.baseState.x).toBe(200);
    target.x = 450;
    camera.update(1);
    expect(camera.baseState.x).toBe(450);
    expect(next.outcome?.status).toBe('completed');
    view.destroy();
  });

  it('samples a fixed authored spline by distance and hands off to the live rig after its endpoint', () => {
    const view = new View(20, 0, 200, 100);
    const camera = new CameraController(view);
    const target = { x: 100, y: 100 };
    const path = Spline2D.linear([camera.baseState, { x: 110, y: 0 }, { x: 110, y: 90 }]);
    const run = camera.setRig(new CameraRig({ target }), { duration: 2, path });

    target.x = 200;
    camera.update(1);
    expect([view.center.x, view.center.y]).toEqual([110, 0]);
    camera.update(1);
    expect([view.center.x, view.center.y]).toEqual([110, 90]);
    expect(run.outcome?.status).toBe('completed');
    camera.update(0.1);
    expect(view.center.x).toBe(200);
    view.destroy();
  });

  it('replaces legacy View advancement while claimed and restores it on release', () => {
    const view = new View(0, 0, 200, 100);
    view.follow({ x: 500, y: 0 });
    const camera = new CameraController(view);
    camera.setRig(new CameraRig({ state: { x: 30 } }));
    view.update(1000);
    expect(view.center.x).toBe(30);

    camera.shake(10, 1);
    camera.update(0.25);
    expect(view.center.x).not.toBe(30);
    expect(camera.baseState.x).toBe(30);
    camera.update(0.75);
    expect(view.center.x).toBe(30);
    camera.destroy();
    view.update(1000);
    expect(view.center.x).toBe(500);
    view.destroy();
  });

  it('waits on a native transition and cancels its pending result when the View is destroyed', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const sequencer = new Sequencer();
    const rig = new CameraRig({ state: { x: 70 } });
    const sequence = sequencer.play(function* (context) {
      yield* context.waitFor(camera.setRig(rig, { duration: 0.2 }));

      return view.center.x;
    });
    sequencer.update(seconds(0.1));
    camera.update(0.2);
    sequencer.update(seconds(0.1));
    expect(sequence.result).toBe(70);

    const pending = camera.setRig(new CameraRig(), { duration: 1 });
    view.destroy();
    expect(pending.outcome?.status).toBe('cancelled');
  });

  it('resolves after physics presentation and freezes while its registry is retained', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const systems = new SystemRegistry();
    const target = { x: 0, y: 0 };
    systems.add(camera);
    systems.add({
      order: SystemOrder.Physics,
      update() {
        target.x += 100;
      },
    });
    const run = camera.setRig(new CameraRig({ target }), { duration: 2 });
    systems._update(seconds(1));
    expect(view.center.x).toBe(50);

    systems._setLive(false);
    camera.update(1);
    expect(view.center.x).toBe(50);
    expect(run.outcome).toBeUndefined();
    systems._setLive(true);
    systems._update(seconds(1));
    expect(view.center.x).toBe(200);
    expect(run.outcome?.status).toBe('completed');
    systems.destroy();
    view.destroy();
  });

  it('retains the last rig if target resolution fails', () => {
    const view = new View(10, 10, 200, 100);
    const camera = new CameraController(view);
    const stable = new CameraRig({ state: { x: 40 } });
    const error = new Error('target failed');
    camera.setRig(stable);

    const failed = camera.setRig(
      new CameraRig({
        target() {
          throw error;
        },
      }),
    );

    expect(failed.outcome).toEqual({ status: 'failed', error });
    expect(camera.rig).toBe(stable);
    expect(view.center.x).toBe(40);
    view.destroy();
  });

  it('keeps the previous pose when terminal motion reset fails', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const stable = new CameraRig({ state: { x: 40 } });
    const error = new Error('motion reset failed');
    let created = 0;
    camera.setRig(stable);

    const failed = camera.setRig(
      new CameraRig({
        state: { x: 90 },
        behaviors: [
          {
            phase: 'motion',
            create() {
              if (created++ > 0) {
                throw error;
              }

              return () => {};
            },
          },
        ],
      }),
    );

    expect(failed.outcome).toEqual({ status: 'failed', error });
    expect(camera.rig).toBe(stable);
    expect(view.center.x).toBe(40);
    view.destroy();
  });

  it('fails a cut before publishing a pose when a JavaScript behavior returns a promise', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const asyncEffect = (async () => {}) as unknown as CameraBehaviorApply;
    const failed = camera.setRig(new CameraRig({ state: { x: 80 }, behaviors: [{ phase: 'effect', create: () => asyncEffect }] }));

    expect(failed.outcome?.status).toBe('failed');
    expect(view.center.x).toBe(0);
    view.destroy();
  });

  it('fails a transition without leaving a rejected easing promise unhandled', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const easing = (async () => {
      throw new Error('asynchronous easing failed');
    }) as unknown as EasingFunction;
    const run = camera.setRig(new CameraRig({ state: { x: 80 } }), { duration: 1, easing });

    camera.update(0.5);
    expect(run.outcome).toEqual({
      status: 'failed',
      error: expect.objectContaining({ message: expect.stringContaining('must be synchronous') }),
    });
    expect(view.center.x).toBe(0);
    view.destroy();
  });

  it('keeps the latest request when a rig factory selects a replacement', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const replacement = new CameraRig({ state: { x: 80 } });
    const superseded = new CameraRig({
      state: { x: 40 },
      behaviors: [
        {
          phase: 'effect',
          create() {
            camera.setRig(replacement);

            return () => {};
          },
        },
      ],
    });

    expect(camera.setRig(superseded).outcome?.status).toBe('cancelled');
    expect(camera.rig).toBe(replacement);
    expect(view.center.x).toBe(80);
    view.destroy();
  });

  it('defers a cut requested from target resolution and skips the obsolete pose', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const replacement = new CameraRig({ state: { x: 80 } });
    let next: ReturnType<typeof camera.setRig> | undefined;
    const obsolete = new CameraRig({
      target(out) {
        out.x = 500;
        out.y = 50;
        next = camera.setRig(replacement);

        return true;
      },
    });

    expect(camera.setRig(obsolete).outcome?.status).toBe('cancelled');
    expect(view.center.x).toBe(0);
    expect(next?.outcome).toBeUndefined();
    camera.update(0);
    expect(next?.outcome?.status).toBe('completed');
    expect(view.center.x).toBe(80);
    view.destroy();
  });

  it('computes world bounds at the zoom representable by the View', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    camera.setRig(
      new CameraRig({
        state: { x: 3e6, y: 2e6, zoom: 1e-8 },
        behaviors: [new CameraBounds({ x: 0, y: 0, width: 1e7, height: 1e7 })],
      }),
    );

    expect(view.zoomLevel).toBe(0.0001);
    expect(view.center.x).toBe(3e6);
    view.destroy();
  });

  it('cancels a retained pending transition if its View is destroyed', () => {
    const view = new View(0, 0, 200, 100);
    const systems = new SystemRegistry();
    const camera = systems.add(new CameraController(view));
    const pending = camera.setRig(new CameraRig(), { duration: 1 });

    systems._setLive(false);
    view.destroy();
    expect(pending.outcome?.status).toBe('cancelled');
    systems.destroy();
  });

  it('stops sampling and framing an obsolete rig when a target destroys the View', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const calls: string[] = [];
    const run = camera.setRig(
      new CameraRig({
        target: CameraTargets.group([
          {
            target() {
              view.destroy();

              return false;
            },
          },
          {
            target() {
              calls.push('target');

              return false;
            },
          },
        ]),
        behaviors: [
          {
            phase: 'framing',
            create: () => () => {
              calls.push('framing');
            },
          },
        ],
      }),
    );

    expect(run.outcome?.status).toBe('cancelled');
    expect(calls).toEqual([]);
  });

  it.each(['framing', 'motion', 'constraint', 'effect'] as const)(
    'stops later %s callbacks after the controller is destroyed during evaluation',
    phase => {
      const view = new View(0, 0, 200, 100);
      const camera = new CameraController(view);
      let armed = false;
      const calls: string[] = [];
      camera.setRig(
        new CameraRig({
          state: { x: 20 },
          behaviors: [
            {
              phase,
              create: () => () => {
                if (armed) {
                  camera.destroy();
                }
              },
            },
            {
              phase,
              create: () => () => {
                if (armed) {
                  calls.push('stale');
                }
              },
            },
          ],
        }),
      );

      armed = true;
      camera.update(0.1);

      expect(camera.rig).toBeNull();
      expect(calls).toEqual([]);
      expect(view.center.x).toBe(20);
      view.destroy();
    },
  );

  it('stops obsolete behavior factories after a factory selects a replacement rig', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const replacement = new CameraRig({ state: { x: 80 } });
    const calls: string[] = [];
    const run = camera.setRig(
      new CameraRig({
        behaviors: [
          {
            phase: 'framing',
            create() {
              camera.setRig(replacement);

              return () => {};
            },
          },
          {
            phase: 'effect',
            create() {
              calls.push('factory');

              return () => {};
            },
          },
        ],
      }),
    );

    expect(run.outcome?.status).toBe('cancelled');
    expect(camera.rig).toBe(replacement);
    expect(calls).toEqual([]);
    expect(view.center.x).toBe(80);
    view.destroy();
  });

  it('preserves a replacement shake when an effect interrupts its current evaluation', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const replacement = new CameraRig({ state: { x: 80, y: 0 } });
    let armed = false;
    camera.setRig(
      new CameraRig({
        behaviors: [
          {
            phase: 'effect',
            create: () => () => {
              if (armed) {
                camera.shake(10, 1);
                camera.setRig(replacement);
              }
            },
          },
        ],
      }),
    );

    armed = true;
    camera.update(1);
    camera.update(0);

    expect(camera.rig).toBe(replacement);
    expect(camera.baseState.y).toBe(0);
    expect(view.center.y).toBe(10);
    view.destroy();
  });

  it('keeps a reentrantly superseded factory request cancelled if that factory then throws', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const replacement = new CameraRig({ state: { x: 80 } });
    const run = camera.setRig(
      new CameraRig({
        behaviors: [
          {
            phase: 'framing',
            create() {
              camera.setRig(replacement);

              throw new Error('obsolete factory failed');
            },
          },
        ],
      }),
    );

    expect(run.outcome?.status).toBe('cancelled');
    expect(camera.rig).toBe(replacement);
    expect(view.center.x).toBe(80);
    view.destroy();
  });

  it.each([false, true])('cancels initial factory work when it destroys its View (throws afterward: %s)', throwsAfterDestroy => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const calls: string[] = [];
    const run = camera.setRig(
      new CameraRig({
        behaviors: [
          {
            phase: 'framing',
            create() {
              view.destroy();

              if (throwsAfterDestroy) {
                throw new Error('factory failed after destroying its View');
              }

              return () => {};
            },
          },
          {
            phase: 'effect',
            create() {
              calls.push('stale factory');

              return () => {};
            },
          },
        ],
      }),
    );

    expect(run.outcome?.status).toBe('cancelled');
    expect(calls).toEqual([]);
    camera.destroy();
  });
});
