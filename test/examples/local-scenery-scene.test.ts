import { type Application, Color, Signal, Time } from '@codexo/exojs';
import { type Container, RenderingContext, type RenderTexture, type Sprite } from '@codexo/exojs/rendering';

import type { SceneScope } from '#core/scene/SceneScope';

import { LocalSceneryScene } from '../../examples/guides/render-targets/local-scenery-scene';
import { createWebGl2Harness } from '../perf/rendering/harness';

test('the mounted scenery scene reuses local pixels while moving and owns source and targets through native teardown', () => {
  const harness = createWebGl2Harness({ width: 800, height: 450 });
  const context = new RenderingContext(harness.backend);
  const owner = { rendering: context, onBackendLost: new Signal(), onBackendRestored: new Signal() };
  const scene = new LocalSceneryScene();
  const renderTo = vi.spyOn(context, 'renderTo');

  scene._attach(owner as unknown as Application, { loader: null } as unknown as SceneScope<void>);

  try {
    scene.init();
    scene.draw(context);
    expect(renderTo).toHaveBeenCalledTimes(3);
    const source = renderTo.mock.calls[0]![0];
    const targetSet = new Set(renderTo.mock.calls.map(([, options]) => options.target));
    const output = scene.root.getChildAt(0) as Container;
    const sprites = output.children as readonly Sprite[];
    const textures = sprites.map(sprite => sprite.texture as RenderTexture);

    expect(targetSet.size).toBe(3);
    expect(source.parent).toBeNull();
    expect(source.destroyed).toBe(false);
    expect(textures.every(texture => targetSet.has(texture))).toBe(true);
    scene.update(Time.seconds(0.5));
    expect(output.x).not.toBe(0);
    scene.draw(context);
    expect(renderTo).toHaveBeenCalledTimes(3);
    scene.setAccent(Color.cyan);
    scene.draw(context);
    expect(renderTo).toHaveBeenCalledTimes(6);
    expect(renderTo.mock.calls.every(([node]) => node === source)).toBe(true);
    owner.onBackendLost.dispatch();
    scene.draw(context);
    expect(renderTo).toHaveBeenCalledTimes(6);
    expect(output.visible).toBe(false);
    owner.onBackendRestored.dispatch();
    scene.draw(context);
    expect(renderTo).toHaveBeenCalledTimes(9);
    const flush = harness.backend.flush.bind(harness.backend);
    const finalFlush = vi.spyOn(harness.backend, 'flush').mockImplementation(() => {
      expect(source.destroyed).toBe(false);

      return flush();
    });

    scene._teardownInternals();
    finalFlush.mockRestore();
    expect(source.destroyed).toBe(true);
    expect(output.destroyed).toBe(true);
    expect(textures.every(texture => texture.destroyed)).toBe(true);
    expect(owner.onBackendLost.count).toBe(0);
    expect(owner.onBackendRestored.count).toBe(0);
  } finally {
    vi.restoreAllMocks();
    scene._teardownInternals();
    context.destroy();
    owner.onBackendLost.destroy();
    owner.onBackendRestored.destroy();
    harness.destroy();
  }
});
