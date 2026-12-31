import assert from 'node:assert/strict';

import type { SceneNode } from '@codexo/exojs';
import type { Frame } from 'playwright';

export const transformExamples = ['scene-graph/nested-transforms', 'scene-graph/pivot-and-anchor'];

// The test appends this to the served entry so input still travels through the real canvas.
export const transformProbe = '\nObject.assign(window, { __transformScene: app.scenes.currentScene });';

declare global {
  interface Window {
    __transformScene: {
      state: string;
      playing: boolean;
      angle?: number;
      planetOrbit?: SceneNode;
      planet?: SceneNode;
    };
  }
}

export const checkTransformGestures = async (frame: Frame, path: string): Promise<void> => {
  const canvas = frame.locator('canvas');
  const read = () =>
    frame.evaluate(() => {
      const scene = window.__transformScene;
      const planet = scene.planet;
      const world = planet?.getWorldTransform();

      return {
        playing: scene.playing,
        angle: scene.planetOrbit?.rotation ?? scene.angle!,
        local: planet && [planet.x, planet.y],
        world: world && [world.x, world.y],
      };
    });
  const settle = () =>
    frame.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  await frame.waitForFunction(() => window.__transformScene?.state === 'active');
  assert.equal((await read()).playing, true, path);
  await canvas.click();
  await frame.waitForFunction(() => !window.__transformScene.playing);
  const paused = await read();
  await settle();
  assert.deepEqual(await read(), paused, `${path} kept moving after a tap`);

  const waitForMotion = async (previous: number) => {
    await frame.waitForFunction(start => {
      const scene = window.__transformScene;

      return (scene.planetOrbit?.rotation ?? scene.angle) !== start;
    }, previous);
  };

  let previous = paused.angle;

  for (const degrees of [15, 30]) {
    await canvas.press('ArrowRight');
    await waitForMotion(previous);
    await settle();
    const stepped = await read();
    previous = stepped.angle;
    assert.equal(stepped.playing, false, path);
    assert(Math.abs(((stepped.angle - paused.angle + 360) % 360) - degrees) < 0.0001, `${path} must advance once per press`);

    if (path === 'scene-graph/nested-transforms') {
      assert(paused.local && paused.world && stepped.world, `Missing planet transform in ${path}`);
      assert.deepEqual(stepped.local, paused.local);
      assert.notDeepEqual(stepped.world, paused.world);
    }

    await settle();
    assert.deepEqual(await read(), stepped, `${path} kept moving after a step`);
  }

  await canvas.press('Space');
  await frame.waitForFunction(() => window.__transformScene.playing);
  await waitForMotion(previous);
};
