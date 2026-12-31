import { DataTexture, RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs/rendering';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { GpuField, SignedDistanceField } from '@codexo/exojs/vfx';
import { expect, test } from 'vitest';

import seedFragment from '../fixtures/vfx-seed.frag';
import seedWgsl from '../fixtures/vfx-seed.wgsl';

const size = 32;
const domain = { x: 0, y: 0, width: 64, height: 64 };
const texel = domain.width / size;
// Symmetric about the middle row, so storage orientation does not change the expected layout.
const solid = (column: number, row: number): boolean => Math.hypot(column * texel + texel / 2 - 32, row * texel + texel / 2 - 32) < 12;

/** Brute-force reference of the documented definition: distance to the nearest opposite texel centre minus half a texel. */
const reference = (column: number, row: number): number => {
  const inside = solid(column, row);
  let best = Infinity;

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (solid(c, r) !== inside) {
        best = Math.min(best, Math.hypot(c - column, r - row) * texel);
      }
    }
  }

  const distance = best - texel / 2;

  return inside ? -distance : distance;
};

/** Jump-flooded signed distances against a brute-force transform of the same mask, on both native backends. */
export const testSignedDistanceField = (factory: () => Promise<WebGl2Backend | WebGpuBackend>): void => {
  test('jump flooding matches a brute-force signed distance transform of the mask', async () => {
    const backend = await factory();
    const mask = new GpuField({ width: size, height: size, bounds: domain });
    const sdf = new SignedDistanceField({ width: size, height: size, bounds: domain });
    const data = new Float32Array(size * size * 4);

    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        data[(row * size + column) * 4 + 2] = solid(column, row) ? 1 : 0;
      }
    }

    const texture = new DataTexture({ width: size, height: size, format: TextureFormat.Rgba32F, data });
    const input = new RenderTexture(1, 1, { format: TextureFormat.Rgba16F });
    const filter = new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: texture } });

    try {
      expect(() => sdf.generate(backend, new GpuField({ width: size, height: size }))).toThrow(RangeError);
      mask.prepare(backend);
      filter.apply(backend, input, mask.writeTexture);
      mask.swap();
      sdf.generate(backend, mask, { channel: 2 });
      backend.flush();
      const pixels = await backend.readPixels(sdf.field.texture, 0, 0, size, size, 'float32');
      let worst = 0;
      let total = 0;

      for (let row = 0; row < size; row++) {
        for (let column = 0; column < size; column++) {
          const actual = pixels[(row * size + column) * 4]!;
          const expected = reference(column, row);
          expect(Math.sign(actual), `${column},${row}`).toBe(Math.sign(expected));
          worst = Math.max(worst, Math.abs(actual - expected));
          total += Math.abs(actual - expected);
        }
      }

      // Half-float storage keeps about three decimal digits of the up to 45-unit distances.
      expect(worst).toBeLessThan(0.05);
      expect(total / (size * size)).toBeLessThan(0.01);
      expect(sdf.field.units).toBe('domain');
    } finally {
      filter.destroy();
      input.destroy();
      texture.destroy();
      sdf.destroy();
      mask.destroy();
      backend.destroy();
    }
  });
};
