import { TweenSystem } from '#animation/TweenSystem';
import type { Application } from '#core/Application';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Sequencer } from '#core/sequence/Sequencer';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';
import { CameraController } from '#rendering/camera/CameraController';
import { CameraRig } from '#rendering/camera/CameraRig';
import type { CameraTransition } from '#rendering/camera/CameraTransition';
import { View } from '#rendering/View';

const sceneWithCamera = async (): Promise<{ scope: SceneScope<void>; camera: CameraController; view: View }> => {
  const app = {
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    tweens: new TweenSystem(),
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const scope = new SceneScope<void>(app, new Scene());
  const view = new View(0, 0, 200, 100);
  const camera = scope.scene.systems.add(new CameraController(view));

  await scope.prepare(undefined);
  scope.activate();

  return { scope, camera, view };
};

describe('CameraController scene ownership', () => {
  test('queues an immediate cut requested while its scene is paused until the scene resumes', async () => {
    const { scope, camera, view } = await sceneWithCamera();
    camera.setRig(new CameraRig({ state: { x: 10 } }));
    scope.pause();

    const cut = camera.setRig(new CameraRig({ state: { x: 80 } }));
    camera.update(1);
    scope.update(seconds(1));

    expect(cut.outcome).toBeUndefined();
    expect(view.center.x).toBe(10);

    scope.resume();
    scope.update(seconds(0));
    expect(cut.outcome?.status).toBe('completed');
    expect(view.center.x).toBe(80);

    await scope.destroy();
    view.destroy();
  });

  test('keeps transition time frozen when a scene-owned camera is updated directly during pause', async () => {
    const { scope, camera, view } = await sceneWithCamera();
    camera.setRig(new CameraRig({ state: { x: 0 } }));
    const transition = camera.setRig(new CameraRig({ state: { x: 100 } }), { duration: 1 });
    scope.update(seconds(0.25));
    scope.pause();

    camera.update(1);
    expect(transition.outcome).toBeUndefined();
    expect(view.center.x).toBe(25);

    scope.resume();
    scope.update(seconds(0.75));
    expect(transition.outcome?.status).toBe('completed');
    expect(view.center.x).toBe(100);

    await scope.destroy();
    view.destroy();
  });

  test('releases the scene pause policy when a controller is detached and driven standalone', async () => {
    const { scope, camera, view } = await sceneWithCamera();
    scope.pause();
    scope.scene.systems.remove(camera);

    const cut = camera.setRig(new CameraRig({ state: { x: 30 } }));
    expect(cut.outcome?.status).toBe('completed');
    expect(view.center.x).toBe(30);

    const pending = camera.setRig(new CameraRig({ state: { x: 90 } }), { duration: 1 });
    view.destroy();
    expect(pending.outcome?.status).toBe('cancelled');
    await scope.destroy();
  });

  test('scene teardown cancels both a native camera transition and the sequence that owns its wait', async () => {
    const { scope, camera, view } = await sceneWithCamera();
    const sequencer = scope.scene.systems.add(new Sequencer());
    let transition: CameraTransition | undefined;
    let impacts = 0;
    let cleanups = 0;
    const run = sequencer.play(function* (context) {
      try {
        transition = camera.setRig(new CameraRig({ state: { x: 100 } }), { duration: 1 });
        yield* context.waitFor(transition, { cancelOnExit: true });
        impacts++;
      } finally {
        cleanups++;
      }
    });

    scope.update(seconds(0.25));
    expect(transition?.outcome).toBeUndefined();
    await scope.destroy();

    expect(run.status).toBe('cancelled');
    expect(transition?.outcome?.status).toBe('cancelled');
    expect(camera.rig).toBeNull();
    expect(impacts).toBe(0);
    expect(cleanups).toBe(1);
    view.destroy();
  });
});
