import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { RenderingContext, View } from '@codexo/exojs/rendering';
import { DensitySurface, MetaballField } from '@codexo/exojs/vfx';
import { expect, test } from 'vitest';

/** Independent analytic sample coordinates and implicit-radius oracle on native backend output. */
export const registerMetaballTests = (create: () => Promise<WebGl2Backend | WebGpuBackend>): void => {
  test('evaluates a finite symmetric analytic field, extracts its surface and clears removed sources', async () => {
    const backend = await create();
    const errors: string[] = [];
    backend.onRenderError.add(error => errors.push(error.message));
    const balls = new MetaballField({ width: 64, height: 32, bounds: { x: -32, y: -16, width: 64, height: 32 }, capacity: 4 });
    const surface = new DensitySurface(balls.field, { color: [0.2, 0.8, 0.4] });
    const context = new RenderingContext(backend);

    try {
      balls.set(0, { x: 0.5, y: -3.5, radius: 8 });
      balls.render(backend);
      backend.flush();
      const pixels = await backend.readPixels(balls.field.texture, 0, 0, 64, 32, 'float32');
      expect(pixels.every(Number.isFinite)).toBe(true);
      // Texel centers x=8.5,y=-3.5 and x=-7.5,y=-3.5 lie exactly one radius from the source.
      expect(pixels[(12 * 64 + 40) * 4]).toBeCloseTo(1, 3);
      expect(pixels[(12 * 64 + 24) * 4]).toBeCloseTo(1, 3);
      expect(pixels[(4 * 64 + 32) * 4]).toBeCloseTo(1, 3);
      expect(pixels[(20 * 64 + 32) * 4]).toBeCloseTo(1, 3);
      expect(pixels[(12 * 64 + 32) * 4]).toBe(25);
      context.view = new View(0, 0, 64, 32);
      surface.execute(context);
      backend.flush();
      const output = await backend.readPixels(surface.texture, 0, 0, 64, 32, 'float32');
      expect(output.every(Number.isFinite)).toBe(true);
      expect(output[(12 * 64 + 32) * 4 + 3]).toBeGreaterThan(0.99);
      expect(output[(31 * 64 + 63) * 4 + 3]).toBe(0);
      balls.remove(0);
      balls.render(backend);
      backend.flush();
      const empty = await backend.readPixels(balls.field.texture, 0, 0, 64, 32, 'float32');
      expect(empty.every(value => value === 0)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      surface.destroy();
      balls.destroy();
      backend.destroy();
    }
  });
};
