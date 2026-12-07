import { createWebGl2TestBackend } from './_backendSetup';
import { registerVfxFieldTests } from './_vfxFieldSuite';

registerVfxFieldTests('WebGL2', () => createWebGl2TestBackend(64));
import { DistortionField, DistortionSource, FluidField } from '@codexo/exojs/vfx';
import { expect, test } from 'vitest';

test('native VFX pauses during real WebGL context loss and clears temporal history on restoration', async () => {
  const backend = await createWebGl2TestBackend(32);
  const fluid = new FluidField({ width: 16, height: 16, pressureIterations: 4 });
  const distortion = new DistortionField({ width: 16, height: 16 });
  distortion.add(new DistortionSource({ x: 8, y: 8, radius: 8, strength: 4 }));
  const extension = backend.context.getExtension('WEBGL_lose_context');
  expect(extension).not.toBeNull();
  const lossSubmissions: number[] = [];
  let release: (() => void) | undefined;
  const restored = new Promise<void>(resolve => {
    release = resolve;
  });
  const onRestored = (): void => release?.();

  const onLost = (): void => {
    const revision = distortion.field.revision;
    fluid.execute(backend);
    distortion.render(backend);
    lossSubmissions.push(fluid.stats.lastPasses, distortion.field.revision - revision);
  };

  try {
    fluid.impulse({ x: 64, y: 64, radius: 128, density: 1 });
    fluid.simulate(backend, 1 / 60);
    distortion.render(backend);
    backend.flush();
    const before = await backend.readPixels(distortion.field.texture, 0, 0, 16, 16, 'float32');
    const generation = fluid.scalars.generation;
    backend.onContextLost.add(onLost);
    backend.onContextRestored.add(onRestored);
    extension!.loseContext();
    await restored;
    expect(lossSubmissions).toEqual([0, 0]);
    expect(fluid.scalars.generation).toBeGreaterThan(generation);
    fluid.execute(backend);
    distortion.render(backend);
    backend.flush();
    const scalars = await backend.readPixels(fluid.scalars.texture, 0, 0, 16, 16, 'float32');
    const after = await backend.readPixels(distortion.field.texture, 0, 0, 16, 16, 'float32');
    expect(scalars.every(value => value === 0)).toBe(true);
    expect(Array.from(after)).toEqual(Array.from(before));
  } finally {
    backend.onContextLost.remove(onLost);
    backend.onContextRestored.remove(onRestored);
    distortion.destroy();
    fluid.destroy();
    backend.destroy();
  }
}, 15_000);
