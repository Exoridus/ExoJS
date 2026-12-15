import { Node3D } from '@codexo/exojs/spatial';
import { createSpatialAnimationController, SpatialAnimationClip, SpatialModelAnimationTarget } from '@codexo/exojs/spatial/animation';

import { AnimationSystem } from '#animation/AnimationSystem';
import type { Application } from '#core/Application';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';

test('spatial controllers use native active, pause, retention, detach and teardown ownership', async () => {
  const animations = new AnimationSystem();
  const app = {
    animations,
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const scene = new Scene();
  const root = scene.track(new Node3D());
  const joint = new Node3D('moving joint');
  root.addChild(joint);
  scene.attachComponentRoot(root);
  const target = scene.track(new SpatialModelAnimationTarget([joint]));
  const clip = new SpatialAnimationClip({
    duration: 10,
    channels: [{ nodeIndex: 0, path: 'translation', itemSize: 3, times: [0, 10], values: [0, 0, 0, 10, 0, 0] }],
  });
  const controller = root.addComponent(createSpatialAnimationController({ target, states: { move: clip } }));
  const scope = new SceneScope<void>(app, scene);
  expect(animations.size).toBe(0);
  await scope.prepare(undefined);
  scope.activate();
  expect(animations.size).toBe(1);
  animations.preFrame(seconds(0.25));
  expect(joint.position.x).toBeCloseTo(0.25);

  scope.pause();
  animations.preFrame(seconds(1));
  expect(joint.position.x).toBeCloseTo(0.25);
  scope.resume();
  animations.preFrame(seconds(0.25));
  expect(joint.position.x).toBeCloseTo(0.5);

  scope.suspend();
  expect(animations.size).toBe(0);
  animations.preFrame(seconds(1));
  expect(joint.position.x).toBeCloseTo(0.5);
  scope.restore();
  expect(animations.size).toBe(1);
  animations.preFrame(seconds(0.25));
  expect(joint.position.x).toBeCloseTo(0.75);

  scene.detachComponentRoot(root);
  expect(animations.size).toBe(0);
  animations.preFrame(seconds(1));
  expect(joint.position.x).toBeCloseTo(0.75);
  scene.attachComponentRoot(root);
  expect(animations.size).toBe(1);
  animations.preFrame(seconds(0.25));
  expect(joint.position.x).toBeCloseTo(1);

  await scope.destroy();
  expect(animations.size).toBe(0);
  expect(controller.destroyed).toBe(true);
  expect(target.destroyed).toBe(true);
  expect(root.destroyed).toBe(true);
  expect(joint.destroyed).toBe(true);
  animations.destroy();
});
