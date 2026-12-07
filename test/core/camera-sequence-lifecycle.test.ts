import { Sequencer } from '#core/sequence/Sequencer';
import { seconds } from '#core/units';
import { CameraController } from '#rendering/camera/CameraController';
import { CameraRig } from '#rendering/camera/CameraRig';
import type { CameraTransition } from '#rendering/camera/CameraTransition';
import { View } from '#rendering/View';

describe('Native camera transitions in sequences', () => {
  test('skipping a sequence cancels its owned transition and resumes the previous gameplay rig', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const sequencer = new Sequencer();
    const gameplay = new CameraRig({ state: { x: 10 } });
    camera.setRig(gameplay);
    let transition: CameraTransition | undefined;
    let impacts = 0;
    let cleanups = 0;
    const run = sequencer.play(function* (context) {
      try {
        transition = camera.setRig(new CameraRig({ state: { x: 110 } }), { duration: 1 });
        yield* context.waitFor(transition, { cancelOnExit: true });
        impacts++;
      } finally {
        cleanups++;
      }
    });

    sequencer.update(seconds(0.1));
    camera.update(0.5);
    expect(view.center.x).toBe(60);

    run.cancel();
    expect(run.status).toBe('cancelled');
    expect(transition?.outcome?.status).toBe('cancelled');
    expect(cleanups).toBe(1);
    camera.update(0);
    sequencer.update(seconds(1));
    expect(camera.rig).toBe(gameplay);
    expect(view.center.x).toBe(10);
    expect(impacts).toBe(0);
    view.destroy();
  });

  test('an interrupted camera wait cancels its sequence without cancelling the replacement shot', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const sequencer = new Sequencer();
    let impacts = 0;
    let cleanups = 0;
    const run = sequencer.play(function* (context) {
      try {
        yield* context.waitFor(camera.setRig(new CameraRig({ state: { x: 100 } }), { duration: 1 }), { cancelOnExit: true });
        impacts++;
      } finally {
        cleanups++;
      }
    });

    sequencer.update(seconds(0.1));
    camera.update(0.25);
    const replacement = camera.setRig(new CameraRig({ state: { x: 200 } }), { duration: 1 });
    sequencer.update(seconds(0.1));

    expect(run.status).toBe('cancelled');
    expect(replacement.outcome).toBeUndefined();
    expect(cleanups).toBe(1);
    expect(impacts).toBe(0);

    run.cancel();
    camera.update(1);
    expect(replacement.outcome?.status).toBe('completed');
    expect(view.center.x).toBe(200);
    view.destroy();
  });

  test('a skip from target resolution defers the cleanup cut and stops the obsolete framing callbacks', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const sequencer = new Sequencer();
    const gameplay = new CameraRig({ state: { x: 10 } });
    camera.setRig(gameplay);
    let staleCalls = 0;
    let cleanupCut: CameraTransition | undefined;
    const run = sequencer.play(function* (context) {
      try {
        yield* context.waitFor(
          camera.setRig(
            new CameraRig({
              target(out) {
                out.x = 100;
                out.y = 0;
                run.cancel();

                return true;
              },
              behaviors: [
                {
                  phase: 'framing',
                  create: () => () => {
                    staleCalls++;
                  },
                },
              ],
            }),
            { duration: 1 },
          ),
          { cancelOnExit: true },
        );
      } finally {
        cleanupCut = camera.setRig(gameplay);
      }
    });

    sequencer.update(seconds(0.1));
    camera.update(0.5);
    expect(run.status).toBe('cancelled');
    expect(staleCalls).toBe(0);
    expect(cleanupCut?.outcome).toBeUndefined();
    expect(view.center.x).toBe(10);

    camera.update(0);
    expect(cleanupCut?.outcome?.status).toBe('completed');
    expect(camera.rig).toBe(gameplay);
    view.destroy();
  });

  test('destroying a View cancels a waiting sequence without running its next beat', () => {
    const view = new View(0, 0, 200, 100);
    const camera = new CameraController(view);
    const sequencer = new Sequencer();
    let impacts = 0;
    let cleanups = 0;
    const run = sequencer.play(function* (context) {
      try {
        yield* context.waitFor(camera.setRig(new CameraRig({ state: { x: 100 } }), { duration: 1 }), { cancelOnExit: true });
        impacts++;
      } finally {
        cleanups++;
      }
    });

    sequencer.update(seconds(0.1));
    camera.update(0.25);
    view.destroy();
    sequencer.update(seconds(0.1));
    camera.update(1);

    expect(run.status).toBe('cancelled');
    expect(impacts).toBe(0);
    expect(cleanups).toBe(1);
  });
});
